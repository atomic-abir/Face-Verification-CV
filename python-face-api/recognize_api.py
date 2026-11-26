from flask import Flask, request, jsonify
from flask_cors import CORS
import cv2
import numpy as np
import os
import shutil
import base64
import threading
import time
import uuid
import hmac
import hashlib
import json
import random
import secrets

from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))
import face_storage  # noqa: E402  (needs the .env values loaded first)

app = Flask(__name__)
CORS(app, origins=[o.strip() for o in os.environ.get("CORS_ORIGIN", "http://localhost:5173").split(",")])

# Store student data (usn and image path only)
student_data = {}

# ── Face models ───────────────────────────────────────────────────────────────
# YuNet finds the face and its eye/nose/mouth landmarks; SFace turns the aligned face
# into a 128-number "fingerprint". Two fingerprints are compared with cosine similarity
# (1.0 = identical, higher = more alike). Models: github.com/opencv/opencv_zoo
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(BASE_DIR, "models")
DETECTOR_MODEL = os.path.join(MODELS_DIR, "face_detection_yunet_2023mar.onnx")
RECOGNIZER_MODEL = os.path.join(MODELS_DIR, "face_recognition_sface_2021dec.onnx")

# A match is accepted only when it is similar enough AND clearly better than every other
# student. Calibrated on this project's faces: same person ≈ 0.88, different people ≤ 0.52.
MATCH_THRESHOLD = float(os.environ.get("FACE_MATCH_THRESHOLD", 0.55))
AMBIGUITY_MARGIN = float(os.environ.get("FACE_AMBIGUITY_MARGIN", 0.08))
FACES_DIR = os.path.join(BASE_DIR, "faces")
LEGACY_CROP_SHAPE = (200, 200)  # earlier enrollments stored a 200x200 grayscale face crop

detector = cv2.FaceDetectorYN.create(DETECTOR_MODEL, "", (320, 320), 0.7, 0.3, 5000)
recognizer = cv2.FaceRecognizerSF.create(RECOGNIZER_MODEL, "")

# Face images: local faces/ folder or the private Supabase Storage bucket (FACE_STORAGE in .env).
storage, admin_auth = face_storage.create_from_env(FACES_DIR)
model_lock = threading.Lock()  # OpenCV DNN models are not thread-safe


def log(msg):
    print(msg, flush=True)


def decode_image(data_url):
    image_bytes = base64.b64decode(data_url.split(",")[1])
    return cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR)


def detect_faces(bgr):
    """All detected faces as YuNet rows (box + 5 landmarks + score)."""
    h, w = bgr.shape[:2]
    with model_lock:
        detector.setInputSize((w, h))
        _, faces = detector.detect(bgr)
    return [] if faces is None else list(faces)


def detect_face(bgr):
    """Largest face, or None."""
    faces = detect_faces(bgr)
    return max(faces, key=lambda f: f[2] * f[3]) if faces else None


def face_feature(bgr, face):
    with model_lock:
        return recognizer.feature(recognizer.alignCrop(bgr, face)).copy()


def to_legacy_style(bgr):
    """Grayscale + equalized version of a frame, matching how older enrollments were stored."""
    gray = cv2.equalizeHist(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY))
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)


def similarity(a, b):
    with model_lock:
        return float(recognizer.match(a, b, cv2.FaceRecognizerSF_FR_COSINE))


def safe_student_folder(usn):
    """faces/<usn>, or None if usn would escape the faces folder."""
    root = os.path.abspath(FACES_DIR)
    target = os.path.abspath(os.path.join(root, usn))
    if not usn or usn in (".", "..") or os.path.dirname(target) != root:
        return None
    return target


# ── Enrolled face fingerprints (cached per image file) ────────────────────────
_feature_cache = {}  # storage key -> (version, legacy?, feature or None)


