# Recruit RLS

A small recruitment-screening app where **the database, not the frontend, decides who can see what.** Recruiters post jobs, score candidates and write feedback. Candidates apply and only see their feedback once it's been sent. Every rule is enforced by Supabase Row Level Security (RLS) and Postgres column privileges, and covered by tests.

Built with React, TypeScript, Vite and Supabase.

## Why

The Supabase anon key ships in the browser, so anyone can call the API directly and skip the UI entirely. Hiding a button is not security. Each request has to be checked by the database against the signed-in user.

## The rules

| # | Rule | How it's enforced |
|---|------|-------------------|
| 1 | Sign-up can only create a `candidate` or `recruiter`, never anything else | `handle_new_user()` trigger maps anything unknown to `candidate` |
| 2 | Nobody can change their own role | `role` column is not granted for update |
| 3 | Only recruiters post jobs, under their own ID | Insert policy checks `recruiter_id = auth.uid()` and `is_recruiter()` |
| 4 | Only the job's owner can edit or delete it | Update/delete policies on `recruiter_id` |
| 5 | Candidates apply as themselves, once per job, and can't set their status | Insert policy on `candidate_id`; only `job_id` and `cv_text` are insertable; unique constraint |
| 6 | Candidates see only their own applications; recruiters only those to their jobs | Two select policies |
| 7 | Only the job's recruiter can change status, and can't move an application to another job | Update policy plus `update (status)` column grant |
| 8 | Scores are visible to the job's recruiter only | `assessments` has no candidate policy at all |
| 9 | Feedback is hidden from the candidate until it's sent | Candidate select policy requires `sent_at is not null` |
| 10 | Signed-out users see the job board and nothing else | Only `jobs` is granted to `anon` |

The full schema and policies, with comments, are in [`supabase/schema.sql`](supabase/schema.sql).

### Design notes

- **Rows vs columns.** RLS controls which rows a user can touch; it can't stop a candidate from writing `status = 'shortlisted'` in a row they're allowed to insert. Column grants close that gap: candidates can only insert `job_id` and `cv_text`.
- **Sensitive data in separate tables.** Scores and feedback live in their own tables with their own policies, rather than as columns on `applications`. That way "candidate can read the application but not the score" is easy to get right.
- **No policy recursion.** Policies that need to look at another table (does this recruiter own the job behind this application?) call small `security definer` functions with a pinned `search_path`, instead of querying RLS-protected tables inside a policy.
- **Performance.** `auth.uid()` is wrapped as `(select auth.uid())` so Postgres evaluates it once per query rather than once per row, and the columns used in policies are indexed.
- **Default grants tightened.** Supabase grants everything on new tables to `anon` and `authenticated`. The schema revokes that and grants only what each role needs.

## Tests

**Offline (runs in CI):** `npm run test:offline` loads the schema into [PGlite](https://pglite.dev) (Postgres compiled to WebAssembly) with a small stand-in for Supabase's `auth` schema, then runs 20 checks as different users: recruiter A, recruiter B, candidate A, candidate B and signed out. It needs no Supabase project and runs on every push via GitHub Actions.

I also checked that the tests can fail: loosening the candidate read policy or removing the `sent_at` check makes the relevant tests fail.

**Live:** `npm run test:live` repeats the key checks against a real Supabase project through the public API with the anon key, the way someone bypassing the UI would. All 8 live checks pass against the hosted project.

**In the app:** each view has a "Try to break it" panel that sends requests the UI would never make (read every application, give yourself a score of 100, promote yourself to recruiter) and shows the database's answer.

## Run it

1. Create a Supabase project and run `supabase/schema.sql` in the SQL editor.
2. For local testing, turn off **Confirm email** (Authentication → Sign In / Providers → Email).
3. `cp .env.example .env` and add your project URL and anon key (Project Settings → API). Never use the `service_role` key in the frontend.
4. `npm install`, then `npm run dev`.
5. Create a recruiter and a candidate account in two different browsers, post a job, apply, score, send feedback, and try the "break it" buttons.

## What I'd add for production

- Rate limits and attempt limits on auth (Supabase has settings for both).
- CV files in Supabase Storage with matching storage policies, rather than pasted text.
- An audit log of status changes and sent feedback.
- Retention rules: delete CVs and feedback after a set period.
- Live RLS tests in CI against a separate staging project, using GitHub secrets.
