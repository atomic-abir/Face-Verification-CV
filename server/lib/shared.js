// Logic shared by the Supabase backend and the migration script.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Class timetable as it existed in the MongoDB version (server.js → WEEKLY_TIMETABLE).
// Used ONLY to seed the class_schedules table during migration; afterwards the
// timetable lives in the database.
const LEGACY_WEEKLY_TIMETABLE = {
  Saturday: [
    { subject: 'Business Intelligence', start: '08:30', end: '10:00' },
    { subject: 'Computer Vision', start: '10:00', end: '11:30' },
  ],
  Sunday: [
    { subject: 'Business Intelligence', start: '08:30', end: '10:00' },
    { subject: 'Computer Vision', start: '13:00', end: '14:30' },
  ],
  Monday: [
    { subject: 'AI/ML', start: '08:30', end: '10:00' },
    { subject: 'Data Science', start: '10:00', end: '11:30' },
  ],
  Tuesday: [
    { subject: 'AI/ML', start: '08:30', end: '10:00' },
    { subject: 'Data Science', start: '10:00', end: '11:30' },
  ],
  Thursday: [
    { subject: 'Algorithm', start: '16:00', end: '17:30' },
  ],
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Local calendar day "YYYY-MM-DD" (server time zone).
function toLocalDateKey(d) {
  const date = new Date(d);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const hhmm = (t) => (t ? String(t).slice(0, 5) : t); // "08:30:00" -> "08:30"
const toMinutes = (t) => {
  const [h, m] = hhmm(t).split(':').map(Number);
  return h * 60 + m;
};
const formatTime = (t) => {
  const [h, m] = hhmm(t).split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

// ── Liveness proof issued by the Python face API (HMAC-SHA256, single use, 60 s) ──
const TOKEN_MAX_AGE_SECONDS = 60;
const usedLivenessSessions = new Map(); // sid -> expiry ms

function livenessSecret() {
  if (process.env.FACE_TOKEN_SECRET) return process.env.FACE_TOKEN_SECRET;
  const file = path.join(__dirname, '..', '..', '.face_token_secret');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}

function verifyLivenessToken(token, studentId) {
  const secret = livenessSecret();
  if (!secret) return 'Liveness verification is not configured on the server';
  if (typeof token !== 'string' || !token.includes('.')) return 'Liveness verification is required';
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return 'Invalid liveness proof';
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return 'Invalid liveness proof';
  }
  const now = Date.now();
  if (data.usn !== studentId) return 'Liveness proof does not match this student';
  if (!data.iat || now / 1000 - data.iat > TOKEN_MAX_AGE_SECONDS) return 'Liveness proof expired. Please verify again';
  for (const [sid, exp] of usedLivenessSessions) if (exp < now) usedLivenessSessions.delete(sid);
  if (usedLivenessSessions.has(data.sid)) return 'Liveness proof already used. Please verify again';
  usedLivenessSessions.set(data.sid, now + TOKEN_MAX_AGE_SECONDS * 2000);
  return null;
}

module.exports = {
  LEGACY_WEEKLY_TIMETABLE, DAY_NAMES, toLocalDateKey, hhmm, toMinutes, formatTime,
  verifyLivenessToken, livenessSecret,
};
