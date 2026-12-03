import { useEffect, useState } from 'react';
import { fmtBytes } from '../../shared/queue.ts';
import { cutText } from '../../shared/progressView.ts';
import { Snackbar } from './Snackbar.tsx';

type Week = { week: string; bytes: number };
type Reason = { reason: string; suggestions: number; decisions: number; keepRate: number | null; threshold?: number; defaultThreshold?: number; learned?: boolean };
type Data = { weeks: Week[]; totals: { deleted: number; kept: number; later: number; freedBytes: number }; reasons: Reason[] };

const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Your results: space freed, week by week, and how each category is doing (with what it has learned). */
export function Progress({ titleOf, onClose }: { titleOf: (reason: string) => string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const load = () => fetch('/api/progress').then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then(setData).catch(() => setError('Can’t load progress right now.'));
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const reset = async (reason: string) => {
    setWorking(true);
    try {
      const r = await fetch('/api/thresholds/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) });
      if (!r.ok) throw new Error();
      await load(); setError('');
    } catch { setError('Couldn’t reset that one.'); } finally { setWorking(false); }
  };

  const max = Math.max(1, ...(data?.weeks.map((w) => w.bytes) ?? []));
  const tallest = data?.weeks.reduce((b, w, i, ws) => (w.bytes > ws[b].bytes ? i : b), 0) ?? -1;

  return (
    <section className="progress" aria-label="Progress">
      <header className="appbar"><h2>Progress</h2></header>
      <Snackbar message={error} error onDismiss={() => setError('')} />
      {!data ? <p className="grid-empty">Loading…</p> : (
        <div className="progress-body">
          <div className="freed">
            <strong>{fmtBytes(data.totals.freedBytes)}</strong>
            <span>freed so far · {data.totals.deleted} deleted, {data.totals.kept} kept{data.totals.later ? `, ${data.totals.later} for later` : ''}</span>
          </div>

          <figure className="chart">
            <figcaption>Space freed each week</figcaption>
            <ol className="bars">
              {data.weeks.map((w, i) => (
                <li key={w.week} className="bar" tabIndex={0} aria-label={`Week of ${day(w.week)}: ${w.bytes ? fmtBytes(w.bytes) : 'nothing'}`}>
                  <span className={`bar-tip${i === tallest && w.bytes ? ' bar-tip-on' : ''}`}>{fmtBytes(w.bytes)}</span>
                  <span className="bar-fill" style={{ height: w.bytes ? `max(4px, ${(w.bytes / max) * 100}%)` : 0 }} />
                  <span className="bar-day">{i === data.weeks.length - 1 ? 'This week' : i % 4 === 0 ? day(w.week) : ''}</span>
                </li>
              ))}
            </ol>
            {data.weeks.every((w) => !w.bytes) && <p className="grid-empty">Nothing deleted in the last 12 weeks yet.</p>}
            <details className="chart-table">
              <summary>Show the numbers</summary>
              <table>
                <thead><tr><th scope="col">Week of</th><th scope="col">Freed</th></tr></thead>
                <tbody>{data.weeks.map((w) => <tr key={w.week}><td>{day(w.week)}</td><td>{w.bytes ? fmtBytes(w.bytes) : '–'}</td></tr>)}</tbody>
              </table>
            </details>
          </figure>

          <h3 className="section-title">Categories</h3>
          <ul className="recent-list reasons">
            {data.reasons.map((r) => (
              <li key={r.reason}>
                <div className="recent-meta">
                  <strong>{titleOf(r.reason)}</strong>
                  <span>{r.suggestions} suggested · {r.keepRate === null ? 'nothing decided yet' : `kept ${Math.round(r.keepRate * 100)}% of ${r.decisions}`}</span>
                  {r.threshold !== undefined && cutText(r.reason, r.threshold) && (
                    <span>{r.learned
                      ? `Learned from your swipes: flags ${cutText(r.reason, r.threshold)} (default ${cutText(r.reason, r.defaultThreshold!)}).`
                      : `Flags ${cutText(r.reason, r.threshold)}. Gets stricter if you keep most of these.`}</span>
                  )}
                </div>
                {r.learned && <button className="text-btn" disabled={working} onClick={() => reset(r.reason)}>Reset</button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
