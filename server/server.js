const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bodyParser = require('body-parser');


// Local MongoDB (legacy backend / rollback). Never hard-code credentials here.
const mongoURI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/faceenroll';

const app = express();
const PORT = 5001;

app.use(cors());
app.use(bodyParser.json());

mongoose.connect(mongoURI)
.then(async () => {
  console.log("MongoDB connected");
  try { await backfillAttendanceDates(); } catch (err) { console.error("Date backfill failed:", err); }
})
.catch((err) => console.error("MongoDB connection error:", err));


const studentSchema = new mongoose.Schema({
  name: String,
  usn:String,
  courseCode: String,
  courseName: String,
  courses: { type: [String], default: [] }, // timetable subjects the student may record attendance for
  enrolledAt: { type: Date, default: Date.now }
});

const Student = mongoose.model('Student', studentSchema);

// Validates a list of course names against the subjects in WEEKLY_TIMETABLE.
// Returns { courses } (trimmed, de-duplicated) or { error }.
function parseCourses(input) {
  if (input == null) return { error: "Select at least one course" };
  if (!Array.isArray(input)) return { error: "Courses must be a list" };
  const valid = getAllSubjects();
  const courses = [...new Set(input.map((c) => String(c).trim()).filter(Boolean))];
  if (courses.length === 0) return { error: "Select at least one course" };
  const unknown = courses.filter((c) => !valid.includes(c));
  if (unknown.length) return { error: `Unknown course(s): ${unknown.join(', ')}. Available: ${valid.join(', ')}` };
  return { courses };
}

app.post('/api/students', async (req, res) => {
  const name = String(req.body.name || "").trim();
  const usn = String(req.body.usn || "").trim();

  if (!name || !usn) {
    return res.status(400).json({ message: "Student name and Student ID are required" });
  }

  const parsed = parseCourses(req.body.courses);
  if (parsed.error) {
    return res.status(400).json({ message: parsed.error });
  }

  try {
    const newStudent = new Student({ name, usn, courses: parsed.courses });
    await newStudent.save();
    res.status(200).json({ message: "Student saved to database!" });
  } catch (err) {
    console.error("Error saving student:", err);
    res.status(500).json({ message: "Failed to save student" });
  }
});

app.get('/api/students', async (req, res) => {
  try {
    const students = await Student.find().sort({ enrolledAt: -1 });
    res.json(students);
  } catch (err) {
    console.error("Error fetching students:", err);
    res.status(500).json({ message: "Failed to fetch students" });
  }
});

// Kiosk lookup: only the name for a recognized Student ID (same endpoint as the Supabase backend).
app.get('/api/students/lookup/:studentId', async (req, res) => {
  try {
    const student = await Student.findOne({ usn: req.params.studentId }, { usn: 1, name: 1 });
    if (!student) return res.status(404).json({ message: "Student not enrolled" });
    res.json({ usn: student.usn, name: student.name });
  } catch (err) {
    console.error("Error looking up student:", err);
    res.status(500).json({ message: "Failed to look up student" });
  }
});

// Replace the list of courses a student is enrolled in.
app.put('/api/students/:id/courses', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid student id" });
  }
  const parsed = parseCourses(req.body.courses);
  if (parsed.error) {
    return res.status(400).json({ message: parsed.error });
  }
  try {
    const student = await Student.findByIdAndUpdate(id, { courses: parsed.courses }, { new: true });
    if (!student) {
      return res.status(404).json({ message: "Student not found (it may have been deleted)" });
    }
    res.json({ message: `Updated courses for ${student.name}: ${student.courses.join(', ')}`, student });
  } catch (err) {
    console.error("Error updating courses:", err);
    res.status(500).json({ message: "Failed to update courses" });
  }
});

// Permanently delete one student record, plus their face images and attendance records.
// Face images and attendance are keyed by Student ID (usn). If another student record shares
// the same ID, that data belongs to both, so only this record is removed.
const FACE_API_URL = process.env.FACE_API_URL || 'http://localhost:5000';

