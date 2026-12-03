// When to remind, and about what: plain TypeScript (no React Native), tested by the root runner.
// The rule is the web push's: remind only when something is new since the last reminder.
import { nudgeText } from '../../../shared/reminder.ts';

/** `announced`: the newest card a reminder that has fired covered. `pending`: the scheduled one (`at` = epoch ms). */
export type ReminderState = { announced: number; pending: { upTo: number; at: number } | null };
type NewSince = { cards: number; bytes: number; upTo: number };

/** Today at `remindAt` (local time) while that's still ahead, else tomorrow. */
export function nextAt(remindAt: string, now: Date): Date {
  const [h, m] = remindAt.split(':').map(Number);
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  return t;
}

/** Turning reminders on: what's already waiting doesn't count as new. */
export const turnedOn = (upTo: number): ReminderState => ({ announced: upTo, pending: null });

/** A scheduled reminder whose time has passed has been shown: what it covered is announced. */
const settle = (s: ReminderState, now: Date): ReminderState =>
  s.pending && s.pending.at <= now.getTime() ? { announced: s.pending.upTo, pending: null } : s;

/** The `seq` to ask /api/new-since with. */
export const seqFor = (s: ReminderState, now: Date): number => settle(s, now).announced;

type Plan = { state: ReminderState; notify: { at: Date; body: string } | null; keep: boolean };

/**
 * Given what's new since `seqFor(s, now)`: the reminder to schedule (replacing any scheduled one), or none.
 * `stillScheduled`: the system still holds the scheduled reminder. Past its time, that means it's late (Android may
 * deliver inexact alarms late), not shown: `keep` — leave it alone this time.
 */
export function plan(s: ReminderState, reply: NewSince, remindAt: string, now: Date, stillScheduled = false): Plan {
  if (s.pending && s.pending.at <= now.getTime() && stillScheduled) return { state: s, notify: null, keep: true };
  const settled = settle(s, now);
  if (!reply.cards) return { state: { ...settled, pending: null }, notify: null, keep: false };
  const when = nextAt(remindAt, now);
  return { state: { ...settled, pending: { upTo: reply.upTo, at: when.getTime() } }, notify: { at: when, body: nudgeText(reply.cards, reply.bytes) }, keep: false };
}
