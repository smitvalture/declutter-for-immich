// The SSD → My Passport backup, controlled through a folder shared with the Mac (Docker can't see the drive):
// Declutter writes `request`; a launchd agent on the Mac acts on it and keeps `status.json` up to date.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Drive = { connected: boolean; writable: boolean; freeBytes: number; totalBytes: number };
export type BackupStatus = {
  state: 'idle' | 'running' | 'stopped' | 'done' | 'failed';
  phase?: 'dump' | 'scanning' | 'copying' | 'deleting';
  percent?: number; bytesDone?: number; rateBps?: number; etaSec?: number;
  startedAt?: string; finishedAt?: string; lastGood?: string; message?: string;
  backupBytes?: number; drive: Drive | null; updatedAt?: string;
};
export const ACTIONS = ['start', 'stop', 'delete', 'refresh'] as const;
export type BackupAction = (typeof ACTIONS)[number];
export const isAction = (a: unknown): a is BackupAction => ACTIONS.includes(a as BackupAction);

/** The Mac's last word on the backup; nothing (yet) or a half-written file reads as idle. */
export function readStatus(dir: string): BackupStatus {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8'));
    if (s && typeof s === 'object' && typeof s.state === 'string') return s;
  } catch {}
  return { state: 'idle', drive: null };
}

/** Ask the Mac to act. Written to a temp file and renamed, so the watcher never sees half a word. */
export function request(dir: string, action: BackupAction): void {
  if (!isAction(action)) throw new Error('unknown action');
  if (action === 'delete' && readStatus(dir).state === 'running') throw new Error('a backup is running');
  const tmp = join(dir, '.request.tmp');
  writeFileSync(tmp, action);
  renameSync(tmp, join(dir, 'request'));
}
