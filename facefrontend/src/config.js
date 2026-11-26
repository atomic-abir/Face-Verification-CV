// Backend addresses. Set at build time (Vercel → Project → Settings → Environment Variables);
// the localhost defaults keep local development working unchanged.
const trim = (url) => String(url).replace(/\/+$/, "");

export const API_URL = trim(import.meta.env.VITE_API_URL || "http://localhost:5001");
export const FACE_API_URL = trim(import.meta.env.VITE_FACE_API_URL || "http://localhost:5000");