def _stored_image_feature(key, version):
    """(feature, is_legacy) for one stored enrollment image, cached until the image changes."""
    cached = _feature_cache.get(key)
    if cached and cached[0] == version:
        return cached[2], cached[1]

    try:
        img = cv2.imdecode(np.frombuffer(storage.read(key), np.uint8), cv2.IMREAD_COLOR)
    except Exception as err:
        log(f"[WARN] Could not read face image {key}: {err}")
        return None, False
    feature, legacy = None, False
    if img is not None:
        is_crop = img.shape[:2] == LEGACY_CROP_SHAPE
        is_gray = int(np.abs(img[:, :, 0].astype(int) - img[:, :, 2]).max()) <= 8  # saved without color
        legacy = is_crop or is_gray
        if is_crop:
            # Tight crop: pad it so the detector can see the whole face and its landmarks.
            img = cv2.copyMakeBorder(img, 60, 60, 60, 60, cv2.BORDER_REPLICATE)
        face = detect_face(img)
        if face is not None:
            feature = face_feature(img, face)
    if feature is None:
        log(f"[WARN] No usable face in {key}; it will be ignored")
    _feature_cache[key] = (version, legacy, feature)
    return feature, legacy


def enrolled_features(exclude_usn=None):
    """{usn: [(feature, is_legacy), ...]} for every enrolled student with a usable image."""
    result = {}
    for usn, key, version in storage.list(exclude_usn):
        feature, legacy = _stored_image_feature(key, version)
        if feature is not None:
            result.setdefault(usn, []).append((feature, legacy))
    return result


def _bearer():
    return (request.headers.get("Authorization") or "").replace("Bearer ", "", 1).strip()


def require_admin():
    """None if allowed, else an error response. Enforced whenever Supabase is configured."""
    if admin_auth is None:
        return None
    try:
        if admin_auth.admin_for(_bearer()):
            return None
    except Exception as err:
        log(f"[auth] check failed: {err}")
        return jsonify({"message": "Could not verify your session."}), 500
    return jsonify({"message": "Please sign in as an administrator."}), 401


def rank_students(frame, face, exclude_usn=None):
    """[(usn, best similarity)] sorted best first. Legacy grayscale enrollments are compared
    with a grayscale version of the frame so both sides look alike."""
    color_feat = face_feature(frame, face)
    legacy_feat = None
    scores = []
    for usn, feats in enrolled_features(exclude_usn).items():
        best = -1.0
        for feature, legacy in feats:
            if legacy:
                if legacy_feat is None:
                    legacy_feat = face_feature(to_legacy_style(frame), face)
                best = max(best, similarity(legacy_feat, feature))
            else:
                best = max(best, similarity(color_feat, feature))
        scores.append((usn, best))
    return sorted(scores, key=lambda s: s[1], reverse=True)


# ── Routes ────────────────────────────────────────────────────────────────────
# Enroll a student's face (usn, image). Stores the full color frame so it can be
# re-processed if the recognition model ever changes.
@app.route("/enroll", methods=["POST"])
def enroll():
    denied = require_admin()
    if denied:
        return denied
    data = request.get_json(silent=True) or {}
    usn = str(data.get("usn", "")).strip()
    if not usn or not data.get("image"):
        return jsonify({"message": "Student ID and image are required"}), 400

    student_folder = safe_student_folder(usn)
    if student_folder is None:
        return jsonify({"message": "Invalid student ID"}), 400

    try:
        frame = decode_image(data["image"])
    except Exception:
        frame = None
    if frame is None:
        return jsonify({"message": "Invalid image"}), 400

    face = detect_face(frame)
    if face is None:
        return jsonify({"message": "No face detected. Look straight at the camera in good light and try again."}), 400

    # Refuse to register a face that already belongs to a different Student ID:
    # duplicates make the person impossible to identify reliably.
    others = rank_students(frame, face, exclude_usn=usn)
    if others and others[0][1] >= MATCH_THRESHOLD:
        log(f"[enroll] {usn} rejected: matches existing {others[0][0]} ({others[0][1]:.3f})")
        return jsonify({
            "message": f"This face is already enrolled under Student ID {others[0][0]}. "
                       f"Use that ID, or delete that student first."
        }), 409

    ok, jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 95])
    if not ok:
        return jsonify({"message": "Could not encode the image"}), 500
    key = storage.save(usn, jpg.tobytes())
    student_data[usn] = {"image_path": key}
    log(f"[enroll] saved {key} ({storage.kind})")

    return jsonify({"message": f"Face for student {usn} enrolled successfully!"})


