import { useEffect, useRef, useState } from 'react';
import type { BackupStatus } from '../../server/backup.ts';
import { backupView } from '../../shared/backupView.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';
import { tick } from './haptics.ts';

type Status = BackupStatus;
const CHIP: Record<Status['state'], string> = { idle: 'Ready', running: 'Running', stopped: 'Stopped', done: 'Up to date', failed: 'Failed' };

/** Backup to My Passport: start, stop, delete, live progress (Material 3 card). */
export function Backup() {
  const [s, setS] = useState<Status | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const timer = useRef(0);

  const load = async () => {
    try {
      const r = await fetch('/api/backup');
      if (!r.ok) throw new Error();
      setS(await r.json()); setOffline(false);
    } catch { setOffline(true); }
  };
  const send = async (action: 'start' | 'stop' | 'delete' | 'refresh') => {
    setBusy(true);
    try {
      const r = await fetch('/api/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
      if (r.ok) setS(await r.json()); else setOffline(true);
    } catch { setOffline(true); } finally { setBusy(false); }
    window.setTimeout(load, 1200); // the Mac acts within a second or so
  };

  useEffect(() => { send('refresh'); }, []); // ask the Mac for fresh drive details
  // Live while running (every 2 s), relaxed otherwise; nothing while the app is in the background.
  useEffect(() => {
    const every = s?.state === 'running' ? 2000 : 15000;
    const poll = () => { if (!document.hidden) load(); };
    timer.current = window.setInterval(poll, every);
    return () => clearInterval(timer.current);
  }, [s?.state]);

  if (!s) return <div className="backup-card"><p className="backup-hint">{offline ? 'Can’t reach Declutter right now.' : 'Checking the backup…'}</p></div>;
  const v = backupView(s);
  const tone = s.state === 'failed' ? 'error' : v.running ? 'active' : s.state === 'done' ? 'ok' : 'neutral';

  return (
    <div className="backup-card">
      <div className="backup-head">
        <span className="backup-icon"><Icon name="backup" /></span>
        <div className="backup-titles">
          <strong>{v.title}</strong>
          <span>My Passport</span>
        </div>
        <span className={`status-chip status-${tone}`}>{v.running && <span className="chip-dot" />}{CHIP[s.state]}</span>
      </div>

      {v.running && (
        <div className="backup-progress" role="progressbar" aria-label="Backup progress" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={v.percent ?? undefined} aria-valuetext={v.detail}>
          <div className={`lp-track${v.percent === null ? ' lp-indeterminate' : ''}`}>
            <span className="lp-active" style={v.percent === null ? undefined : { width: `${v.percent}%` }} />
          </div>
          <p className="backup-detail">{v.detail}</p>
        </div>
      )}

      {(offline || v.hint) && <p className={`backup-hint${s.state === 'failed' || (s.drive && !s.drive.writable) ? ' backup-warn' : ''}`}>
        {offline ? 'Can’t reach Declutter right now.' : v.hint}</p>}
      {v.storage && <p className="backup-storage">{v.storage}</p>}

      <div className="backup-actions">
        {v.canStop
          ? <button className="act act-tonal act-small" disabled={busy} onClick={() => { tick(); send('stop'); }}><Icon name="stop" size={20} />Stop</button>
          : <button className="act act-keep act-small" disabled={busy || !v.canStart} onClick={() => { tick(); send('start'); }}><Icon name="backup" size={20} />{s.lastGood || (s.backupBytes ?? 0) > 0 ? 'Back up now' : 'Start backup'}</button>}
        {v.canDelete && <button className="text-btn text-danger" disabled={busy} onClick={() => setConfirm(true)}><Icon name="delete" size={20} />Delete backup…</button>}
      </div>

      <Sheet open={confirm} title="Delete the backup?" onClose={() => setConfirm(false)}>
        <p className="why">This removes the backup from My Passport{s.backupBytes ? ` (${(s.backupBytes / 1e9).toFixed(0)} GB)` : ''}. Your photos in Immich on the SSD aren’t touched. It can’t be undone.</p>
        <div className="sheet-actions">
          <button className="text-btn" onClick={() => setConfirm(false)}>Cancel</button>
          <button className="act act-delete act-small" disabled={busy} onClick={() => { setConfirm(false); tick(20); send('delete'); }}><Icon name="delete" size={20} />Delete backup</button>
        </div>
      </Sheet>
    </div>
  );
}
