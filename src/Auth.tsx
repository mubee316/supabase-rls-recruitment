import { useState, type FormEvent } from 'react';
import { supabase, type Role } from './supabase';

export default function Auth() {
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('candidate');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const { error } =
      mode === 'sign-in'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({
            email,
            password,
            // The database trigger only accepts 'candidate' or 'recruiter' here.
            options: { data: { role, full_name: fullName } },
          });
    setBusy(false);
    if (error) setMessage(error.message);
    else if (mode === 'sign-up') setMessage('Account created. If email confirmation is on, check your inbox.');
  }

  return (
    <section className="card narrow">
      <div className="tabs">
        <button className={mode === 'sign-in' ? 'active' : ''} onClick={() => setMode('sign-in')}>
          Sign in
        </button>
        <button className={mode === 'sign-up' ? 'active' : ''} onClick={() => setMode('sign-up')}>
          Create account
        </button>
      </div>

      <form onSubmit={submit} className="stack">
        {mode === 'sign-up' && (
          <>
            <label>
              Full name
              <input value={fullName} onChange={(e) => setFullName(e.target.value)} required />
            </label>
            <fieldset className="roles">
              <legend>I am a</legend>
              <label>
                <input type="radio" checked={role === 'candidate'} onChange={() => setRole('candidate')} /> Candidate
              </label>
              <label>
                <input type="radio" checked={role === 'recruiter'} onChange={() => setRole('recruiter')} /> Recruiter
              </label>
            </fieldset>
          </>
        )}
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <button disabled={busy}>{busy ? 'Please wait…' : mode === 'sign-in' ? 'Sign in' : 'Create account'}</button>
        {message && <p className="notice">{message}</p>}
      </form>
    </section>
  );
}
