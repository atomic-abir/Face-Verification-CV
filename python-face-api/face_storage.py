"""
Where enrolled face images live, and who may change them.

FACE_STORAGE=local     → images in python-face-api/faces/<StudentID>/N.jpg (original behaviour)
FACE_STORAGE=supabase  → images in the PRIVATE Supabase Storage bucket "student-faces",
                         indexed by the public.face_images table. Uses the service-role key,
                         which only ever exists in this server's .env.
"""
import hashlib
import os

import requests

BUCKET = "student-faces"
TIMEOUT = 20


def _safe_student_id(usn):
    usn = str(usn or "").strip()
    if not usn or usn in (".", "..") or any(c in usn for c in '/\\:*?"<>|') or len(usn) > 64:
        return None
    return usn


class LocalFaceStorage:
    kind = "local"

    def __init__(self, faces_dir):
        self.root = os.path.abspath(faces_dir)

    def list(self, exclude_usn=None):
        """[(usn, key, version)] for every stored image."""
        items = []
        if not os.path.isdir(self.root):
            return items
        for usn in sorted(os.listdir(self.root)):
            folder = os.path.join(self.root, usn)
            if not os.path.isdir(folder) or usn == exclude_usn:
                continue
            for f in sorted(os.listdir(folder)):
                path = os.path.join(folder, f)
                items.append((usn, path, os.path.getmtime(path)))
        return items

    def read(self, key):
        with open(key, "rb") as fh:
            return fh.read()

    def save(self, usn, jpg_bytes):
        usn = _safe_student_id(usn)
        if usn is None:
            raise ValueError("Invalid student ID")
        folder = os.path.join(self.root, usn)
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, f"{len(os.listdir(folder)) + 1}.jpg")
        with open(path, "wb") as fh:
            fh.write(jpg_bytes)
        return path

    def delete(self, usn):
        usn = _safe_student_id(usn)
        if usn is None:
            raise ValueError("Invalid student ID")
        folder = os.path.join(self.root, usn)
        if not os.path.isdir(folder):
            return 0
        files = os.listdir(folder)
        for f in files:
            os.remove(os.path.join(folder, f))
        os.rmdir(folder)
        return len(files)


class SupabaseFaceStorage:
    kind = "supabase"

    def __init__(self, url, service_key):
        self.url = url.rstrip("/")
        self.headers = {"apikey": service_key, "Authorization": f"Bearer {service_key}"}

    def _rest(self, method, path, **kw):
        r = requests.request(method, f"{self.url}/rest/v1/{path}", headers={**self.headers, **kw.pop("headers", {})}, timeout=TIMEOUT, **kw)
        r.raise_for_status()
        return r

    def list(self, exclude_usn=None):
        rows = self._rest("GET", "face_images?select=student_id,storage_path,sha256&order=storage_path").json()
        return [(r["student_id"], r["storage_path"], r["sha256"]) for r in rows if r["student_id"] != exclude_usn]

    def read(self, key):
        r = requests.get(f"{self.url}/storage/v1/object/{BUCKET}/{key}", headers=self.headers, timeout=TIMEOUT)
        r.raise_for_status()
        return r.content

    def save(self, usn, jpg_bytes):
        usn = _safe_student_id(usn)
        if usn is None:
            raise ValueError("Invalid student ID")
        existing = self._rest("GET", f"face_images?select=storage_path&student_id=eq.{requests.utils.quote(usn)}").json()
        key = f"{usn}/{len(existing) + 1}.jpg"
        r = requests.post(f"{self.url}/storage/v1/object/{BUCKET}/{key}", data=jpg_bytes,
                          headers={**self.headers, "Content-Type": "image/jpeg", "x-upsert": "false"}, timeout=TIMEOUT)
        r.raise_for_status()
        self._rest("POST", "face_images", json={
            "student_id": usn, "storage_path": key,
            "sha256": hashlib.sha256(jpg_bytes).hexdigest(), "size_bytes": len(jpg_bytes),
        }, headers={"Prefer": "return=minimal"})
        return key

    def delete(self, usn):
        usn = _safe_student_id(usn)
        if usn is None:
            raise ValueError("Invalid student ID")
        rows = self._rest("GET", f"face_images?select=storage_path&student_id=eq.{requests.utils.quote(usn)}").json()
        keys = [r["storage_path"] for r in rows]
        if keys:
            r = requests.delete(f"{self.url}/storage/v1/object/{BUCKET}", json={"prefixes": keys}, headers=self.headers, timeout=TIMEOUT)
            r.raise_for_status()
            self._rest("DELETE", f"face_images?student_id=eq.{requests.utils.quote(usn)}")
        return len(keys)


class AdminAuth:
    """Checks that a request comes from a signed-in administrator (Supabase Auth + public.admins)."""

    def __init__(self, url, anon_key, service_key):
        self.url = url.rstrip("/")
        self.anon_key = anon_key
        self.service_headers = {"apikey": service_key, "Authorization": f"Bearer {service_key}"}

    def admin_for(self, bearer_token):
        if not bearer_token:
            return None
        r = requests.get(f"{self.url}/auth/v1/user", headers={"apikey": self.anon_key, "Authorization": f"Bearer {bearer_token}"}, timeout=TIMEOUT)
        if r.status_code != 200:
            return None
        user_id = r.json().get("id")
        rows = requests.get(f"{self.url}/rest/v1/admins?select=user_id,email&user_id=eq.{user_id}", headers=self.service_headers, timeout=TIMEOUT)
        rows.raise_for_status()
        data = rows.json()
        return data[0] if data else None


def create_from_env(faces_dir):
    """(storage, admin_auth or None). Admin auth is enforced whenever Supabase is configured."""
    url = os.environ.get("SUPABASE_URL", "").strip()
    service = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    anon = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    mode = os.environ.get("FACE_STORAGE", "local").strip().lower()

    if mode == "supabase":
        if not (url and service):
            raise SystemExit("FACE_STORAGE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in python-face-api/.env")
        storage = SupabaseFaceStorage(url, service)
    else:
        storage = LocalFaceStorage(faces_dir)

    auth = AdminAuth(url, anon, service) if (url and service and anon) else None
    if mode == "supabase" and auth is None:
        raise SystemExit("FACE_STORAGE=supabase also needs SUPABASE_ANON_KEY (to verify admin sessions)")
    return storage, auth