app.delete('/api/students/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: "Invalid student id" });
  }

  try {
    const student = await Student.findById(id);
    if (!student) {
      return res.status(404).json({ message: "Student not found (it may already have been deleted)" });
    }

    const { usn } = student;
    const sharedWith = await Student.countDocuments({ _id: { $ne: student._id }, usn });

    if (sharedWith > 0) {
      await Student.deleteOne({ _id: student._id });
      return res.json({
        message: `Deleted ${student.name} (${usn}). Face data and attendance were kept because ${sharedWith} other student record(s) use the same Student ID.`,
        deleted: { student: 1, faceFiles: 0, attendance: 0, periodwiseAttendance: 0 }
      });
    }

    // Remove face images first: if the face API is unreachable, stop before touching the
    // database, so a deleted student can never still be recognised from leftover images.
    let faceFiles = 0;
    try {
      const faceRes = await fetch(`${FACE_API_URL}/enroll/${encodeURIComponent(usn)}`, { method: 'DELETE' });
      const faceBody = await faceRes.json().catch(() => ({}));
      if (!faceRes.ok) throw new Error(faceBody.message || `HTTP ${faceRes.status}`);
      faceFiles = faceBody.files || 0;
    } catch (err) {
      console.error("Error deleting face data:", err);
      return res.status(502).json({
        message: `Could not delete face data (${err.message}). Make sure the face API is running on ${FACE_API_URL}. Nothing was deleted.`
      });
    }

    const [attendance, periodwise] = await Promise.all([
      AttendanceLog.deleteMany({ usn }),
      PeriodwiseAttendanceLog.deleteMany({ usn }),
    ]);
    await Student.deleteOne({ _id: student._id });

    res.json({
      message: `Deleted ${student.name} (${usn}), ${faceFiles} face image(s), and ${attendance.deletedCount + periodwise.deletedCount} attendance record(s).`,
      deleted: {
        student: 1,
        faceFiles,
        attendance: attendance.deletedCount,
        periodwiseAttendance: periodwise.deletedCount
      }
    });
  } catch (err) {
    console.error("Error deleting student:", err);
    res.status(500).json({ message: "Failed to delete student" });
  }
});


///////////////new log for attence storage////////

app.get('/api/attendance', async (req, res) => {
  try {
    const logs = await AttendanceLog.find().sort({ recognizedAt: -1 });
    res.json(logs);
  } catch (err) {
    console.error("Error fetching logs:", err);
    res.status(500).json({ message: "Failed to fetch attendance logs" });
  }
});


const attendanceLogSchema = new mongoose.Schema({
  usn: String,
  name: String,
  course: String,
  date: { type: String, index: true }, // local calendar day "YYYY-MM-DD"
  recognizedAt: { type: Date, default: Date.now }
});

const AttendanceLog = mongoose.model('AttendanceLog', attendanceLogSchema);

app.post('/api/attendance', async (req, res) => {
  const { usn, name, course, recognizedAt } = req.body;

  if (!usn) {
    return res.status(400).json({ message: "Student ID is required" });
  }

  try {
    let student = await Student.findOne({ usn });

    // If no student found, but name & course provided => allow manual entry
    if (!student && (!name || !course)) {
      return res.status(404).json({ message: "Student not found, and insufficient manual data provided" });
    }

    const recognizedDate = recognizedAt ? new Date(recognizedAt) : new Date();

    // Check for existing attendance on the same local calendar day as the attendance being recorded
    const dayStart = new Date(recognizedDate);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayStart.getDate() + 1);
    const existingLog = await AttendanceLog.findOne({
      usn,
      recognizedAt: { $gte: dayStart, $lt: dayEnd }
    });

    if (existingLog) {
      return res.status(409).json({ code: "ALREADY_RECORDED", message: `Attendance Already Recorded for ${existingLog.name || usn} ${toLocalDateKey(recognizedDate) === toLocalDateKey(new Date()) ? 'today' : 'on ' + recognizedDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.` });
    }

    // Use data from the DB or from manual fields
    const log = new AttendanceLog({
      usn,
      name: student ? student.name : name,
      course: student ? (student.courseName || student.course || course || (student.courses || []).join(", ")) : course,
      date: toLocalDateKey(recognizedDate),
      recognizedAt: recognizedDate
    });

    await log.save();

    res.status(200).json({ message: "Attendance logged successfully" });
  } catch (err) {
    console.error("Error logging attendance:", err);
    res.status(500).json({ message: "Failed to log attendance" });
  }
});



///////////////////////admin login and signup///////////
const AdminSchema = new mongoose.Schema({
  username: String,
  email: String,
  password: String,
});

const Admin = mongoose.model("Admin", AdminSchema);

