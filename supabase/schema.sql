-- Recruitment screening app: schema + Row Level Security
-- Run this once in the Supabase SQL editor (or with `psql`).
--
-- Rules enforced by the database (not the frontend):
--   1. Users can't choose to be anything other than candidate/recruiter, and can't change their role later.
--   2. Only recruiters can post jobs; only the job's owner can edit or delete it.
--   3. Candidates can only apply as themselves, and only see their own applications.
--   4. Candidates can't set their own score or status.
--   5. Recruiters only see applications to their own jobs.
--   6. Scores (assessments) are visible to the job's recruiter only, never to candidates.
--   7. A candidate sees feedback only after the recruiter has sent it.
--   8. Signed-out (anon) users see nothing except the public job list.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create type public.app_role as enum ('candidate', 'recruiter');

create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  role       public.app_role not null default 'candidate',
  full_name  text,
  created_at timestamptz not null default now()
);

create table public.jobs (
  id           uuid primary key default gen_random_uuid(),
  recruiter_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title        text not null check (char_length(title) between 3 and 120),
  description  text not null default '',
  created_at   timestamptz not null default now()
);

create table public.applications (
  id           uuid primary key default gen_random_uuid(),
  job_id       uuid not null references public.jobs (id) on delete cascade,
  candidate_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  cv_text      text not null check (char_length(cv_text) between 20 and 20000),
  status       text not null default 'submitted'
               check (status in ('submitted', 'shortlisted', 'rejected')),
  created_at   timestamptz not null default now(),
  unique (job_id, candidate_id)                  -- one application per job
);

-- Recruiter-only: the AI/recruiter score and reasoning.
create table public.assessments (
  application_id uuid primary key references public.applications (id) on delete cascade,
  score          int  not null check (score between 0 and 100),
  reasoning      text not null default '',
  updated_at     timestamptz not null default now()
);

-- Feedback for the candidate. Hidden from them until sent_at is set.
create table public.feedback (
  application_id uuid primary key references public.applications (id) on delete cascade,
  body           text not null,
  sent_at        timestamptz,
  updated_at     timestamptz not null default now()
);

-- Indexes on the columns the policies filter by (RLS runs on every query).
create index on public.jobs (recruiter_id);
create index on public.applications (job_id);
create index on public.applications (candidate_id);

-- ---------------------------------------------------------------------------
-- New users get a profile automatically.
-- Role comes from sign-up metadata, but only 'candidate' or 'recruiter' are accepted.
-- ---------------------------------------------------------------------------

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, role, full_name)
  values (
    new.id,
    case when new.raw_user_meta_data ->> 'role' = 'recruiter'
         then 'recruiter'::public.app_role
         else 'candidate'::public.app_role end,
    new.raw_user_meta_data ->> 'full_name'
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Helper functions used by policies.
-- SECURITY DEFINER so a policy on one table can look up another table without
-- triggering that table's policies (avoids recursion). search_path is pinned
-- so the functions can't be hijacked by objects in other schemas.
-- ---------------------------------------------------------------------------

create function public.is_recruiter()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'recruiter'
  );
$$;

create function public.owns_job(p_job_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.jobs
    where id = p_job_id and recruiter_id = (select auth.uid())
  );
$$;

create function public.recruiter_owns_application(p_application_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.applications a
    join public.jobs j on j.id = a.job_id
    where a.id = p_application_id and j.recruiter_id = (select auth.uid())
  );
$$;

create function public.candidate_owns_application(p_application_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.applications
    where id = p_application_id and candidate_id = (select auth.uid())
  );
$$;

revoke execute on function public.is_recruiter(),
                         public.owns_job(uuid),
                         public.recruiter_owns_application(uuid),
                         public.candidate_owns_application(uuid)
  from public, anon;
grant execute on function public.is_recruiter(),
                        public.owns_job(uuid),
                        public.recruiter_owns_application(uuid),
                        public.candidate_owns_application(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Turn RLS on. With RLS on and no policy, a table returns nothing.
-- ---------------------------------------------------------------------------

alter table public.profiles     enable row level security;
alter table public.jobs         enable row level security;
alter table public.applications enable row level security;
alter table public.assessments  enable row level security;
alter table public.feedback     enable row level security;

-- ---------------------------------------------------------------------------
-- Column-level privileges.
-- RLS decides WHICH ROWS a user can touch; grants decide WHICH COLUMNS.
-- Supabase grants everything to anon/authenticated by default, so tighten it.
-- ---------------------------------------------------------------------------

revoke all on public.profiles, public.jobs, public.applications,
              public.assessments, public.feedback from anon, authenticated;

grant select on public.jobs to anon, authenticated;            -- public job board

grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;  -- role is NOT updatable

grant insert (title, description), update (title, description), delete
  on public.jobs to authenticated;

grant select on public.applications to authenticated;
grant insert (job_id, cv_text) on public.applications to authenticated;  -- no status
grant update (status) on public.applications to authenticated;          -- recruiters only, via policy

grant select, insert, update, delete on public.assessments to authenticated;
grant select, insert, update, delete on public.feedback to authenticated;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

-- profiles: you can read and rename yourself. Nobody can insert (the trigger does it).
create policy "read own profile" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

create policy "update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- jobs: anyone can read; recruiters create their own; owners edit/delete.
create policy "anyone can read jobs" on public.jobs
  for select to anon, authenticated
  using (true);

create policy "recruiters create own jobs" on public.jobs
  for insert to authenticated
  with check (recruiter_id = (select auth.uid()) and (select public.is_recruiter()));

create policy "owners update jobs" on public.jobs
  for update to authenticated
  using (recruiter_id = (select auth.uid()))
  with check (recruiter_id = (select auth.uid()));

create policy "owners delete jobs" on public.jobs
  for delete to authenticated
  using (recruiter_id = (select auth.uid()));

-- applications
create policy "candidates apply as themselves" on public.applications
  for insert to authenticated
  with check (candidate_id = (select auth.uid()) and not (select public.is_recruiter()));

create policy "candidates read own applications" on public.applications
  for select to authenticated
  using (candidate_id = (select auth.uid()));

create policy "recruiters read applications to their jobs" on public.applications
  for select to authenticated
  using (public.owns_job(job_id));

create policy "recruiters update status on their jobs" on public.applications
  for update to authenticated
  using (public.owns_job(job_id))
  with check (public.owns_job(job_id));

-- assessments: the job's recruiter only. Candidates have no policy, so they get nothing.
create policy "recruiter manages assessments" on public.assessments
  for all to authenticated
  using (public.recruiter_owns_application(application_id))
  with check (public.recruiter_owns_application(application_id));

-- feedback: recruiter writes it; candidate reads it only once sent.
create policy "recruiter manages feedback" on public.feedback
  for all to authenticated
  using (public.recruiter_owns_application(application_id))
  with check (public.recruiter_owns_application(application_id));

create policy "candidate reads sent feedback" on public.feedback
  for select to authenticated
  using (sent_at is not null and public.candidate_owns_application(application_id));
