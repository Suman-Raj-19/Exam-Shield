-- =============================================================================
-- Exam-Shield (ExamGuard) — Supabase Postgres Schema
-- Best practices: RLS on every table, explicit TO roles, no auth.role(),
-- (select auth.uid()) initPlan caching, separated answer keys, FK indexes.
-- Run this in Supabase Dashboard -> SQL Editor for a dedicated Exam-Shield project.
-- =============================================================================

-- 1. Profiles (extends auth.users with safe server-side role — never use user_metadata)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null,
  roll_number text,
  role text not null default 'student' check (role in ('student', 'teacher')),
  created_at timestamptz not null default now()
);

-- 2. Exams
create table if not exists public.exams (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.profiles (id) on delete cascade,
  code text not null unique,
  title text not null,
  description text not null default '',
  mode text not null default 'school' check (mode in ('junior', 'school', 'cs')),
  duration_mins integer not null default 10 check (duration_mins between 1 and 240),
  max_strikes integer not null default 3 check (max_strikes between 1 and 20),
  shuffle_questions boolean not null default true,
  shuffle_options boolean not null default true,
  allow_audio boolean not null default false,
  is_published boolean not null default true,
  single_attempt boolean not null default false,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_exams_teacher_id on public.exams (teacher_id);
create index if not exists idx_exams_code on public.exams (code);
create index if not exists idx_exams_published_mode on public.exams (is_published, mode);

-- 3. Questions (safe student-facing payload — NO correct answers stored here)
create table if not exists public.exam_questions (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams (id) on delete cascade,
  sort_order integer not null default 0,
  type text not null check (type in ('mcq', 'short', 'code')),
  prompt text not null,
  emoji text,
  marks integer not null default 10 check (marks between 1 and 500),
  options jsonb,          -- array of option strings for MCQ
  fn_name text,           -- starter function name for coding
  starter_code text,      -- starter template for coding
  public_tests jsonb,     -- visible sample test cases for students
  created_at timestamptz not null default now()
);

create index if not exists idx_exam_questions_exam_id on public.exam_questions (exam_id, sort_order);

-- 4. Answer Keys (LOCKED: readable ONLY by the owning teacher; never exposed to students)
create table if not exists public.exam_answer_keys (
  question_id uuid primary key references public.exam_questions (id) on delete cascade,
  exam_id uuid not null references public.exams (id) on delete cascade,
  correct_index integer,
  keywords jsonb,
  hidden_tests jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_exam_answer_keys_exam_id on public.exam_answer_keys (exam_id);

-- 5. Exam Submissions (audit report metadata)
create table if not exists public.exam_submissions (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams (id) on delete cascade,
  student_user_id uuid references auth.users (id) on delete set null,
  student_name text not null,
  student_roll text not null,
  exam_code text not null,
  score_earned integer not null default 0,
  score_total integer not null default 0,
  percent integer not null default 0 check (percent between 0 and 100),
  answered_count integer not null default 0,
  total_questions integer not null default 0,
  integrity integer not null default 100 check (integrity between 0 and 100),
  strikes integer not null default 0,
  max_strikes integer not null default 3,
  violations_count integer not null default 0,
  status text not null default 'SUBMITTED_CLEAN'
    check (status in ('SUBMITTED_CLEAN', 'AUTO_SUBMITTED_VIOLATION', 'AUTO_SUBMITTED_TIMEOUT')),
  time_taken_secs integer not null default 0,
  review jsonb not null default '[]'::jsonb,
  submitted_at timestamptz not null default now()
);

create index if not exists idx_submissions_exam_id on public.exam_submissions (exam_id, submitted_at desc);
create index if not exists idx_submissions_student_user_id on public.exam_submissions (student_user_id);

-- 6. Proctor Incidents (timestamped violations + optional compressed snapshot)
create table if not exists public.proctor_incidents (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.exam_submissions (id) on delete cascade,
  type text not null,
  message text not null,
  severity text not null default 'warning' check (severity in ('warning', 'strike')),
  penalty integer not null default 0,
  snapshot_data_url text,  -- compressed JPEG thumbnail (or switch to Storage path in production)
  occurred_at timestamptz not null default now()
);

create index if not exists idx_incidents_submission_id on public.proctor_incidents (submission_id, occurred_at desc);

-- =============================================================================
-- Trigger: auto-update exams.updated_at
-- =============================================================================
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_exams_updated_at on public.exams;
create trigger trg_exams_updated_at
  before update on public.exams
  for each row execute function public.handle_updated_at();

-- =============================================================================
-- Trigger: auto-create profile row on signup (defaults to 'student')
-- Promote a teacher manually in SQL Editor:
--   update public.profiles set role = 'teacher' where id = '<user-uuid>';
-- =============================================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    'student'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Restrict direct RPC execution of trigger helper from anon/authenticated
revoke execute on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =============================================================================
-- Enable Row Level Security (RLS) on every exposed table
-- =============================================================================
alter table public.profiles enable row level security;
alter table public.exams enable row level security;
alter table public.exam_questions enable row level security;
alter table public.exam_answer_keys enable row level security;
alter table public.exam_submissions enable row level security;
alter table public.proctor_incidents enable row level security;

-- Explicit API role grants
grant select, update on public.profiles to authenticated;
grant select on public.exams, public.exam_questions to anon, authenticated;
grant insert, update, delete on public.exams, public.exam_questions, public.exam_answer_keys to authenticated;
grant select on public.exam_answer_keys to authenticated;
grant insert on public.exam_submissions, public.proctor_incidents to anon, authenticated;
grant select on public.exam_submissions, public.proctor_incidents to authenticated;

-- ---- PROFILES ----
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "profiles_update_own_name"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check (
    (select auth.uid()) = id
    and role = (select p.role from public.profiles p where p.id = (select auth.uid()))
  );

-- ---- EXAMS ----
create policy "exams_select_published_public"
  on public.exams for select
  to anon, authenticated
  using (is_published = true);

create policy "exams_select_own_teacher"
  on public.exams for select
  to authenticated
  using ((select auth.uid()) = teacher_id);

create policy "exams_insert_teacher"
  on public.exams for insert
  to authenticated
  with check (
    (select auth.uid()) = teacher_id
    and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'teacher'
    )
  );

create policy "exams_update_teacher"
  on public.exams for update
  to authenticated
  using ((select auth.uid()) = teacher_id)
  with check ((select auth.uid()) = teacher_id);

create policy "exams_delete_teacher"
  on public.exams for delete
  to authenticated
  using ((select auth.uid()) = teacher_id);

-- ---- EXAM QUESTIONS ----
create policy "questions_select_published"
  on public.exam_questions for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.exams e
      where e.id = exam_questions.exam_id
        and (e.is_published = true or e.teacher_id = (select auth.uid()))
    )
  );

