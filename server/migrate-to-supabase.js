#!/usr/bin/env node
/*
 * One-time migration: MongoDB (faceenroll) + local face images  →  Supabase.
 *
 *   node migrate-to-supabase.js            dry run: shows what would be migrated, writes nothing
 *   node migrate-to-supabase.js --apply    migrates (idempotent: safe to run again)
 *   node migrate-to-supabase.js --verify   compares Supabase with MongoDB + local images, record by record
 *
 * It NEVER deletes or changes anything in MongoDB or the local faces/ folder.
 * Requires server/.env (see .env.example) and schema.sql already run in Supabase.
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MongoClient } = require('mongodb');
const { createClient } = require('@supabase/supabase-js');
const { LEGACY_WEEKLY_TIMETABLE, DAY_NAMES, toLocalDateKey, hhmm } = require('./lib/shared');

const MODE = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--verify') ? 'verify' : 'dry-run';
const FACES_DIR = path.join(__dirname, '..', 'python-face-api', 'faces');
const BUCKET = 'student-faces';
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/faceenroll';

function need(name) {
  if (!process.env[name]) {
    console.error(`Missing ${name} in server/.env — copy server/.env.example and fill it in.`);
    process.exit(1);
  }
  return process.env[name];
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const ok = (cond, msg) => { console.log(`  ${cond ? 'OK  ' : 'FAIL'}  ${msg}`); return cond; };
async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

async function loadMongo() {
  const client = await MongoClient.connect(MONGO_URI);
  const db = client.db(new URL(MONGO_URI).pathname.slice(1) || 'faceenroll');
  const [students, admins, periodwise, manual] = await Promise.all([
    db.collection('students').find().sort({ _id: 1 }).toArray(),
    db.collection('admins').find().sort({ _id: 1 }).toArray(),
    db.collection('periodwiseattendancelogs').find().sort({ _id: 1 }).toArray(),
    db.collection('attendancelogs').find().sort({ _id: 1 }).toArray(),
  ]);
  await client.close();
  return { students, admins, periodwise, manual };
}

function loadLocalFaces() {
  if (!fs.existsSync(FACES_DIR)) return [];
  const files = [];
  for (const studentId of fs.readdirSync(FACES_DIR).sort()) {
    const dir = path.join(FACES_DIR, studentId);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir).sort()) {
      const buf = fs.readFileSync(path.join(dir, file));
      files.push({ studentId, storagePath: `${studentId}/${file}`, buf, sha: sha256(buf) });
    }
  }
  return files;
}

async function main() {
  const supabase = createClient(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  console.log(`Mode: ${MODE.toUpperCase()}   (MongoDB and local images are never modified)\n`);

  // Pre-flight: schema and bucket must exist.
  const probe = await supabase.from('courses').select('id').limit(1);
  if (probe.error) {
    console.error(`Supabase tables not found (${probe.error.message}).\nRun server/supabase/schema.sql in the Supabase SQL Editor first.`);
    process.exit(1);
  }
  const bucket = await supabase.storage.getBucket(BUCKET);
  if (bucket.error) {
    console.error(`Storage bucket "${BUCKET}" not found (${bucket.error.message}). Run schema.sql first.`);
    process.exit(1);
  }
  if (bucket.data.public) {
    console.error(`Storage bucket "${BUCKET}" is PUBLIC. It must be private — refusing to upload face images.`);
    process.exit(1);
  }

  const mongo = await loadMongo();
  const faces = loadLocalFaces();
  const subjects = new Set(Object.values(LEGACY_WEEKLY_TIMETABLE).flat().map((c) => c.subject));
  mongo.students.forEach((s) => (s.courses || []).forEach((c) => subjects.add(c)));

  console.log('Source data:');
  console.log(`  students: ${mongo.students.length}, admins: ${mongo.admins.length}, face-scan attendance: ${mongo.periodwise.length}, manual attendance: ${mongo.manual.length}`);
  console.log(`  courses: ${subjects.size}, class slots: ${Object.values(LEGACY_WEEKLY_TIMETABLE).flat().length}, face images: ${faces.length}\n`);

  if (MODE === 'dry-run') {
    console.log('Dry run only — nothing was written. Run with --apply to migrate.');
    return;
  }
  if (MODE === 'apply') await apply(supabase, mongo, faces, subjects);
  const passed = await verify(supabase, mongo, faces, subjects);
  process.exit(passed ? 0 : 2);
}

async function apply(supabase, mongo, faces, subjects) {
  console.log('Migrating…');

  // 1. Courses
  await must(supabase.from('courses').upsert([...subjects].map((name) => ({ name })), { onConflict: 'name', ignoreDuplicates: true }), 'courses');
  const courseRows = await must(supabase.from('courses').select('id, name'), 'read courses');
  const courseId = Object.fromEntries(courseRows.map((c) => [c.name, c.id]));
  console.log(`  courses: ${courseRows.length}`);

  // 2. Class schedules
  const slots = Object.entries(LEGACY_WEEKLY_TIMETABLE).flatMap(([day, classes]) =>
    classes.map((c) => ({ course_id: courseId[c.subject], day_of_week: DAY_NAMES.indexOf(day), start_time: c.start, end_time: c.end })));
  const existingSlots = await must(supabase.from('class_schedules').select('day_of_week, start_time'), 'read schedules');
  const have = new Set(existingSlots.map((s) => `${s.day_of_week}|${hhmm(s.start_time)}`));
  const newSlots = slots.filter((s) => !have.has(`${s.day_of_week}|${s.start_time}`));
  if (newSlots.length) await must(supabase.from('class_schedules').insert(newSlots), 'class_schedules');
  console.log(`  class schedule slots: ${slots.length} (${newSlots.length} inserted)`);

  // 3. Students + course enrollments
  for (const s of mongo.students) {
    const [row] = await must(supabase.from('students').upsert({
      student_id: s.usn,
      name: s.name,
      legacy_course_code: s.courseCode ?? null,
      legacy_course_name: s.courseName ?? s.course ?? null,
      legacy_mongo_id: String(s._id),
      enrolled_at: s.enrolledAt ? new Date(s.enrolledAt).toISOString() : new Date().toISOString(),
    }, { onConflict: 'student_id' }).select('id'), `student ${s.usn}`);
    const links = (s.courses || []).map((c) => ({ student_uuid: row.id, course_id: courseId[c] }));
    if (links.length) await must(supabase.from('student_courses').upsert(links, { onConflict: 'student_uuid,course_id', ignoreDuplicates: true }), `courses for ${s.usn}`);
  }
  console.log(`  students: ${mongo.students.length}`);

  // 4. Attendance (face scans + manual)
  const studentRows = await must(supabase.from('students').select('id, student_id'), 'read students');
  const studentUuid = Object.fromEntries(studentRows.map((s) => [s.student_id, s.id]));
  const scheduleRows = await must(supabase.from('class_schedules').select('id, day_of_week, start_time'), 'read schedules');
  const scheduleId = Object.fromEntries(scheduleRows.map((s) => [`${s.day_of_week}|${hhmm(s.start_time)}`, s.id]));
  const records = [
    ...mongo.periodwise.map((l) => ({
      source: 'face_scan',
      student_uuid: studentUuid[l.usn] ?? null,
      student_id: l.usn,
      student_name: l.name ?? null,
      course_id: courseId[l.period] ?? null,
      course_label: l.period ?? l.course ?? null,
      schedule_id: l.day && l.startTime ? scheduleId[`${DAY_NAMES.indexOf(l.day)}|${l.startTime}`] ?? null : null,
      class_day: l.day ?? null,
      class_start: l.startTime ?? null,
      class_end: l.endTime ?? null,
      attendance_date: l.date || toLocalDateKey(l.recognizedAt),
      recognized_at: new Date(l.recognizedAt).toISOString(),
      legacy_mongo_id: String(l._id),
    })),
    ...mongo.manual.map((l) => ({
      source: 'manual',
      student_uuid: studentUuid[l.usn] ?? null,
      student_id: l.usn,
      student_name: l.name ?? null,
      course_id: courseId[l.course] ?? null,
      course_label: l.course ?? null,
      attendance_date: l.date || toLocalDateKey(l.recognizedAt),
      recognized_at: new Date(l.recognizedAt).toISOString(),
      legacy_mongo_id: String(l._id),
    })),
  ];
  if (records.length) await must(supabase.from('attendance_records').upsert(records, { onConflict: 'legacy_mongo_id', ignoreDuplicates: true }), 'attendance');
  console.log(`  attendance records: ${records.length}`);

  // 5. Admins — linked to an existing Supabase Auth user with the same email.
  const users = await must(supabase.auth.admin.listUsers({ perPage: 1000 }), 'list auth users');
  for (const a of mongo.admins) {
    const user = users.users.find((u) => (u.email || '').toLowerCase() === a.email.toLowerCase());
    if (!user) {
      console.log(`  admin ${a.email}: NO Supabase Auth user with this email yet — create it in Authentication → Users, then re-run --apply.`);
      continue;
    }
    await must(supabase.from('admins').upsert({
      user_id: user.id, email: a.email.toLowerCase(), username: a.username ?? null, legacy_password_hash: a.password ?? null,
    }, { onConflict: 'user_id' }), `admin ${a.email}`);
    console.log(`  admin ${a.email}: linked to Supabase Auth user`);
  }

  // 6. Face images → private bucket (+ metadata)
  for (const f of faces) {
    const existing = await supabase.storage.from(BUCKET).download(f.storagePath);
    if (existing.data) {
      const remoteSha = sha256(Buffer.from(await existing.data.arrayBuffer()));
      if (remoteSha !== f.sha) throw new Error(`${f.storagePath} already exists in Storage with different content — not overwriting.`);
    } else {
      await must(supabase.storage.from(BUCKET).upload(f.storagePath, f.buf, { contentType: 'image/jpeg', upsert: false }), `upload ${f.storagePath}`);
    }
    await must(supabase.from('face_images').upsert({
      student_id: f.studentId, storage_path: f.storagePath, sha256: f.sha, size_bytes: f.buf.length,
    }, { onConflict: 'storage_path' }), `face metadata ${f.storagePath}`);
  }
  console.log(`  face images: ${faces.length} uploaded to private bucket "${BUCKET}"\n`);
}

async function verify(supabase, mongo, faces, subjects) {
  console.log('Verifying Supabase against MongoDB + local images…');
  let all = true;
  const t = (cond, msg) => { all = ok(cond, msg) && all; };

  const courses = await must(supabase.from('courses').select('id, name'), 'courses');
  t([...subjects].every((s) => courses.some((c) => c.name === s)), `all ${subjects.size} courses present`);
  const slots = await must(supabase.from('class_schedules').select('day_of_week, start_time, end_time, courses(name)'), 'schedules');
  const legacySlots = Object.entries(LEGACY_WEEKLY_TIMETABLE).flatMap(([day, cs]) => cs.map((c) => ({ day, ...c })));
  t(legacySlots.every((l) => slots.some((s) => s.day_of_week === DAY_NAMES.indexOf(l.day) && hhmm(s.start_time) === l.start
    && hhmm(s.end_time) === l.end && s.courses?.name === l.subject)), `all ${legacySlots.length} class schedule slots match`);

  const students = await must(supabase.from('students').select('id, student_id, name, legacy_mongo_id, enrolled_at, student_courses(courses(name))'), 'students');
  t(students.length >= mongo.students.length, `students: ${students.length} in Supabase, ${mongo.students.length} in MongoDB`);
  for (const s of mongo.students) {
    const r = students.find((x) => x.legacy_mongo_id === String(s._id));
    const remoteCourses = (r?.student_courses || []).map((sc) => sc.courses.name).sort();
    t(r && r.student_id === s.usn && r.name === s.name
      && new Date(r.enrolled_at).getTime() === new Date(s.enrolledAt).getTime()
      && JSON.stringify(remoteCourses) === JSON.stringify([...(s.courses || [])].sort()),
      `student ${s.usn} (${s.name}): ID, name, enrolled date, ${(s.courses || []).length} course(s)`);
  }

  const att = await must(supabase.from('attendance_records').select('source, student_id, course_label, attendance_date, recognized_at, class_start, legacy_mongo_id'), 'attendance');
  const source = [...mongo.periodwise.map((l) => ({ ...l, src: 'face_scan', label: l.period })), ...mongo.manual.map((l) => ({ ...l, src: 'manual', label: l.course }))];
  t(att.length >= source.length, `attendance records: ${att.length} in Supabase, ${source.length} in MongoDB`);
  for (const l of source) {
    const r = att.find((x) => x.legacy_mongo_id === String(l._id));
    t(r && r.source === l.src && r.student_id === l.usn && (r.course_label ?? null) === (l.label ?? null)
      && r.attendance_date === (l.date || toLocalDateKey(l.recognizedAt))
      && new Date(r.recognized_at).getTime() === new Date(l.recognizedAt).getTime(),
      `attendance ${l.usn} ${l.label ?? ''} on ${l.date || toLocalDateKey(l.recognizedAt)} (${l.src})`);
  }

  const admins = await must(supabase.from('admins').select('email'), 'admins');
  for (const a of mongo.admins) t(admins.some((x) => x.email === a.email.toLowerCase()), `admin ${a.email} linked to Supabase Auth`);

  const meta = await must(supabase.from('face_images').select('storage_path, sha256'), 'face metadata');
  for (const f of faces) {
    const dl = await supabase.storage.from(BUCKET).download(f.storagePath);
    const remoteSha = dl.data ? sha256(Buffer.from(await dl.data.arrayBuffer())) : null;
    t(remoteSha === f.sha && meta.some((m) => m.storage_path === f.storagePath && m.sha256 === f.sha),
      `face image ${f.storagePath}: byte-identical in private bucket`);
  }

  // Security: the browser's anon key must not be able to read anything.
  if (process.env.SUPABASE_ANON_KEY) {
    const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    for (const table of ['students', 'attendance_records', 'admins', 'face_images']) {
      const r = await anon.from(table).select('*').limit(1);
      t(r.error || (r.data || []).length === 0, `RLS: anon key cannot read ${table}`);
    }
    const img = faces[0] && await anon.storage.from(BUCKET).download(faces[0].storagePath);
    if (img) t(!img.data, 'Storage: anon key cannot download face images');
  } else {
    console.log('  (add SUPABASE_ANON_KEY to server/.env to also verify RLS from the browser key)');
  }

  console.log(`\n${all ? 'VERIFIED: Supabase matches MongoDB and local images.' : 'VERIFICATION FAILED — see FAIL lines above. Original data is untouched.'}`);
  return all;
}

main().catch((err) => {
  console.error(`\nMigration error: ${err.message}\nNothing in MongoDB or the local faces folder was changed.`);
  process.exit(1);
});
