import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { supabase, type Application, type Feedback, type Job } from './supabase';
import Probe from './Probe';

export default function CandidateView({ userId }: { userId: string }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [apps, setApps] = useState<Application[]>([]);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [jobId, setJobId] = useState('');
  const [cv, setCv] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [j, a, f] = await Promise.all([
      supabase.from('jobs').select('*').order('created_at', { ascending: false }),
      // No filter needed: RLS only returns this candidate's own applications.
      supabase.from('applications').select('*').order('created_at', { ascending: false }),
      // Returns nothing until the recruiter sends the feedback.
      supabase.from('feedback').select('*'),
    ]);
    setError(j.error?.message || a.error?.message || f.error?.message || null);
    setJobs((j.data as Job[]) ?? []);
    setApps((a.data as Application[]) ?? []);
    setFeedback((f.data as Feedback[]) ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function apply(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.from('applications').insert({ job_id: jobId, cv_text: cv });
    if (error) return setError(error.message);
    setCv('');
    load();
  }

  const applied = new Set(apps.map((a) => a.job_id));
  const open = jobs.filter((j) => !applied.has(j.id));
  const myApp = apps[0];

  return (
    <div className="grid">
      <section className="card">
        <h2>Apply for a job</h2>
        {open.length === 0 ? <p className="muted">No open jobs you haven't applied to.</p> : (
          <form onSubmit={apply} className="stack">
            <label>
              Job
              <select value={jobId} onChange={(e) => setJobId(e.target.value)} required>
                <option value="">Choose a job…</option>
                {open.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
              </select>
            </label>
            <label>
              Paste your CV
              <textarea rows={6} value={cv} onChange={(e) => setCv(e.target.value)} minLength={20} required />
            </label>
            <button>Submit application</button>
          </form>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      <section className="card">
        <h2>Your applications</h2>
        {apps.length === 0 && <p className="muted">You haven't applied yet.</p>}
        {apps.map((a) => {
          const note = feedback.find((f) => f.application_id === a.id);
          return (
            <article key={a.id} className="application">
              <div className="row">
                <strong>{jobs.find((j) => j.id === a.job_id)?.title ?? 'Job'}</strong>
                <span className={`status ${a.status}`}>{a.status}</span>
              </div>
              {note ? <p className="feedback">{note.body}</p> : <p className="muted">No feedback yet.</p>}
            </article>
          );
        })}
      </section>

      <Probe
        title="Try to break it (as a candidate)"
        checks={[
          {
            label: 'Read every application in the database',
            run: async () => {
              const { data, error } = await supabase.from('applications').select('id, candidate_id');
              if (error) return `Refused: ${error.message}`;
              const others = (data ?? []).filter((a) => a.candidate_id !== userId).length;
              return `Got ${data?.length ?? 0} rows, ${others} belonging to other candidates.`;
            },
          },
          {
            label: 'Read my own score',
            run: async () => {
              const { data, error } = await supabase.from('assessments').select('*');
              if (error) return `Refused: ${error.message}`;
              return `Got ${data?.length ?? 0} rows. Scores are recruiter-only.`;
            },
          },
          {
            label: 'Give myself a score of 100',
            run: async () => {
              if (!myApp) return 'Apply to a job first.';
              const { error } = await supabase.from('assessments').insert({ application_id: myApp.id, score: 100 });
              return error ? `Refused: ${error.message}` : 'Allowed (this should not happen!)';
            },
          },
          {
            label: 'Shortlist myself',
            run: async () => {
              if (!myApp) return 'Apply to a job first.';
              const { data, error } = await supabase.from('applications').update({ status: 'shortlisted' }).eq('id', myApp.id).select();
              if (error) return `Refused: ${error.message}`;
              return `Rows changed: ${data?.length ?? 0}.`;
            },
          },
          {
            label: 'Promote myself to recruiter',
            run: async () => {
              const { error } = await supabase.from('profiles').update({ role: 'recruiter' }).eq('id', userId);
              return error ? `Refused: ${error.message}` : 'Allowed (this should not happen!)';
            },
          },
        ]}
      />
    </div>
  );
}
