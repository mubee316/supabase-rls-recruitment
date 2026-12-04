import { useState } from 'react';

type Check = { label: string; run: () => Promise<string> };

// Fires real requests the UI would never normally make, to show that the
// database refuses them. Hiding a button is not security; RLS is.
export default function Probe({ title, checks }: { title: string; checks: Check[] }) {
  const [results, setResults] = useState<Record<string, string>>({});

  async function run(check: Check) {
    setResults((r) => ({ ...r, [check.label]: 'Running…' }));
    try {
      const result = await check.run();
      setResults((r) => ({ ...r, [check.label]: result }));
    } catch (e) {
      setResults((r) => ({ ...r, [check.label]: `Error: ${(e as Error).message}` }));
    }
  }

  return (
    <section className="card probe">
      <h2>{title}</h2>
      <p className="muted">These buttons send requests straight to the database. The policies decide what comes back.</p>
      <ul className="list">
        {checks.map((c) => (
          <li key={c.label} className="probe-row">
            <button className="secondary" onClick={() => run(c)}>{c.label}</button>
            <span aria-live="polite">{results[c.label]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
