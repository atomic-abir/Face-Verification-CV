# MongoDB → Supabase migration

Backup taken before any change: `backups/pre-supabase-20261126-194240/`
(all MongoDB collections as Extended JSON + face images, verified by checksum).
MongoDB and `python-face-api/faces/` are **never modified or deleted** by the migration.

## Your part (one time)

1. **Create a project** at https://supabase.com (free tier is fine). Choose a region near you.
2. **Create the tables:** Supabase dashboard → *SQL Editor* → paste all of `server/supabase/schema.sql` → *Run*.
3. **Create the admin login:** *Authentication → Users → Add user → Create new user*
   - Email: your admin email address
   - Choose a password (the old one cannot be transferred: Supabase uses a different hashing scheme)
   - Tick *Auto Confirm User*
4. **Add the keys** (*Project Settings → API*). Never paste them in chat or commit them.
   - `server/.env` ← copy `server/.env.example`, fill `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`
   - `python-face-api/.env` ← copy `python-face-api/.env.example`, fill the same three values, **leave `FACE_STORAGE=local` for now**
   - `facefrontend/.env.local` ← copy `facefrontend/.env.example`, fill `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` only
5. Tell Claude it's ready.

## Then (Claude runs and verifies)

```bash
cd server
npm run migrate:dry-run   # shows what will be migrated, writes nothing
npm run migrate:apply     # migrates + verifies (safe to re-run)
npm run migrate:verify    # record-by-record + byte-for-byte image comparison, RLS lock-out check
```

Switch over only after `VERIFIED`:
- `python-face-api/.env`: `FACE_STORAGE=supabase`
- start the API with `npm run start:supabase` instead of `npm start`

Roll back at any time: stop `start:supabase`, set `FACE_STORAGE=local`, `npm start` — the MongoDB data and local images are untouched.

## What goes where

| Data | Supabase |
|---|---|
| Admin accounts | Supabase Auth users + `public.admins` (who is an admin) |
| Students | `public.students` (`student_id` = Student ID) |
| Courses / weekly timetable | `public.courses`, `public.class_schedules` |
| Course enrollment | `public.student_courses` |
| Attendance (face scans + manual, per date) | `public.attendance_records` (`attendance_date`, `source`) |
| Face images | private Storage bucket `student-faces` + `public.face_images` |

Security: RLS is enabled on every table with no browser policies, so the anon key can read nothing.
The service-role key exists only in the two server-side `.env` files.
