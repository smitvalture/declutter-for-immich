// What the Backup card shows for a status from the Mac, and which buttons work.
import type { BackupStatus } from '../server/backup.ts';
import { fmtBytes } from './queue.ts';

export type BackupView = {
  title: string; detail: string; hint: string; storage: string;
  percent: number | null; // null while running = indeterminate bar
  running: boolean; canStart: boolean; canStop: boolean; canDelete: boolean;
};

const left = (sec: number) => sec < 60 ? 'under a minute left'
  : sec < 3600 ? `about ${Math.round(sec / 60)} min left`
  : `about ${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min left`;
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function backupView(s: Partial<BackupStatus> & { state: BackupStatus['state']; drive: BackupStatus['drive'] }): BackupView {
  const running = s.state === 'running', d = s.drive;
  const driveOk = !d || (d.connected && d.writable); // unknown until the Mac answers: let Start try
  const has = (s.backupBytes ?? 0) > 0;
  const title = running ? 'Backing up' : s.state === 'failed' ? 'Backup didn’t finish' : s.state === 'stopped' ? 'Backup stopped'
    : s.lastGood || s.state === 'done' ? 'Backed up' : 'Not backed up yet';
  const detail = !running ? ''
    : s.phase === 'dump' ? 'Saving the Immich database…'
    : s.phase === 'deleting' ? 'Deleting the backup…'
    : s.phase !== 'copying' || s.percent === undefined ? 'Checking what changed…'
    : [`${s.percent}%`, s.rateBps ? `${fmtBytes(s.rateBps * 60)}/min` : '', s.etaSec ? left(s.etaSec) : ''].filter(Boolean).join(' · ');
  const hint = d && !d.connected ? 'Plug in My Passport to back up.'
    : d && !d.writable ? 'My Passport is read-only. Turn on xntfs (File System Extensions) on the Mac.'
    : s.state === 'failed' ? s.message ?? 'Something went wrong. Try again.'
    : s.state === 'stopped' ? 'Stopped. Start again to pick up where it left off.'
    : !running && s.lastGood ? `Last finished ${when(s.lastGood)}.` : '';
  const storage = !d || !d.connected ? ''
    : has ? `Backup uses ${fmtBytes(s.backupBytes!)} · ${fmtBytes(d.freeBytes)} free on My Passport`
    : `No backup on My Passport · ${fmtBytes(d.freeBytes)} free`;
  return {
    title, detail, hint, storage, running,
    percent: running && s.phase === 'copying' && typeof s.percent === 'number' ? s.percent : null,
    canStart: !running && driveOk, canStop: running, canDelete: !running && !!d && d.connected && d.writable && has,
  };
}
