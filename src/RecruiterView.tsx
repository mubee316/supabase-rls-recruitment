import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { supabase, type Application, type Assessment, type Feedback, type Job } from './supabase';
import Probe from './Probe';

type Row = Application & { assessment?: Assessment; feedback?: Feedback };

export default function RecruiterView({ userId }: { userId: string }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [j, a, s, f] = await Promise.all([
      supabase.from('jobs').select('*').eq('recruiter_id', userId).order('created_at', { ascending: false }),
      // No filter needed: RLS only returns applications to this recruiter's jobs.
      supabase.from('applications').select('*').order('created_at', { ascending: false }),
      supabase.from('assessments').select('*'),
      supabase.from('feedback').select('*'),
    ]);
    const err = j.error || a.error || s.error || f.error;
    if (err) setError(err.message);
    setJobs((j.data as Job[]) ?? []);
    const byApp = <T extends { application_id: string }>(list: T[] | null) =>
      new Map((list ?? []).map((x) => [x.application_id, x]));
    const scores = byApp(s.data as Assessment[] | null);
    const notes = byApp(f.data as Feedback[] | null);
    setRows(((a.data as Application[]) ?? []).map((app) => ({ ...app, assessment: scores.get(app.id), feedback: notes.get(app.id) })));
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  async function postJob(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.from('jobs').insert({ title, description });
    if (error) return setError(error.message);
    setTitle('');
    setDescription('');
    load();
  }

  const jobTitle = (id: string) => jobs.find((j) => j.id === id)?.title ?? 'Unknown job';

  return (
    <div className="grid">
      <section className="card">
        <h2>Post a job</h2>
        <form onSubmit={postJob} className="stack">
          <label>
            Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} minLength={3} required />
          </label>
          <label>
            Description
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
          </label>
          <button>Post job</button>
        </form>
        <h3>Your jobs</h3>
        {jobs.length === 0 ? <p className="muted">No jobs yet.</p> : (
          <ul className="list">{jobs.map((j) => <li key={j.id}>{j.title}</li>)}</ul>
        )}
      </section>

      <section className="card">
        <h2>Applications to your jobs</h2>
        {error && <p className="error">{error}</p>}
        {rows.length === 0 && <p className="muted">No applications yet.</p>}
        {rows.map((row) => (
          <ApplicationCard key={row.id} row={row} jobTitle={jobTitle(row.job_id)} onChange={load} />
        ))}
      </section>

      <Probe
        title="Try to break it (as a recruiter)"
        checks={[
          {
            label: 'Read every application in the database',
            run: async () => {
              const { data, error } = await supabase.from('applications').select('id, job_id');
              if (error) return `Refused: ${error.message}`;
              const others = (data ?? []).filter((a) => !jobs.some((j) => j.id === a.job_id)).length;
              return `Got ${data?.length ?? 0} rows, ${others} of them from other recruiters' jobs.`;
            },
          },
          {
            label: "Read other users' profiles",
            run: async () => {
              const { data, error } = await supabase.from('profiles').select('id');
              if (error) return `Refused: ${error.message}`;
              return `Got ${data?.length ?? 0} profile(s): only your own.`;
            },
          },
          {
            label: 'Apply to a job as a candidate',
            run: async () => {
              const job = jobs[0];
              if (!job) return 'Post a job first.';
              const { error } = await supabase.from('applications').insert({ job_id: job.id, cv_text: 'Recruiter trying to apply as a candidate.' });
              return error ? `Refused: ${error.message}` : 'Allowed (this should not happen!)';
            },
          },
        ]}
      />
    </div>
  );
}

function ApplicationCard({ row, jobTitle, onChange }: { row: Row; jobTitle: string; onChange: () => void }) {
  const [score, setScore] = useState(row.assessment?.score ?? 50);
  const [reasoning, setReasoning] = useState(row.assessment?.reasoning ?? '');
  const [feedback, setFeedback] = useState(row.feedback?.body ?? '');
  const [error, setError] = useState<string | null>(null);

  async function run(action: PromiseLike<{ error: { message: string } | null }>) {
    const { error } = await action;
    setError(error?.message ?? null);
    if (!error) onChange();
  }

  return (
    <article className="application">
      <div className="row">
        <strong>{jobTitle}</strong>
        <span className="muted">Candidate {row.candidate_id.slice(0, 8)}</span>
      </div>
      <p className="cv">{row.cv_text}</p>

      <label>
        Status
        <select value={row.status} onChange={(e) => run(supabase.from('applications').update({ status: e.target.value }).eq('id', row.id))}>
          <option value="submitted">Submitted</option>
          <option value="shortlisted">Shortlisted</option>
          <option value="rejected">Rejected</option>
        </select>
      </label>

      <div className="split">
        <label>
          Score (private)
          <input type="number" min={0} max={100} value={score} onChange={(e) => setScore(Number(e.target.value))} />
        </label>
        <label className="grow">
          Reasoning (private)
          <input value={reasoning} onChange={(e) => setReasoning(e.target.value)} />
        </label>
        <button
          className="secondary"
          onClick={() => run(supabase.from('assessments').upsert({ application_id: row.id, score, reasoning, updated_at: new Date().toISOString() }))}
        >
          Save score
        </button>
      </div>

      <label>
        Feedback for the candidate
        <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
      </label>
      <div className="row">
        <button
          className="secondary"
          onClick={() => run(supabase.from('feedback').upsert({ application_id: row.id, body: feedback, updated_at: new Date().toISOString() }))}
        >
          Save draft
        </button>
        <button
          disabled={!feedback.trim()}
          onClick={() =>
            run(supabase.from('feedback').upsert({ application_id: row.id, body: feedback, sent_at: new Date().toISOString(), updated_at: new Date().toISOString() }))
          }
        >
          {row.feedback?.sent_at ? 'Resend feedback' : 'Send feedback'}
        </button>
        <span className="muted">{row.feedback?.sent_at ? 'Sent: the candidate can now read it.' : 'Not sent: the candidate cannot see it.'}</span>
      </div>
      {error && <p className="error">{error}</p>}
    </article>
  );
}
