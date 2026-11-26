import axios from "axios";
import { createClient } from "@supabase/supabase-js";
import { API_URL, FACE_API_URL } from "./config";

// Browser-side Supabase client: PUBLIC values only (URL + anon key from .env.local).
// The anon key cannot read any table or face image — RLS locks everything; the browser
// only uses Supabase to sign the admin in. All data goes through our own backends.
const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = url && anonKey ? createClient(url, anonKey) : null;
export const authEnabled = Boolean(supabase);

const API = API_URL;
const FACE_API = FACE_API_URL;

export async function getAccessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Headers for fetch() calls to admin endpoints. */
export async function authHeaders(extra = {}) {
  const token = await getAccessToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

// Attach the admin session to every axios call to our backends (ignored by public endpoints).
axios.interceptors.request.use(async (config) => {
  const target = config.url || "";
  if (supabase && (target.startsWith(API) || target.startsWith(`${FACE_API}/enroll`))) {
    const token = await getAccessToken();
    if (token) config.headers = { ...config.headers, Authorization: `Bearer ${token}` };
  }
  return config;
});

/** Signs in with Supabase Auth and confirms the account is an administrator. Throws on failure. */
export async function signInAdmin(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message === "Invalid login credentials" ? "Incorrect email or password" : error.message);
  try {
    await axios.get(`${API}/api/auth/me`);
  } catch (err) {
    await supabase.auth.signOut();
    throw new Error(err.response?.data?.message || "Could not verify administrator access.");
  }
}

export async function signOutAdmin() {
  if (supabase) await supabase.auth.signOut();
}

/** true = signed-in admin, false = not. Without Supabase configured, the legacy app has no session check. */
export async function checkAdminSession() {
  if (!supabase) return true;
  if (!(await getAccessToken())) return false;
  try {
    await axios.get(`${API}/api/auth/me`);
    return true;
  } catch {
    return false;
  }
}