# Delete a student's enrolled face images (the whole faces/<usn> folder)
@app.route("/enroll/<usn>", methods=["DELETE"])
def delete_enrollment(usn):
    # Called by the attendance server (shared internal key) or by a signed-in admin.
    internal = request.headers.get("X-Internal-Key", "")
    if not (internal and hmac.compare_digest(internal, _token_secret().decode())):
        denied = require_admin()
        if denied:
            return denied
    if safe_student_folder(usn) is None:
        return jsonify({"message": "Invalid student ID"}), 400

    file_count = storage.delete(usn)
    student_data.pop(usn, None)
    for key in [k for k in _feature_cache if k.replace("\\", "/").split("/")[-2:-1] == [usn]]:
        _feature_cache.pop(key, None)
    if file_count == 0:
        return jsonify({"message": f"No face data found for {usn}", "deleted": False, "files": 0})
    return jsonify({"message": f"Deleted face data for {usn}", "deleted": True, "files": file_count})


# ── Liveness (anti-spoofing) ──────────────────────────────────────────────────
# Challenge–response 3D check. The server picks a random head-turn sequence and checks
# every webcam frame itself. Key idea: the nose tip's position relative to the eyes and
# mouth (in the eye/mouth coordinate frame) is unchanged by moving, rotating, scaling or
# skewing a FLAT image — so a printed photo or phone screen can't produce it — while a
# real 3D head turning left/right shifts it strongly.
# Measured on this project's faces: tilting a photo shifts it by ≤ 0.14; a real ~25° head
# turn shifts it by ≈ 0.2–0.3 (nose depth × tan(angle)).
LIVENESS_TURN = float(os.environ.get("LIVENESS_TURN_THRESHOLD", 0.18))   # per side
LIVENESS_SWING = float(os.environ.get("LIVENESS_SWING_THRESHOLD", 0.40))  # left-to-right total
LIVENESS_CENTER_TOL = 0.07
LIVENESS_TIMEOUT = 30.0         # seconds to finish the challenge
RESULT_TTL = 20.0               # seconds a passed check stays usable for recognition
SAME_PERSON_MIN = 0.55          # final frame vs. first frame (SFace cosine)
SAME_PERSON_TURNED_MIN = 0.30   # turned frames vs. first frame (profiles score lower)
HOLD_FRAMES = 2                 # consecutive frames needed for each step
LIVENESS_FAILED = "Liveness Verification Failed – Please show your real face."

INSTRUCTIONS = {
    "center": "Look straight at the camera",
    "left": "Slowly turn your head to your LEFT",
    "right": "Slowly turn your head to your RIGHT",
    "center_final": "Look straight at the camera again",
}

_sessions = {}
_sessions_lock = threading.Lock()


def nose_position(face):
    """Nose tip in the (right eye → left eye, right eye → mouth centre) frame.
    Returns the horizontal coordinate: invariant for flat images, shifts when a real head turns.
    Increases when the person turns to THEIR left (verified landmark order: YuNet's
    'right eye' is the subject's right eye, on the image's left)."""
    re, le, nt, rcm, lcm = [np.array(face[4 + 2 * i: 6 + 2 * i], dtype=float) for i in range(5)]
    mouth = (rcm + lcm) / 2
    basis = np.column_stack([le - re, mouth - re])
    if abs(np.linalg.det(basis)) < 1e-6:
        return None
    return float(np.linalg.solve(basis, nt - re)[0])


def _cleanup_sessions(now):
    for sid in [s for s, v in _sessions.items() if now - v["created"] > LIVENESS_TIMEOUT + RESULT_TTL + 60]:
        _sessions.pop(sid, None)


@app.route("/liveness/start", methods=["POST"])
def liveness_start():
    now = time.time()
    first = random.choice(["left", "right"])
    steps = ["center", first, "right" if first == "left" else "left", "center_final"]
    sid = uuid.uuid4().hex
    with _sessions_lock:
        _cleanup_sessions(now)
        _sessions[sid] = {
            "created": now, "steps": steps, "idx": 0, "hold": 0, "status": "active",
            "baseline": [], "ref_feature": None, "min_pos": None, "max_pos": None,
            "final_frame": None, "final_face": None, "passed_at": None, "used": False,
            "frames": 0, "reason": None,
        }
    log(f"[liveness] start {sid[:8]} steps={steps}")
    return jsonify({"session_id": sid, "steps": steps, "instruction": INSTRUCTIONS["center"],
                    "timeout": LIVENESS_TIMEOUT})


def _fail(session, reason):
    session["status"] = "failed"
    session["reason"] = reason
    log(f"[liveness] FAILED: {reason}")
    return {"status": "failed", "message": LIVENESS_FAILED, "reason": reason}