create policy "questions_manage_owner_teacher"
  on public.exam_questions for all
  to authenticated
  using (
    exists (
      select 1 from public.exams e
      where e.id = exam_questions.exam_id
        and e.teacher_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.exams e
      where e.id = exam_questions.exam_id
        and e.teacher_id = (select auth.uid())
    )
  );

-- ---- EXAM ANSWER KEYS (Teacher owner ONLY) ----
create policy "answer_keys_owner_teacher_only"
  on public.exam_answer_keys for all
  to authenticated
  using (
    exists (
      select 1 from public.exams e
      where e.id = exam_answer_keys.exam_id
        and e.teacher_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.exams e
      where e.id = exam_answer_keys.exam_id
        and e.teacher_id = (select auth.uid())
    )
  );

-- ---- EXAM SUBMISSIONS ----
create policy "submissions_insert_any_candidate"
  on public.exam_submissions for insert
  to anon, authenticated
  with check (
    exists (
      select 1 from public.exams e
      where e.id = exam_submissions.exam_id and e.is_published = true
    )
  );

create policy "submissions_select_student_own"
  on public.exam_submissions for select
  to authenticated
  using ((select auth.uid()) = student_user_id);

create policy "submissions_select_exam_teacher"
  on public.exam_submissions for select
  to authenticated
  using (
    exists (
      select 1 from public.exams e
      where e.id = exam_submissions.exam_id
        and e.teacher_id = (select auth.uid())
    )
  );

-- ---- PROCTOR INCIDENTS ----
create policy "incidents_insert_for_submission"
  on public.proctor_incidents for insert
  to anon, authenticated
  with check (
    exists (
      select 1 from public.exam_submissions s
      where s.id = proctor_incidents.submission_id
    )
  );

create policy "incidents_select_exam_teacher"
  on public.proctor_incidents for select
  to authenticated
  using (
    exists (
      select 1 from public.exam_submissions s
      join public.exams e on e.id = s.exam_id
      where s.id = proctor_incidents.submission_id
        and e.teacher_id = (select auth.uid())
    )
  );
