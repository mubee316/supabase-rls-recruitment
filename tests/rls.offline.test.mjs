// Offline RLS tests: runs supabase/schema.sql in an in-memory Postgres (PGlite)
// with a minimal copy of Supabase's auth setup, then checks every rule as
// different users. No Supabase project or network needed, so it runs in CI.
//
//   npm run test:offline

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

// Minimal stand-in for what Supabase provides out of the box.
const supabaseShim = `
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;

  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    raw_user_meta_data jsonb default '{}'::jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant execute on function auth.uid() to anon, authenticated;

  -- Supabase grants everything on new public tables to these roles by default.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

let db;
const ids = {};

// Run SQL as a given user (or as anon when id is null). Always resets afterwards.
async function as(userId, sql, params = []) {
  await db.exec('reset role');
  if (userId) {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
    await db.exec('set role authenticated');
  } else {
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await db.exec('set role anon');
  }
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role');
  }
}

async function rejects(userId, sql, params) {
  await assert.rejects(as(userId, sql, params), /row-level security|permission denied/);
}

before(async () => {
  db = new PGlite();
  await db.exec(supabaseShim);
  await db.exec(schema);

  const users = [
    ['recruiterA', 'recruiter'],
    ['recruiterB', 'recruiter'],
    ['candidateA', 'candidate'],
    ['candidateB', 'candidate'],
    ['sneaky', 'admin'], // tries to sign up with a role that doesn't exist
  ];
  for (const [name, role] of users) {
    const r = await db.query(
      `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`,
      [`${name}@test.dev`, JSON.stringify({ role, full_name: name })],
    );
    ids[name] = r.rows[0].id;
  }
});

test('sign-up role is limited to candidate/recruiter', async () => {
  const r = await db.query(`select role from public.profiles where id = $1`, [ids.sneaky]);
  assert.equal(r.rows[0].role, 'candidate');
});

test('users cannot promote themselves to recruiter', async () => {
  await rejects(ids.candidateA, `update public.profiles set role = 'recruiter' where id = $1`, [ids.candidateA]);
});

test('users only see their own profile', async () => {
  const r = await as(ids.candidateA, `select id from public.profiles`);
  assert.deepEqual(r.rows.map((x) => x.id), [ids.candidateA]);
});

test('candidates cannot post jobs', async () => {
  await rejects(ids.candidateA, `insert into public.jobs (title) values ('Fake job')`);
});

test('recruiters post jobs; anyone (even signed out) can read them', async () => {
  const r = await as(ids.recruiterA, `insert into public.jobs (title, description) values ('Frontend Engineer', 'React') returning id`);
  ids.jobA = r.rows[0].id;
  const anon = await as(null, `select id from public.jobs`);
  assert.equal(anon.rows.length, 1);
});

test('recruiters cannot post jobs under someone else\'s name', async () => {
  await rejects(ids.recruiterB, `insert into public.jobs (title, recruiter_id) values ('Spoof', $1)`, [ids.recruiterA]);
});

test('other recruiters cannot edit or delete a job', async () => {
  const upd = await as(ids.recruiterB, `update public.jobs set title = 'Hijacked' where id = $1`, [ids.jobA]);
  const del = await as(ids.recruiterB, `delete from public.jobs where id = $1`, [ids.jobA]);
  assert.equal(upd.affectedRows, 0);
  assert.equal(del.affectedRows, 0);
});

test('candidates apply as themselves only', async () => {
  const cv = 'Frontend developer with React and Next.js in production.';
  const r = await as(ids.candidateA, `insert into public.applications (job_id, cv_text) values ($1, $2) returning id`, [ids.jobA, cv]);
  ids.appA = r.rows[0].id;
  await rejects(ids.candidateB, `insert into public.applications (job_id, cv_text, candidate_id) values ($1, $2, $3)`, [ids.jobA, cv, ids.candidateA]);
});

test('candidates cannot set their own status when applying', async () => {
  await rejects(ids.candidateB, `insert into public.applications (job_id, cv_text, status) values ($1, $2, 'shortlisted')`, [ids.jobA, 'I am definitely the best candidate for this.']);
});

test('recruiters cannot apply to jobs', async () => {
  await rejects(ids.recruiterB, `insert into public.applications (job_id, cv_text) values ($1, $2)`, [ids.jobA, 'Recruiter pretending to be a candidate here.']);
});

test('candidates only see their own applications', async () => {
  const a = await as(ids.candidateA, `select id from public.applications`);
  const b = await as(ids.candidateB, `select id from public.applications`);
  assert.equal(a.rows.length, 1);
  assert.equal(b.rows.length, 0);
});

test('candidates cannot change their own status', async () => {
  const r = await as(ids.candidateA, `update public.applications set status = 'shortlisted' where id = $1`, [ids.appA]);
  assert.equal(r.affectedRows, 0);
});

test('recruiters see applications to their own jobs only', async () => {
  const a = await as(ids.recruiterA, `select id from public.applications`);
  const b = await as(ids.recruiterB, `select id from public.applications`);
  assert.equal(a.rows.length, 1);
  assert.equal(b.rows.length, 0);
});

test('signed-out users see no applications', async () => {
  await rejects(null, `select id from public.applications`);
});

test('the job\'s recruiter can score; candidates and other recruiters cannot', async () => {
  await as(ids.recruiterA, `insert into public.assessments (application_id, score, reasoning) values ($1, 72, 'Strong React')`, [ids.appA]);
  await rejects(ids.candidateA, `insert into public.assessments (application_id, score) values ($1, 100)`, [ids.appA]);
  await rejects(ids.recruiterB, `insert into public.assessments (application_id, score) values ($1, 1)`, [ids.appA]);
});

test('candidates never see their score', async () => {
  const r = await as(ids.candidateA, `select * from public.assessments`);
  assert.equal(r.rows.length, 0);
  const upd = await as(ids.candidateA, `update public.assessments set score = 100 where application_id = $1`, [ids.appA]);
  assert.equal(upd.affectedRows, 0);
});

test('feedback is hidden from the candidate until it is sent', async () => {
  await as(ids.recruiterA, `insert into public.feedback (application_id, body) values ($1, 'Draft: strong React, light on testing')`, [ids.appA]);
  const before = await as(ids.candidateA, `select body from public.feedback`);
  assert.equal(before.rows.length, 0);

  await as(ids.recruiterA, `update public.feedback set sent_at = now() where application_id = $1`, [ids.appA]);
  const after = await as(ids.candidateA, `select body from public.feedback`);
  assert.equal(after.rows.length, 1);
});

test('candidates cannot edit their feedback', async () => {
  const r = await as(ids.candidateA, `update public.feedback set body = 'Perfect candidate' where application_id = $1`, [ids.appA]);
  assert.equal(r.affectedRows, 0);
});

test('the recruiter can update status on their own job only', async () => {
  const a = await as(ids.recruiterA, `update public.applications set status = 'rejected' where id = $1`, [ids.appA]);
  const b = await as(ids.recruiterB, `update public.applications set status = 'shortlisted' where id = $1`, [ids.appA]);
  assert.equal(a.affectedRows, 1);
  assert.equal(b.affectedRows, 0);
});

test('recruiters cannot move an application to another job', async () => {
  await rejects(ids.recruiterA, `update public.applications set job_id = gen_random_uuid() where id = $1`, [ids.appA]);
});
