-- ============================================================================
-- DIU Smart Attendance — Supabase PostgreSQL schema
-- Run once in the Supabase dashboard → SQL Editor (safe to re-run).
--
-- Security model
--   * Every table has Row Level Security ENABLED and NO policies for the
--     `anon` / `authenticated` roles, so the browser can never read or write
--     these tables directly — not even with a logged-in session.
--   * Only the two backends (Node API, Python face API) touch the data, using
--     the service-role key from their server-side .env files (the service role
--     bypasses RLS by design). The browser talks only to those backends.
--   * Face images live in the PRIVATE Storage bucket `student-faces`
--     (no public URL, no storage policies → backend-only access).
--   * Admin login uses Supabase Auth; `public.admins` lists which Auth users
--     are administrators. The backends verify the session token AND this list.
-- ============================================================================

create extension if not exists pgcrypto;

-- ── Courses (timetable subjects) ────────────────────────────────────────────
create table if not exists public.courses (
  id          bigint generated always as identity primary key,
  name        text not null unique check (length(trim(name)) > 0),
  created_at  timestamptz not null default now()
);

-- ── Weekly class schedule ───────────────────────────────────────────────────
create table if not exists public.class_schedules (
  id           bigint generated always as identity primary key,
  course_id    bigint not null references public.courses(id) on delete cascade,
  day_of_week  smallint not null check (day_of_week between 0 and 6), -- 0 = Sunday … 6 = Saturday
  start_time   time not null,
  end_time     time not null,
  created_at   timestamptz not null default now(),
  check (end_time > start_time),
  unique (day_of_week, start_time)
);

-- No two classes may overlap on the same day.
create or replace function public.prevent_schedule_overlap() returns trigger
language plpgsql as $$
begin
  if exists (
    select 1 from public.class_schedules s
    where s.day_of_week = new.day_of_week
      and s.id is distinct from new.id
      and s.start_time < new.end_time
      and new.start_time < s.end_time
  ) then
    raise exception 'Class overlaps another class on the same day';
  end if;
  return new;
end $$;

drop trigger if exists class_schedules_no_overlap on public.class_schedules;
create trigger class_schedules_no_overlap
  before insert or update on public.class_schedules
  for each row execute function public.prevent_schedule_overlap();

-- ── Students ────────────────────────────────────────────────────────────────
create table if not exists public.students (
  id                 uuid primary key default gen_random_uuid(),
  student_id         text not null unique check (length(trim(student_id)) > 0), -- the "Student ID" (was `usn`)
  name               text not null check (length(trim(name)) > 0),
  legacy_course_code text,  -- kept from older records (no longer collected)
  legacy_course_name text,
  legacy_mongo_id    text unique, -- original MongoDB _id, for traceability
  enrolled_at        timestamptz not null default now()
);

-- ── Course enrollment (many-to-many) ────────────────────────────────────────
create table if not exists public.student_courses (
  student_uuid uuid   not null references public.students(id) on delete cascade,
  course_id    bigint not null references public.courses(id) on delete restrict,
  enrolled_at  timestamptz not null default now(),
  primary key (student_uuid, course_id)
);

-- ── Face images (files are in Storage bucket `student-faces`) ───────────────
create table if not exists public.face_images (
  id            uuid primary key default gen_random_uuid(),
  student_id    text not null,               -- Student ID (folder name in the bucket)
  storage_path  text not null unique,        -- e.g. "1848/1.jpg"
  sha256        text not null,
  size_bytes    integer,
  created_at    timestamptz not null default now()
);
create index if not exists face_images_student_id_idx on public.face_images (student_id);

-- ── Attendance (face scans + manual entries, one table) ─────────────────────
create table if not exists public.attendance_records (
  id               uuid primary key default gen_random_uuid(),
  source           text not null check (source in ('face_scan', 'manual')),
  student_uuid     uuid references public.students(id) on delete cascade, -- null for manual entries of unknown students
  student_id       text not null,         -- Student ID as recorded
  student_name     text,
  course_id        bigint references public.courses(id) on delete set null,
  course_label     text,                  -- subject / course text as recorded
  schedule_id      bigint references public.class_schedules(id) on delete set null,
  class_day        text,                  -- e.g. "Saturday" (face scans)
  class_start      time,
  class_end        time,
  attendance_date  date not null,         -- local calendar day the attendance belongs to
  recognized_at    timestamptz not null,
  legacy_mongo_id  text unique,
  created_at       timestamptz not null default now()
);
create index if not exists attendance_date_idx    on public.attendance_records (attendance_date);
create index if not exists attendance_student_idx on public.attendance_records (student_id, attendance_date);

-- Duplicate prevention enforced by the database itself (race-safe):
--   one face-scan record per student, per class slot, per day;
--   one manual record per student per day.
create unique index if not exists attendance_one_per_class
  on public.attendance_records (student_id, attendance_date, class_start)
  where source = 'face_scan';
create unique index if not exists attendance_one_manual_per_day
  on public.attendance_records (student_id, attendance_date)
  where source = 'manual';

-- ── Administrators (linked to Supabase Auth users) ──────────────────────────
create table if not exists public.admins (
  user_id              uuid primary key references auth.users(id) on delete cascade,
  email                text not null unique,
  username             text,
  legacy_password_hash text,   -- old scrypt hash, kept for the record only (Supabase Auth now handles passwords)
  created_at           timestamptz not null default now()
);

-- ── Row Level Security: deny-by-default on every table ──────────────────────
alter table public.courses            enable row level security;
alter table public.class_schedules    enable row level security;
alter table public.students           enable row level security;
alter table public.student_courses    enable row level security;
alter table public.face_images        enable row level security;
alter table public.attendance_records enable row level security;
alter table public.admins             enable row level security;

-- Also remove any default table privileges from the browser roles.
revoke all on public.courses, public.class_schedules, public.students, public.student_courses,
              public.face_images, public.attendance_records, public.admins
  from anon, authenticated;

-- The backends use the service role. Newer Supabase projects do not grant it access to
-- tables created in the SQL Editor automatically, so grant it explicitly (backend only).
grant usage on schema public to service_role;
grant select, insert, update, delete on public.courses, public.class_schedules, public.students,
      public.student_courses, public.face_images, public.attendance_records, public.admins
  to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ── Private Storage bucket for face images ──────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('student-faces', 'student-faces', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do update set public = false;
-- No storage.objects policies are created for this bucket, so only the
-- service role (backends) can read or write the images.
