import { fmtBytes } from './queue.ts';

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** What the "Send reminder now" button reports. */
export function sendText(body: { sent: number; removed: number; skipped?: string }): string {
  if (body.skipped === 'no-subscribers') return 'No device has the daily reminder on. Turn it on first.';
  return body.sent ? `Sent to ${n(body.sent, 'device')}.` : 'Couldn’t reach your devices. Try again.';
}

/** The time to save from a time field, or null: only a complete "HH:MM" that differs from what's saved. */
export const timeToSave = (draft: string, saved: string): string | null =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(draft) && draft !== saved ? draft : null;

/** The daily reminder's text. */
export const nudgeText = (cards: number, bytes: number) => `${cards} new suggestion${cards === 1 ? '' : 's'}, about ${fmtBytes(bytes)}`;

/** "21:30" → "9:30 PM". */
export function fmtTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}