// Passwords are stored as "scrypt$<salt>$<hash>" (Node's built-in crypto, no extra package).
const crypto = require('crypto');
const isHashed = (stored) => typeof stored === 'string' && stored.startsWith('scrypt$');
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}
function verifyPassword(password, stored) {
  if (!stored) return false;
  if (!isHashed(stored)) return password === stored; // legacy plain-text record
  const [, salt, hash] = stored.split('$');
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Public admin sign-up is disabled: the attendance kiosk can reach the admin login page,
// so anyone could otherwise create an admin account. Admin accounts are managed directly
// in the database.
app.post("/signup", (req, res) => {
  res.status(403).json({ message: "Admin sign-up is disabled. Contact the system administrator." });
});
/////////////////signin.///////
app.post("/signin", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  try {
    const admin = await Admin.findOne({ email });

    // Same message for unknown email and wrong password, so the login form
    // doesn't reveal which admin emails exist.
    if (!admin || !verifyPassword(password, admin.password)) {
      return res.status(401).json({ message: "Incorrect email or password" });
    }

    // Upgrade any password still stored in plain text to a hash.
    if (!isHashed(admin.password)) {
      admin.password = hashPassword(password);
      await admin.save();
    }

    res.status(200).json({ message: "Signin successful", admin: { username: admin.username, email: admin.email } });
  } catch (err) {
    console.error("Signin error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});


const periodwiseAttendanceLogSchema = new mongoose.Schema({
  usn: String,
  name: String,
  course: String,
  period: String,     // subject name (kept as "period" for existing logs and pages)
  day: String,        // e.g. "Saturday"
  startTime: String,  // "HH:MM" of the class slot
  endTime: String,
  date: { type: String, index: true }, // local calendar day "YYYY-MM-DD"
  recognizedAt: { type: Date, default: Date.now }
});

const PeriodwiseAttendanceLog = mongoose.model('PeriodwiseAttendanceLog', periodwiseAttendanceLogSchema);

// ───────────────────────── Attendance by date ─────────────────────────
// Every attendance record carries its local calendar day ("YYYY-MM-DD"), so each day's
// attendance is stored and queried separately.
function toLocalDateKey(d) {
  const date = new Date(d);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const DATE_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

// Give older records (saved before the date field existed) their day.
async function backfillAttendanceDates() {
  let updated = 0;
  for (const Model of [AttendanceLog, PeriodwiseAttendanceLog]) {
    const missing = await Model.find({ $or: [{ date: { $exists: false } }, { date: null }] }, { recognizedAt: 1 });
    if (missing.length) {
      await Model.bulkWrite(missing.map((doc) => ({
        updateOne: { filter: { _id: doc._id }, update: { $set: { date: toLocalDateKey(doc.recognizedAt) } } }
      })));
      updated += missing.length;
    }
  }
  if (updated) console.log(`Backfilled date on ${updated} attendance record(s)`);
}

// One day's attendance: every record (class + manual) and a summary.
app.get('/api/attendance/daily', async (req, res) => {
  const date = String(req.query.date || toLocalDateKey(new Date()));
  if (!DATE_KEY.test(date)) {
    return res.status(400).json({ message: "Date must be in YYYY-MM-DD format" });
  }
  try {
    const [classLogs, manualLogs, students] = await Promise.all([
      PeriodwiseAttendanceLog.find({ date }).lean(),
      AttendanceLog.find({ date }).lean(),
      Student.find({}, { usn: 1, name: 1 }).lean(),
    ]);
    const records = [
      ...classLogs.map((l) => ({ ...l, source: 'class', subject: l.period })),
      ...manualLogs.map((l) => ({ ...l, source: 'manual', subject: l.course })),
    ].sort((a, b) => new Date(b.recognizedAt) - new Date(a.recognizedAt));

    // A student counts once per day, however many classes they attended.
    const presentIds = [...new Set(records.map((r) => r.usn))];
    const enrolledIds = new Set(students.map((s) => s.usn));
    const presentEnrolled = presentIds.filter((id) => enrolledIds.has(id));

    const bySubject = {};
    records.forEach((r) => { if (r.subject) bySubject[r.subject] = (bySubject[r.subject] || 0) + 1; });

    res.json({
      date,
      totalRecords: records.length,
      presentCount: presentIds.length,
      totalStudents: enrolledIds.size,
      absentCount: Math.max(enrolledIds.size - presentEnrolled.length, 0),
      bySubject,
      records,
    });
  } catch (err) {
    console.error("Error fetching daily attendance:", err);
    res.status(500).json({ message: "Failed to fetch attendance for that date" });
  }
});

// Dates that have attendance, newest first, with record counts.
app.get('/api/attendance/dates', async (req, res) => {
  try {
    const group = [{ $group: { _id: '$date', records: { $sum: 1 } } }];
    const [a, b] = await Promise.all([AttendanceLog.aggregate(group), PeriodwiseAttendanceLog.aggregate(group)]);
    const counts = {};
    [...a, ...b].forEach(({ _id, records }) => { if (_id) counts[_id] = (counts[_id] || 0) + records; });
    res.json(Object.entries(counts).map(([date, records]) => ({ date, records })).sort((x, y) => y.date.localeCompare(x.date)));
  } catch (err) {
    console.error("Error fetching attendance dates:", err);
    res.status(500).json({ message: "Failed to fetch attendance dates" });
  }
});

// ── Liveness proof ──
// Class attendance is accepted only with a token from the face API proving that a live-face
// check AND face recognition both succeeded for this student moments ago. Tokens are signed
// (HMAC-SHA256 with a secret shared with the face API), expire quickly, and work once.
const fs = require('fs');
const path = require('path');
const TOKEN_MAX_AGE_SECONDS = 60;
const usedLivenessSessions = new Map(); // sid -> expiry ms

function livenessSecret() {
  if (process.env.FACE_TOKEN_SECRET) return process.env.FACE_TOKEN_SECRET;
  const file = path.join(__dirname, '..', '.face_token_secret');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}

function verifyLivenessToken(token, usn) {
  const secret = livenessSecret();
  if (!secret) return "Liveness verification is not configured on the server";
  if (typeof token !== 'string' || !token.includes('.')) return "Liveness verification is required";
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return "Invalid liveness proof";
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return "Invalid liveness proof";
  }
  const now = Date.now();
  if (data.usn !== usn) return "Liveness proof does not match this student";
  if (!data.iat || now / 1000 - data.iat > TOKEN_MAX_AGE_SECONDS) return "Liveness proof expired. Please verify again";
  for (const [sid, exp] of usedLivenessSessions) if (exp < now) usedLivenessSessions.delete(sid);
  if (usedLivenessSessions.has(data.sid)) return "Liveness proof already used. Please verify again";
  usedLivenessSessions.set(data.sid, now + TOKEN_MAX_AGE_SECONDS * 2000);
  return null;
}

app.post('/api/periodwise-attendance', async (req, res) => {
  const { usn, livenessToken } = req.body;

  if (!usn) {
    return res.status(400).json({ message: "Student ID is required" });
  }

  const livenessError = verifyLivenessToken(livenessToken, usn);
  if (livenessError) {
    return res.status(403).json({ code: "LIVENESS_REQUIRED", message: `Liveness Verification Failed – ${livenessError}.` });
  }
  // The server's clock decides the class slot (not a time sent by the browser).
  const recognizedAt = undefined;

  try {
    const student = await Student.findOne({ usn });

    if (!student) {
      console.log("Student not found");
      return res.status(404).json({ message: "Student not found" });
    }

    const now = recognizedAt ? new Date(recognizedAt) : new Date();
    if (Number.isNaN(now.getTime())) {
      return res.status(400).json({ message: "Invalid recognition time" });
    }

    const slot = getClassAt(now);
    if (!slot.subject) {
      const at = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      const todays = getClassesForDay(slot.day);
      return res.status(400).json({
        message: todays.length
          ? `No class is running on ${slot.day} at ${at}. Today's classes: ${describeClasses(todays)}.`
          : `There are no classes on ${slot.day}.`
      });
    }
    const period = slot.subject;

    // Only students enrolled in the running class may record attendance for it.
    // (Records sharing this Student ID are treated as one student.)
    const enrolledCourses = [...new Set(
      (await Student.find({ usn }, { courses: 1 })).flatMap((s) => s.courses || [])
    )];
    if (!enrolledCourses.includes(period)) {
      return res.status(403).json({
        message: `${student.name} (${usn}) is not enrolled in ${period}, so attendance cannot be recorded for this class. ` +
          (enrolledCourses.length ? `Enrolled courses: ${enrolledCourses.join(', ')}.` : `No courses are assigned yet — ask the admin to add them.`)
      });
    }

    // Local calendar day (not UTC), so "today" matches the timetable's clock.
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);

    // One record per student per class slot per day (a subject could appear twice in one day).
    const existingLog = await PeriodwiseAttendanceLog.findOne({
      usn,
      period,
      recognizedAt: { $gte: today, $lt: tomorrow },
      $or: [{ startTime: slot.start }, { startTime: { $exists: false } }]
    });

    const slotLabel = `${period} (${slot.day} ${formatTime(slot.start)}–${formatTime(slot.end)})`;

    if (existingLog) {
      return res.status(409).json({ code: "ALREADY_RECORDED", message: `Attendance Already Recorded for ${slotLabel}.` });
    }

    const log = new PeriodwiseAttendanceLog({
      usn,
      name: student.name,
      course: student.courseName || student.course || period,
      period,
      day: slot.day,
      startTime: slot.start,
      endTime: slot.end,
      date: toLocalDateKey(now),
      recognizedAt: now
    });

    await log.save();

    res.status(200).json({ message: `Attendance recorded for ${slotLabel}`, log });

  } catch (err) {
    console.error("Error logging periodwise attendance:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});




// ───────────────────────── Weekly class timetable ─────────────────────────
// The single source of truth for period-wise attendance (frontend reads it from GET /api/timetable).
// Times are 24h "HH:MM" in the server's local time zone. A class runs from `start` (inclusive)
// to `end` (exclusive), so back-to-back classes (10:00 end / 10:00 start) never overlap.
// Days with no entry (or an empty list) have no classes.
const WEEKLY_TIMETABLE = {
  Saturday: [
    { subject: 'Business Intelligence', start: '08:30', end: '10:00' },
    { subject: 'Computer Vision',       start: '10:00', end: '11:30' },
  ],
  Sunday: [
    { subject: 'Business Intelligence', start: '08:30', end: '10:00' },
    { subject: 'Computer Vision',       start: '13:00', end: '14:30' },
  ],
  Monday: [
    { subject: 'AI/ML',        start: '08:30', end: '10:00' },
    { subject: 'Data Science', start: '10:00', end: '11:30' },
  ],
  Tuesday: [
    { subject: 'AI/ML',        start: '08:30', end: '10:00' },
    { subject: 'Data Science', start: '10:00', end: '11:30' },
  ],
  Thursday: [
    { subject: 'Algorithm', start: '16:00', end: '17:30' },
  ],
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

const formatTime = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

const describeClasses = (classes) =>
  classes.map((c) => `${c.subject} ${formatTime(c.start)}–${formatTime(c.end)}`).join(', ');

// Fail fast on a typo or overlapping classes instead of silently mis-recording attendance.
(function validateTimetable() {
  for (const [day, classes] of Object.entries(WEEKLY_TIMETABLE)) {
    if (!DAY_NAMES.includes(day)) throw new Error(`Timetable: unknown day "${day}"`);
    const sorted = [...classes].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    sorted.forEach((c, i) => {
      if (!/^\d{2}:\d{2}$/.test(c.start) || !/^\d{2}:\d{2}$/.test(c.end) || toMinutes(c.end) <= toMinutes(c.start)) {
        throw new Error(`Timetable: invalid time range for ${c.subject} on ${day}`);
      }
      if (i > 0 && toMinutes(c.start) < toMinutes(sorted[i - 1].end)) {
        throw new Error(`Timetable: ${c.subject} overlaps ${sorted[i - 1].subject} on ${day}`);
      }
    });
  }
})();

// Every distinct subject in the timetable (the courses a student can enroll in).
const getAllSubjects = () =>
  [...new Set(Object.values(WEEKLY_TIMETABLE).flat().map((c) => c.subject))];

const getClassesForDay = (day) =>
  [...(WEEKLY_TIMETABLE[day] || [])].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));

// Returns { day, subject, start, end } for the class running at `date`, or { day, subject: null }.
function getClassAt(date) {
  const day = DAY_NAMES[date.getDay()];
  const now = date.getHours() * 60 + date.getMinutes();
  const current = getClassesForDay(day).find((c) => now >= toMinutes(c.start) && now < toMinutes(c.end));
  return current ? { day, ...current } : { day, subject: null };
}

app.get('/api/timetable', (req, res) => {
  const now = new Date();
  const week = DAY_NAMES.map((day) => ({ day, classes: getClassesForDay(day) }));
  // Week order starting Saturday (Bangladesh academic week).
  const ordered = [...week.slice(6), ...week.slice(0, 6)];
  res.json({ week: ordered, today: DAY_NAMES[now.getDay()], current: getClassAt(now), subjects: getAllSubjects() });
});

app.get('/api/periodwise-attendance', async(req,res)=>{
try{
  const logs=await PeriodwiseAttendanceLog.find().sort({recognizedAt:-1});
res.json(logs);
}catch{
  console.log("Error fetching periodwise logs:", err);
  res.status(500).json({ message: "Failed to fetch periodwise attendance logs" });
}
});





app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
