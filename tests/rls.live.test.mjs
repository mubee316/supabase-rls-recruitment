// Live RLS tests: the same rules as the offline suite, but checked through the
// real Supabase API with the public anon key, the way an attacker would try.
//
// Needs in .env: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, TEST_PASSWORD, TEST_EMAIL
// and "Confirm email" turned off (Authentication -> Sign In / Providers -> Email).
// TEST_EMAIL is a real inbox; the four test users are plus-aliases of it.
//
//   npm run test:live

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

// Load .env ourselves so it works on every OS and editor. Windows tools often
// save files as UTF-16 or with a BOM, which `node --env-file` can't read.
function loadEnv(path) {
  if (!existsSync(path)) throw new Error(`No .env file found at ${path}. Copy .env.example to .env first.`);
  const buf = readFileSync(path);
  const utf16 = buf[0] === 0xff && buf[1] === 0xfe;
  const text = buf.toString(utf16 ? 'utf16le' : 'utf8').replace(/^﻿/, '');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}
loadEnv(new URL('../.env', import.meta.url));

const { VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key, TEST_PASSWORD: password, TEST_EMAIL: email } = process.env;
const missing = Object.entries({ VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key, TEST_PASSWORD: password, TEST_EMAIL: email })
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length) throw new Error(`Missing in .env: ${missing.join(', ')}`);

const [local, domain] = email.split('@');
const alias = (name) => `${local}+rls-${name}@${domain}`;
const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const users = {};
const run = Date.now().toString(36);
let jobId;
let appId;

async function signIn(name, role) {
  const client = newClient();
  let { data, error } = await client.auth.signInWithPassword({ email: alias(name), password });
  if (error) {
    ({ data, error } = await client.auth.signUp({ email: alias(name), password, options: { data: { role, full_name: `Test ${name}` } } }));
    if (error) throw error;
    if (!data.session) throw new Error('No session after sign-up: turn off "Confirm email" for this project.');
  }
  return { client, id: data.user.id };
}

before(async () => {
  users.recruiterA = await signIn('recruiter-a', 'recruiter');
  users.recruiterB = await signIn('recruiter-b', 'recruiter');
  users.candidateA = await signIn('candidate-a', 'candidate');
  users.candidateB = await signIn('candidate-b', 'candidate');
});

after(async () => {
  if (jobId) await users.recruiterA.client.from('jobs').delete().eq('id', jobId);
});

test('candidates cannot post jobs', async () => {
  const { error } = await users.candidateA.client.from('jobs').insert({ title: `Fake ${run}` });
  assert.ok(error, 'expected an RLS error');
});

test('recruiters post jobs that signed-out users can read', async () => {
  const { data, error } = await users.recruiterA.client.from('jobs').insert({ title: `RLS test job ${run}` }).select().single();
  assert.ifError(error);
  jobId = data.id;
  const anon = await newClient().from('jobs').select('id').eq('id', jobId);
  assert.equal(anon.data.length, 1);
});

test('other recruiters cannot edit the job', async () => {
  const { data } = await users.recruiterB.client.from('jobs').update({ title: 'Hijacked' }).eq('id', jobId).select();
  assert.equal(data.length, 0);
});

test('candidates apply as themselves, without setting their status', async () => {
  const cv = 'Frontend developer with React and Next.js in production.';
  const ok = await users.candidateA.client.from('applications').insert({ job_id: jobId, cv_text: cv }).select().single();
  assert.ifError(ok.error);
  appId = ok.data.id;

  const spoof = await users.candidateB.client.from('applications').insert({ job_id: jobId, cv_text: cv, candidate_id: users.candidateA.id });
  assert.ok(spoof.error, 'spoofed candidate_id should fail');

  const status = await users.candidateB.client.from('applications').insert({ job_id: jobId, cv_text: cv, status: 'shortlisted' });
  assert.ok(status.error, 'setting status on insert should fail');
});

test('applications are private to the candidate and the job owner', async () => {
  const count = async (u) => (await u.client.from('applications').select('id').eq('job_id', jobId)).data.length;
  assert.equal(await count(users.candidateA), 1);
  assert.equal(await count(users.candidateB), 0);
  assert.equal(await count(users.recruiterA), 1);
  assert.equal(await count(users.recruiterB), 0);
  const anon = await newClient().from('applications').select('id');
  assert.ok(anon.error || anon.data.length === 0);
});

test('scores are recruiter-only', async () => {
  const own = await users.recruiterA.client.from('assessments').insert({ application_id: appId, score: 72, reasoning: 'Strong React' });
  assert.ifError(own.error);
  const self = await users.candidateA.client.from('assessments').insert({ application_id: appId, score: 100 });
  assert.ok(self.error, 'candidate scoring themselves should fail');
  const peek = await users.candidateA.client.from('assessments').select('*');
  assert.equal(peek.data.length, 0);
});

test('feedback unlocks for the candidate only once sent', async () => {
  await users.recruiterA.client.from('feedback').insert({ application_id: appId, body: 'Strong React, light on testing.' });
  const hidden = await users.candidateA.client.from('feedback').select('*').eq('application_id', appId);
  assert.equal(hidden.data.length, 0);

  await users.recruiterA.client.from('feedback').update({ sent_at: new Date().toISOString() }).eq('application_id', appId);
  const visible = await users.candidateA.client.from('feedback').select('*').eq('application_id', appId);
  assert.equal(visible.data.length, 1);
});

test('candidates cannot shortlist themselves or become recruiters', async () => {
  const s = await users.candidateA.client.from('applications').update({ status: 'shortlisted' }).eq('id', appId).select();
  assert.ok(s.error || s.data.length === 0);
  const r = await users.candidateA.client.from('profiles').update({ role: 'recruiter' }).eq('id', users.candidateA.id);
  assert.ok(r.error, 'role change should fail');
});
