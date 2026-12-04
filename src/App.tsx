import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isConfigured, supabase, type Profile } from './supabase';
import Auth from './Auth';
import RecruiterView from './RecruiterView';
import CandidateView from './CandidateView';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  // Depend on the user ID, not the session object: the session object changes
  // on every token refresh, and the profile doesn't need reloading for that.
  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) {
      setProfile(null);
      return;
    }
    supabase
      .from('profiles')
      .select('id, role, full_name')
      .eq('id', userId)
      .single()
      .then(({ data }) => setProfile(data as Profile | null));
  }, [userId]);

  if (!isConfigured) {
    return (
      <main className="container">
        <h1>Recruit RLS</h1>
        <p className="notice">
          Copy <code>.env.example</code> to <code>.env</code> and add your Supabase URL and anon key.
        </p>
      </main>
    );
  }

  if (loading) return <main className="container">Loading…</main>;

  return (
    <main className="container">
      <header className="header">
        <h1>Recruit RLS</h1>
        {session && (
          <div className="who">
            <span>
              {profile?.full_name || session.user.email} · <strong>{profile?.role ?? '…'}</strong>
            </span>
            <button className="secondary" onClick={() => supabase.auth.signOut()}>
              Sign out
            </button>
          </div>
        )}
      </header>

      {!session && <Auth />}
      {session && profile?.role === 'recruiter' && <RecruiterView userId={session.user.id} />}
      {session && profile?.role === 'candidate' && <CandidateView userId={session.user.id} />}
    </main>
  );
}