def _progress(session, hint=None):
    step = session["steps"][session["idx"]]
    return {"status": "active", "step": step, "step_index": session["idx"], "total_steps": len(session["steps"]),
            "instruction": INSTRUCTIONS[step], "hint": hint}


def _process_liveness_frame(session, frame):
    if time.time() - session["created"] > LIVENESS_TIMEOUT:
        return _fail(session, "Time ran out. Please try again and follow the instructions.")

    session["frames"] += 1
    faces = detect_faces(frame)
    if not faces:
        session["hold"] = 0
        return _progress(session, "No face detected — keep your face inside the frame.")

    face = max(faces, key=lambda f: f[2] * f[3])
    # A second person counts only if it is a confident detection of comparable size, seen on
    # several frames in a row (ignores brief false detections in the background).
    others = [f for f in faces if f is not face and float(f[14]) >= 0.85 and f[2] >= 0.5 * face[2]]
    if others:
        session["multi"] = session.get("multi", 0) + 1
        log(f"[liveness] second face seen ({session['multi']}/3): score={float(others[0][14]):.2f} width={others[0][2]:.0f} vs {face[2]:.0f}")
        if session["multi"] >= 3:
            return _fail(session, "More than one face detected. Only the student should be in front of the camera.")
        session["hold"] = 0
        return _progress(session, "Only one person should be in front of the camera.")
    session["multi"] = 0
    # Only judge clear, complete faces. A face cut off by the frame edge, too small or weakly
    # detected gives unreliable landmarks — ask the student to adjust instead of judging it.
    h, w = frame.shape[:2]
    x, y, fw, fh, score = float(face[0]), float(face[1]), float(face[2]), float(face[3]), float(face[14])
    margin = 0.02 * w
    if score < 0.8 or fw < 0.12 * w or x < margin or y < margin or x + fw > w - margin or y + fh > h - margin:
        session["hold"] = 0
        return _progress(session, "Keep your whole face inside the frame, close to the camera.")

    pos = nose_position(face)
    if pos is None:
        return _progress(session, "Face the camera so your eyes and mouth are visible.")
    step = session["steps"][session["idx"]]

    # The same person must stay in front of the camera for the whole check. A swap must show
    # on several clear frames in a row (one odd frame is not enough to fail a real student).
    if session["ref_feature"] is not None:
        sim = similarity(face_feature(frame, face), session["ref_feature"])
        needed = SAME_PERSON_MIN if step == "center_final" else SAME_PERSON_TURNED_MIN
        if sim < needed:
            session["mismatch"] = session.get("mismatch", 0) + 1
            log(f"[liveness] identity check low: step={step} sim={sim:.3f} needed={needed} ({session['mismatch']}/3)")
            if session["mismatch"] >= 3:
                return _fail(session, "The face changed during verification.")
            session["hold"] = 0
            return _progress(session, "Hold still and keep facing the camera.")
        session["mismatch"] = 0

    if step == "center":
        session["baseline"].append(pos)
        recent = session["baseline"][-3:]
        if len(recent) >= 3 and max(recent) - min(recent) < LIVENESS_CENTER_TOL:
            session["baseline"] = recent
            session["ref_feature"] = face_feature(frame, face)
            session["idx"] += 1
            session["hold"] = 0
        return _progress(session)

    base = float(np.mean(session["baseline"]))
    shift = pos - base
    session["min_pos"] = shift if session["min_pos"] is None else min(session["min_pos"], shift)
    session["max_pos"] = shift if session["max_pos"] is None else max(session["max_pos"], shift)

    if step in ("left", "right"):
        reached = shift >= LIVENESS_TURN if step == "left" else shift <= -LIVENESS_TURN
        session["hold"] = session["hold"] + 1 if reached else 0
        if session["hold"] >= HOLD_FRAMES:
            session["idx"] += 1
            session["hold"] = 0
            return _progress(session)
        return _progress(session, "Turn a little further." if abs(shift) > LIVENESS_TURN * 0.5 else None)

    # center_final
    if abs(shift) < LIVENESS_CENTER_TOL * 1.5:
        session["hold"] += 1
        if session["hold"] >= HOLD_FRAMES:
            swing = session["max_pos"] - session["min_pos"]
            if swing < LIVENESS_SWING:
                return _fail(session, "Head movement was not consistent with a real face.")
            session["status"] = "passed"
            session["passed_at"] = time.time()
            session["final_frame"] = frame
            session["final_face"] = face
            log(f"[liveness] PASSED swing={swing:.3f} frames={session['frames']}")
            return {"status": "passed", "message": "Liveness verified."}
    else:
        session["hold"] = 0
    return _progress(session)


