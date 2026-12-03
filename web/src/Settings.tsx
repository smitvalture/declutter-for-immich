import { useEffect, useRef, useState } from 'react';
import { fmtBytes } from '../../shared/queue.ts';
import { readReminder, turnOff, turnOn, type Reminder } from './push.ts';
import { sendText, timeToSave } from '../../shared/reminder.ts';
import { Icon } from './Icon.tsx';
import { Snackbar } from './Snackbar.tsx';
import { Backup } from './Backup.tsx';
import { useScan } from './scan.ts';
import { scanRow } from '../../shared/scan.ts';
import type { ScanLog } from '../../server/db.ts';
import { ScanBar, ScanNow } from './ScanBar.tsx';
import { fmtTime, type Settings as ServerSettings, type Times } from '../../server/schedule.ts';
import type { Person } from '../../server/auth.ts';
import { signOut, type Me } from './Gate.tsx';

/** Everything that isn't a result: your account, reminders, scanning, and (admin) people and the backup. */
export function Settings({ me, titleOf, onClose }: { me: Me; titleOf: (reason: string) => string; onClose: () => void }) {
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setWorking(true);
    try { await fn(); setError(''); } catch (e) { setError((e as Error).message || 'That didn’t work. Try again.'); } finally { setWorking(false); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Reminders
  const [reminder, setReminder] = useState<Reminder | null>(null);
  useEffect(() => { readReminder().then(setReminder).catch(() => setReminder('unsupported')); }, []);
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState('');
  const sendNow = async () => {
    setSending(true); setSendNote('');
    try {
      const r = await fetch('/api/push/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await r.json().catch(() => ({}));
      setSendNote(r.ok ? sendText(body) : 'Couldn’t send right now. Try again.');
    } catch { setSendNote('Can’t reach Declutter right now.'); } finally { setSending(false); }
  };

  // The daily times (set by the admin). Edit a draft; save when the field is left or after a pause (typing on
  // desktop passes through other valid times, e.g. 02:00 on the way to 21:30 — those must never be saved).
  const [times, setTimes] = useState<ServerSettings>({ scanAt: '04:00', remindAt: '09:00' });
  useEffect(() => { fetch('/api/settings').then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then(setTimes).catch(() => {}); }, []);
  const [draft, setDraft] = useState<Partial<Times>>({});
  const timer = useRef<Record<string, number>>({});
  const saveTime = async (key: keyof Times, value: string) => {
    clearTimeout(timer.current[key]);
    const v = timeToSave(value, times[key]);
    if (!v) return;
    try {
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: v }) });
      if (!r.ok) throw new Error();
      setTimes(await r.json());
      setDraft((d) => ({ ...d, [key]: undefined }));
    } catch { setError('Couldn’t save that time.'); }
  };
  const editTime = (key: keyof Times, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
    clearTimeout(timer.current[key]);
    timer.current[key] = window.setTimeout(() => saveTime(key, value), 1500);
  };
  const timeField = (key: keyof Times, label: string) => (
    <label className="time-row"><span>{label}</span>
      <input type="time" value={draft[key] ?? times[key]} onChange={(e) => editTime(key, e.currentTarget.value)} onBlur={(e) => saveTime(key, e.currentTarget.value)} /></label>
  );

  // Scanning: live progress, and the history of recent scans.
  const [scans, setScans] = useState<ScanLog[]>([]);
  const loadScans = () => fetch('/api/scans').then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((b) => setScans(b.items)).catch(() => {});
  useEffect(() => { loadScans(); }, []);
  const scan = useScan(() => loadScans());

  // Admin: everyone using Declutter, how they're doing, and who may use it.
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => { if (me.isAdmin) fetch('/api/admin/people').then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((b) => setPeople(b.items)).catch(() => {}); }, [me.isAdmin]);
  const turn = (id: string, enabled: boolean) => act(async () => {
    const r = await fetch(`/api/admin/people/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) });
    if (!r.ok) throw new Error('Couldn’t change that.');
    setPeople((await r.json()).items);
  });

  return (
    <section className="progress" aria-label="Settings">
      <header className="appbar"><h2>Settings</h2></header>
      <Snackbar message={error} error onDismiss={() => setError('')} />
      <div className="progress-body">
        <div className="account">
          <span className="account-avatar" aria-hidden="true">{me.name.trim().charAt(0).toUpperCase()}</span>
          <span className="account-text"><strong>{me.name}</strong><span>{me.isAdmin ? 'Admin' : 'Signed in with Immich'}</span></span>
          <button className="text-btn" onClick={signOut}>Sign out</button>
        </div>

        <h3 className="section-title">Reminders</h3>
        <div className="reminder">
          {(reminder === 'on' || reminder === 'off') && (
            <label className="switch-row">
              <span className="switch-text"><Icon name="bell" /><span><strong>Daily reminder</strong><span>{fmtTime(times.remindAt)}, when there’s something new</span></span></span>
              <button type="button" role="switch" aria-checked={reminder === 'on'} className="switch" disabled={working}
                onClick={() => act(async () => setReminder(reminder === 'on' ? await turnOff() : await turnOn()))}><span className="switch-thumb" /></button>
            </label>
          )}
          {reminder === 'blocked' && <p>Notifications are blocked for this site. Allow them in the browser’s site settings, then come back here.</p>}
          {reminder === 'unsupported' && <p>This browser can’t show reminders. On a phone, open Declutter from its home screen icon.</p>}
          {me.isAdmin && timeField('remindAt', 'Reminder time (everyone)')}
          {reminder === 'on' && (
            <div className="manual">
              <button className="act act-small" disabled={sending} onClick={sendNow}><Icon name="bell" size={20} />{sending ? 'Sending…' : 'Send a reminder now'}</button>
            </div>
          )}
          {sendNote && <p role="status">{sendNote}</p>}
        </div>

        <h3 className="section-title">Scanning</h3>
        <div className="reminder">
          <p>Declutter looks for new suggestions by itself every day at {fmtTime(times.scanAt)}. Just added photos? Look now instead.</p>
          {me.isAdmin && timeField('scanAt', 'Daily scan at (everyone)')}
          <div className="manual"><ScanNow scan={scan} /></div>
          <ScanBar progress={scan.progress} />
          {scan.note && <p role="status">{scan.note}</p>}
          {scans.length > 0 && (
            <>
              <div className="divider" />
              <h4 className="scans-title">Recent scans</h4>
              <ul className="scans">
                {scans.map((e) => {
                  const r = scanRow(e, titleOf);
                  return (
                    <li key={e.startedAt} className={e.error ? 'scan-failed' : ''}>
                      <div className="scans-top"><strong>{r.when}</strong><span className="scans-outcome">{r.outcome}</span></div>
                      <span>{r.what}</span>
                      <span className="scans-detail">{r.detail}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>

        {me.isAdmin && people.length > 1 && (
          <>
            <h3 className="section-title">People</h3>
            <ul className="recent-list reasons">
              {people.map((p) => (
                <li key={p.id}>
                  <div className="recent-meta">
                    <strong>{p.name}{p.isAdmin ? ' (admin)' : ''}</strong>
                    <span>{fmtBytes(p.freedBytes)} freed · {p.deleted} deleted · {p.cards} waiting</span>
                  </div>
                  {!p.isAdmin && (
                    <button type="button" role="switch" aria-checked={p.enabled} aria-label={`${p.name} can use Declutter`} className="switch"
                      disabled={working} onClick={() => turn(p.id, !p.enabled)}><span className="switch-thumb" /></button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        {me.isAdmin && times.features?.backup && <><h3 className="section-title">Backup</h3><Backup /></>}
      </div>
    </section>
  );
}
