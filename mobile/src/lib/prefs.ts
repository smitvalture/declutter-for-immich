import Storage from 'expo-sqlite/kv-store';
import { SCAN_GROUPS } from '../../../shared/scan.ts';
import type { ReminderState } from './reminder-core';

/** Choices kept on this phone (not the server): video quality and sound now; Settings edits the same keys later. */
export const prefs = {
  getQuality: (): 'light' | 'original' | null => {
    const q = Storage.getItemSync('video.quality');
    return q === 'light' || q === 'original' ? q : null;
  },
  setQuality: (q: 'light' | 'original') => Storage.setItemSync('video.quality', q),
  getSound: (): boolean => Storage.getItemSync('video.sound') === 'on', // off until turned on
  setSound: (on: boolean) => Storage.setItemSync('video.sound', on ? 'on' : 'off'),
  /** Scan now's last ticks (every group until something is chosen). */
  getScanChoice: (): string[] => {
    try { const v = JSON.parse(Storage.getItemSync('scan.choice') ?? 'null'); if (Array.isArray(v) && v.length) return v; } catch {}
    return SCAN_GROUPS.map((g) => g.key);
  },
  setScanChoice: (keys: string[]) => Storage.setItemSync('scan.choice', JSON.stringify(keys)),
  /** The daily reminder: on or off, and what it last announced / has scheduled. */
  getReminderOn: (): boolean => Storage.getItemSync('reminder.on') === 'on',
  setReminderOn: (on: boolean) => Storage.setItemSync('reminder.on', on ? 'on' : 'off'),
  getReminderState: (): ReminderState | null => {
    try { const v = JSON.parse(Storage.getItemSync('reminder.state') ?? 'null'); return v && typeof v.announced === 'number' ? v : null; } catch { return null; }
  },
  setReminderState: (s: ReminderState | null) => Storage.setItemSync('reminder.state', JSON.stringify(s)),
  /** The day this phone last asked whether a year in photos is coming (at most once a day, in December). */
  getWrappedChecked: (): string | null => Storage.getItemSync('wrapped.checked'),
  setWrappedChecked: (day: string) => Storage.setItemSync('wrapped.checked', day),
  /** The last photo family added through a share that this phone has told you about (null: never checked). */
  getUploadsSeen: (): number | null => { const v = Number(Storage.getItemSync('uploads.seen') ?? NaN); return Number.isInteger(v) ? v : null; },
  setUploadsSeen: (seq: number | null) => (seq === null ? Storage.removeItemSync('uploads.seen') : Storage.setItemSync('uploads.seen', String(seq))),
};
