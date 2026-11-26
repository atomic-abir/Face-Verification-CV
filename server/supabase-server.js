/*
 * Attendance API — Supabase PostgreSQL version.
 * Same endpoints and response shapes as the MongoDB version (server.js), plus:
 *   - every admin endpoint requires a valid Supabase Auth session of a user listed in public.admins
 *   - the attendance kiosk (homepage) only gets the minimum it needs
 * Start:  node supabase-server.js   (needs server/.env, see .env.example)
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const { DAY_NAMES, toLocalDateKey, hhmm, toMinutes, formatTime, verifyLivenessToken, livenessSecret } = require('./lib/shared');

for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
  if (!process.env[name]) {
    console.error(`Missing ${name} in server/.env — copy server/.env.example and fill it in.`);
    process.exit(1);
  }
}

// Service-role client: server-side only. It bypasses RLS, so it must never reach the browser.
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const PORT = Number(process.env.PORT) || 5001;
const FACE_API_URL = process.env.FACE_API_URL || 'http://localhost:5000';
const DATE_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const app = express();
app.use(cors({ origin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(','), allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '1mb' }));

const isUniqueViolation = (error) => error && error.code === '23505';
const fail = (res, status, message, extra = {}) => res.status(status).json({ message, ...extra });
const asyncRoute = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error(`${req.method} ${req.path}:`, err.message);
  fail(res, 500, 'Server error. Please try again.');
});

// ── Admin authentication ────────────────────────────────────────────────────
// The browser signs in with Supabase Auth and sends its access token. We check the
// token with Supabase (signature + expiry) AND that the user is listed in public.admins.
async function requireAdmin(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return fail(res, 401, 'Please sign in as an administrator.');
    const { data, error } = await db.auth.getUser(token);
    if (error || !data?.user) return fail(res, 401, 'Your session has expired. Please sign in again.');
    const { data: admin, error: adminError } = await db.from('admins').select('user_id, email, username').eq('user_id', data.user.id).maybeSingle();
    if (adminError) throw adminError;
    if (!admin) return fail(res, 403, 'This account is not an administrator.');
    req.admin = admin;
    next();
  } catch (err) {
    console.error('Auth check failed:', err.message);
    fail(res, 500, 'Could not verify your session.');
  }
}

// ── Shapes the existing frontend expects ────────────────────────────────────
const toStudentDto = (s) => ({
  _id: s.id,
  usn: s.student_id,
  name: s.name,
  courses: (s.student_courses || []).map((sc) => sc.courses?.name).filter(Boolean).sort(),
  courseCode: s.legacy_course_code ?? undefined,
  courseName: s.legacy_course_name ?? undefined,
  enrolledAt: s.enrolled_at,
});
const toLogDto = (r) => (r.source === 'face_scan'
  ? { _id: r.id, usn: r.student_id, name: r.student_name, course: r.course_label, period: r.course_label, day: r.class_day,
      startTime: hhmm(r.class_start), endTime: hhmm(r.class_end), date: r.attendance_date, recognizedAt: r.recognized_at }
  : { _id: r.id, usn: r.student_id, name: r.student_name, course: r.course_label, date: r.attendance_date, recognizedAt: r.recognized_at });

const STUDENT_SELECT = 'id, student_id, name, legacy_course_code, legacy_course_name, enrolled_at, student_courses(courses(name))';

async function loadTimetable() {
  const { data, error } = await db.from('class_schedules').select('id, day_of_week, start_time, end_time, course_id, courses(name)').order('start_time');
  if (error) throw error;
  return data.map((s) => ({ id: s.id, day: DAY_NAMES[s.day_of_week], dayIndex: s.day_of_week, courseId: s.course_id,
    subject: s.courses?.name, start: hhmm(s.start_time), end: hhmm(s.end_time) }));
}

function classAt(slots, date) {
  const day = DAY_NAMES[date.getDay()];
  const now = date.getHours() * 60 + date.getMinutes();
  const current = slots.find((s) => s.day === day && now >= toMinutes(s.start) && now < toMinutes(s.end));
  return current ? { day, subject: current.subject, start: current.start, end: current.end, slot: current } : { day, subject: null };
}

async function resolveCourses(names) {
  if (!Array.isArray(names) || names.length === 0) return { error: 'Select at least one course' };
  const wanted = [...new Set(names.map((c) => String(c).trim()).filter(Boolean))];
  const { data, error } = await db.from('courses').select('id, name').in('name', wanted);
  if (error) throw error;
  const unknown = wanted.filter((w) => !data.some((c) => c.name === w));
  if (unknown.length) {
    const { data: all } = await db.from('courses').select('name').order('name');
    return { error: `Unknown course(s): ${unknown.join(', ')}. Available: ${(all || []).map((c) => c.name).join(', ')}` };
  }
  return { courses: data };
}

// ── Health check (hosting platform) ─────────────────────────────────────────
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'attendance-api' }));

// ── Public (kiosk) endpoints ────────────────────────────────────────────────
app.get('/api/timetable', asyncRoute(async (req, res) => {
  const slots = await loadTimetable();
  const { data: courses, error } = await db.from('courses').select('name').order('id');
  if (error) throw error;
  const week = DAY_NAMES.map((day) => ({ day, classes: slots.filter((s) => s.day === day).map(({ subject, start, end }) => ({ subject, start, end })) }));
  const now = new Date();
  const { slot, ...current } = classAt(slots, now);
  res.json({ week: [...week.slice(6), ...week.slice(0, 6)], today: DAY_NAMES[now.getDay()], current, subjects: courses.map((c) => c.name) });
}));

// The homepage only needs the name for a recognized Student ID — not the student list.
app.get('/api/students/lookup/:studentId', asyncRoute(async (req, res) => {
  const { data, error } = await db.from('students').select('student_id, name').eq('student_id', req.params.studentId).maybeSingle();
  if (error) throw error;
  if (!data) return fail(res, 404, 'Student not enrolled');
  res.json({ usn: data.student_id, name: data.name });
}));

// Class attendance: only with a signed liveness + recognition proof from the face API.
app.post('/api/periodwise-attendance', asyncRoute(async (req, res) => {
  const { usn, livenessToken } = req.body;
  if (!usn) return fail(res, 400, 'Student ID is required');
  const livenessError = verifyLivenessToken(livenessToken, usn);
  if (livenessError) return fail(res, 403, `Liveness Verification Failed – ${livenessError}.`, { code: 'LIVENESS_REQUIRED' });

  const { data: student, error } = await db.from('students').select('id, student_id, name, legacy_course_name, student_courses(course_id, courses(name))').eq('student_id', usn).maybeSingle();
  if (error) throw error;
  if (!student) return fail(res, 404, 'Student not found');

  const now = new Date(); // the server's clock decides the class slot
  const slots = await loadTimetable();
  const current = classAt(slots, now);
  if (!current.subject) {
    const at = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const todays = slots.filter((s) => s.day === current.day);
    return fail(res, 400, todays.length
      ? `No class is running on ${current.day} at ${at}. Today's classes: ${todays.map((c) => `${c.subject} ${formatTime(c.start)}–${formatTime(c.end)}`).join(', ')}.`
      : `There are no classes on ${current.day}.`);
  }

  const enrolled = (student.student_courses || []).map((sc) => sc.courses?.name).filter(Boolean);
  if (!enrolled.includes(current.subject)) {
    return fail(res, 403, `${student.name} (${usn}) is not enrolled in ${current.subject}, so attendance cannot be recorded for this class. `
      + (enrolled.length ? `Enrolled courses: ${enrolled.join(', ')}.` : 'No courses are assigned yet — ask the admin to add them.'));
  }

  const slotLabel = `${current.subject} (${current.day} ${formatTime(current.start)}–${formatTime(current.end)})`;
  const record = {
    source: 'face_scan', student_uuid: student.id, student_id: usn, student_name: student.name,
    course_id: current.slot.courseId, course_label: current.subject, schedule_id: current.slot.id,
    class_day: current.day, class_start: current.start, class_end: current.end,
    attendance_date: toLocalDateKey(now), recognized_at: now.toISOString(),
  };
  const { data: saved, error: insertError } = await db.from('attendance_records').insert(record).select('*').single();
  if (isUniqueViolation(insertError)) return fail(res, 409, `Attendance Already Recorded for ${slotLabel}.`, { code: 'ALREADY_RECORDED' });
  if (insertError) throw insertError;
  res.json({ message: `Attendance recorded for ${slotLabel}`, log: toLogDto(saved) });
}));

// ── Admin endpoints ─────────────────────────────────────────────────────────
app.get('/api/auth/me', requireAdmin, (req, res) => res.json({ admin: req.admin }));

// Admin login now happens with Supabase Auth in the browser.
app.post(['/signin', '/signup'], (req, res) => fail(res, 410, 'Please sign in from the admin login page.'));

app.get('/api/students', requireAdmin, asyncRoute(async (req, res) => {
  const { data, error } = await db.from('students').select(STUDENT_SELECT).order('enrolled_at', { ascending: false });
  if (error) throw error;
  res.json(data.map(toStudentDto));
}));

app.post('/api/students', requireAdmin, asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const usn = String(req.body.usn || '').trim();
  if (!name || !usn) return fail(res, 400, 'Student name and Student ID are required');
  const resolved = await resolveCourses(req.body.courses);
  if (resolved.error) return fail(res, 400, resolved.error);

  const { data: student, error } = await db.from('students').insert({ name, student_id: usn }).select('id').single();
  if (isUniqueViolation(error)) return fail(res, 409, `A student with Student ID ${usn} already exists.`);
  if (error) throw error;
  const { error: linkError } = await db.from('student_courses').insert(resolved.courses.map((c) => ({ student_uuid: student.id, course_id: c.id })));
  if (linkError) {
    await db.from('students').delete().eq('id', student.id); // keep it all-or-nothing
    throw linkError;
  }
  res.json({ message: 'Student saved to database!' });
}));

app.put('/api/students/:id/courses', requireAdmin, asyncRoute(async (req, res) => {
  const resolved = await resolveCourses(req.body.courses);
  if (resolved.error) return fail(res, 400, resolved.error);
  const { data: student, error } = await db.from('students').select('id').eq('id', req.params.id).maybeSingle();
  if (error && error.code !== '22P02') throw error;
  if (!student) return fail(res, 404, 'Student not found (it may have been deleted)');

  const ids = resolved.courses.map((c) => c.id);
  const { error: addError } = await db.from('student_courses').upsert(ids.map((course_id) => ({ student_uuid: student.id, course_id })), { onConflict: 'student_uuid,course_id', ignoreDuplicates: true });
  if (addError) throw addError;
  const { error: removeError } = await db.from('student_courses').delete().eq('student_uuid', student.id).not('course_id', 'in', `(${ids.join(',')})`);
  if (removeError) throw removeError;

  const { data: updated, error: readError } = await db.from('students').select(STUDENT_SELECT).eq('id', student.id).single();
  if (readError) throw readError;
  const dto = toStudentDto(updated);
  res.json({ message: `Updated courses for ${dto.name}: ${dto.courses.join(', ')}`, student: dto });
}));

app.delete('/api/students/:id', requireAdmin, asyncRoute(async (req, res) => {
  const { data: student, error } = await db.from('students').select('id, student_id, name').eq('id', req.params.id).maybeSingle();
  if (error && error.code !== '22P02') throw error;
  if (!student) return fail(res, 404, 'Student not found (it may already have been deleted)');

  // Face images first: if the face API is unreachable, stop before touching the database.
  let faceFiles = 0;
  try {
    const r = await fetch(`${FACE_API_URL}/enroll/${encodeURIComponent(student.student_id)}`, {
      method: 'DELETE', headers: { 'X-Internal-Key': livenessSecret() || '' },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.message || `HTTP ${r.status}`);
    faceFiles = body.files || 0;
  } catch (err) {
    return fail(res, 502, `Could not delete face data (${err.message}). Make sure the face API is running on ${FACE_API_URL}. Nothing was deleted.`);
  }

  const { data: removed, error: attError } = await db.from('attendance_records').delete().eq('student_id', student.student_id).select('source');
  if (attError) throw attError;
  const { error: delError } = await db.from('students').delete().eq('id', student.id); // course links cascade
  if (delError) throw delError;
  const attendance = removed.filter((r) => r.source === 'manual').length;
  const periodwiseAttendance = removed.length - attendance;
  res.json({
    message: `Deleted ${student.name} (${student.student_id}), ${faceFiles} face image(s), and ${removed.length} attendance record(s).`,
    deleted: { student: 1, faceFiles, attendance, periodwiseAttendance },
  });
}));

async function listAttendance(source, res) {
  const { data, error } = await db.from('attendance_records').select('*').eq('source', source).order('recognized_at', { ascending: false });
  if (error) throw error;
  res.json(data.map(toLogDto));
}
app.get('/api/attendance', requireAdmin, asyncRoute((req, res) => listAttendance('manual', res)));
app.get('/api/periodwise-attendance', requireAdmin, asyncRoute((req, res) => listAttendance('face_scan', res)));

// Manual attendance by an admin.
app.post('/api/attendance', requireAdmin, asyncRoute(async (req, res) => {
  const { usn, name, course, recognizedAt } = req.body;
  if (!usn) return fail(res, 400, 'Student ID is required');
  const { data: student, error } = await db.from('students').select('id, name, legacy_course_name, student_courses(courses(name))').eq('student_id', usn).maybeSingle();
  if (error) throw error;
  if (!student && (!name || !course)) return fail(res, 404, 'Student not found, and insufficient manual data provided');

  const when = recognizedAt ? new Date(recognizedAt) : new Date();
  if (Number.isNaN(when.getTime())) return fail(res, 400, 'Invalid date and time');
  const label = student ? (student.legacy_course_name || course || (student.student_courses || []).map((sc) => sc.courses?.name).filter(Boolean).join(', ')) : course;
  const { data: courseRow } = label ? await db.from('courses').select('id').eq('name', label).maybeSingle() : { data: null };

  const { error: insertError } = await db.from('attendance_records').insert({
    source: 'manual', student_uuid: student?.id ?? null, student_id: usn, student_name: student ? student.name : name,
    course_id: courseRow?.id ?? null, course_label: label || null, attendance_date: toLocalDateKey(when), recognized_at: when.toISOString(),
  });
  if (isUniqueViolation(insertError)) {
    const day = toLocalDateKey(when) === toLocalDateKey(new Date()) ? 'today' : `on ${when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    return fail(res, 409, `Attendance Already Recorded for ${student ? student.name : name || usn} ${day}.`, { code: 'ALREADY_RECORDED' });
  }
  if (insertError) throw insertError;
  res.json({ message: 'Attendance logged successfully' });
}));

app.get('/api/attendance/daily', requireAdmin, asyncRoute(async (req, res) => {
  const date = String(req.query.date || toLocalDateKey(new Date()));
  if (!DATE_KEY.test(date)) return fail(res, 400, 'Date must be in YYYY-MM-DD format');
  const [{ data: rows, error }, { data: students, error: sErr }] = await Promise.all([
    db.from('attendance_records').select('*').eq('attendance_date', date).order('recognized_at', { ascending: false }),
    db.from('students').select('student_id'),
  ]);
  if (error) throw error;
  if (sErr) throw sErr;
  const records = rows.map((r) => ({ ...toLogDto(r), source: r.source === 'face_scan' ? 'class' : 'manual', subject: r.course_label }));
  const presentIds = [...new Set(records.map((r) => r.usn))];
  const enrolledIds = new Set(students.map((s) => s.student_id));
  const bySubject = {};
  records.forEach((r) => { if (r.subject) bySubject[r.subject] = (bySubject[r.subject] || 0) + 1; });
  res.json({
    date, totalRecords: records.length, presentCount: presentIds.length, totalStudents: enrolledIds.size,
    absentCount: Math.max(enrolledIds.size - presentIds.filter((id) => enrolledIds.has(id)).length, 0), bySubject, records,
  });
}));

app.get('/api/attendance/dates', requireAdmin, asyncRoute(async (req, res) => {
  const { data, error } = await db.from('attendance_records').select('attendance_date');
  if (error) throw error;
  const counts = {};
  data.forEach((r) => { counts[r.attendance_date] = (counts[r.attendance_date] || 0) + 1; });
  res.json(Object.entries(counts).map(([date, records]) => ({ date, records })).sort((a, b) => b.date.localeCompare(a.date)));
}));

app.listen(PORT, () => console.log(`Attendance API (Supabase) running on http://localhost:${PORT}`));
