import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isConfigured = Boolean(url && anonKey);

// The anon key is public by design. Every query this client makes is checked
// by the Row Level Security policies in supabase/schema.sql.
export const supabase = createClient(url ?? 'http://localhost', anonKey ?? 'missing');

export type Role = 'candidate' | 'recruiter';

export type Profile = { id: string; role: Role; full_name: string | null };
export type Job = { id: string; recruiter_id: string; title: string; description: string; created_at: string };
export type Application = {
  id: string;
  job_id: string;
  candidate_id: string;
  cv_text: string;
  status: 'submitted' | 'shortlisted' | 'rejected';
  created_at: string;
};
export type Assessment = { application_id: string; score: number; reasoning: string };
export type Feedback = { application_id: string; body: string; sent_at: string | null };