@app.route("/liveness/frame", methods=["POST"])
def liveness_frame():
    data = request.get_json(silent=True) or {}
    with _sessions_lock:
        session = _sessions.get(str(data.get("session_id", "")))
    if session is None:
        return jsonify({"status": "failed", "message": LIVENESS_FAILED,
                        "reason": "Verification session expired. Please start again."}), 404
    if session["status"] != "active":
        return jsonify({"status": session["status"], "message": LIVENESS_FAILED if session["status"] == "failed" else "Liveness verified.",
                        "reason": session["reason"]})
    try:
        frame = decode_image(data["image"])
    except Exception:
        frame = None
    if frame is None:
        return jsonify({"status": "error", "message": "Invalid image"}), 400
    return jsonify(_process_liveness_frame(session, frame))


# ── Signed proof for the attendance server ────────────────────────────────────
# The attendance server records class attendance only with a valid, unexpired, single-use
# token proving liveness + recognition succeeded here. Shared secret: FACE_TOKEN_SECRET env
# var, or a random secret kept in <project>/.face_token_secret.
SECRET_FILE = os.path.join(os.path.dirname(BASE_DIR), ".face_token_secret")


def _token_secret():
    env = os.environ.get("FACE_TOKEN_SECRET")
    if env:
        return env.encode()
    if not os.path.exists(SECRET_FILE):
        with open(SECRET_FILE, "w") as f:
            f.write(secrets.token_hex(32))
    with open(SECRET_FILE) as f:
        return f.read().strip().encode()


_token_secret()  # create the shared secret at startup so the attendance server can verify tokens


def issue_attendance_token(usn, session_id):
    payload = base64.urlsafe_b64encode(json.dumps(
        {"usn": usn, "sid": session_id, "iat": int(time.time())}, separators=(",", ":")).encode()).decode().rstrip("=")
    sig = hmac.new(_token_secret(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok", "service": "face-api", "storage": storage.kind})


# Face recognition API — only after a passed liveness check, on the server's own frame.
@app.route("/recognize", methods=["POST"])
def recognize():
    data = request.get_json(silent=True) or {}
    sid = str(data.get("session_id", ""))
    with _sessions_lock:
        session = _sessions.get(sid)
        valid = (session is not None and session["status"] == "passed" and not session["used"]
                 and time.time() - session["passed_at"] <= RESULT_TTL)
        if valid:
            session["used"] = True  # single use
    if not valid:
        return jsonify({"status": "liveness_required", "usn": None,
                        "message": "Liveness verification is required before face recognition."}), 403

    frame, face = session["final_frame"], session["final_face"]
    session["final_frame"] = None  # don't keep the image longer than needed

    ranked = rank_students(frame, face)
    if not ranked:
        return jsonify({"status": "unknown", "usn": None,
                        "message": "Face not recognized. No student faces are enrolled yet."})

    best_usn, best = ranked[0]
    runner_up = ranked[1] if len(ranked) > 1 else None
    log(f"[recognize] best={best_usn} score={best:.3f} runner_up={runner_up} threshold={MATCH_THRESHOLD}")

    if best < MATCH_THRESHOLD:
        return jsonify({"status": "unknown", "usn": None, "score": round(best, 3),
                        "message": "Face not recognized. This student is not enrolled."})

    if runner_up and best - runner_up[1] < AMBIGUITY_MARGIN:
        if runner_up[1] >= MATCH_THRESHOLD:
            # The same face is registered under two Student IDs.
            log(f"[recognize] AMBIGUOUS: {best_usn} and {runner_up[0]} both match — duplicate enrollment?")
            return jsonify({"status": "ambiguous", "usn": None, "score": round(best, 3),
                            "message": "This face matches more than one enrolled student. "
                                       "Please ask the admin to remove the duplicate enrollment."})
        return jsonify({"status": "unknown", "usn": None, "score": round(best, 3),
                        "message": "Face not recognized clearly. Please face the camera directly and try again."})

    return jsonify({"status": "recognized", "usn": best_usn, "score": round(best, 3),
                    "attendance_token": issue_attendance_token(best_usn, sid)})


if __name__ == "__main__":
    app.run(port=int(os.environ.get("PORT", 5000)))
