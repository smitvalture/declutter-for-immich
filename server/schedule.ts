import type { Store } from './db.ts';

/** Where settings are kept: a person's store, or the server-wide accounts db. */
export type Meta = Pick<Store, 'getMeta' | 'setMeta'>;

export type Clock = { date: string; hhmm: string };

export function localClock(now: Date, tz: string): Clock {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}

/** Once per day, any time within the hour of `at` (so a restart at 09:20 still runs), never later. */
export function shouldRunAt(clock: Clock, at: string, lastRunDate: string | null): boolean {
  return clock.date !== lastRunDate && clock.hhmm >= at && clock.hhmm.slice(0, 2) === at.slice(0, 2);
}

// When the daily scan and the reminder run — changeable on the Progress page, kept in the store.
export type Times = { scanAt: string; remindAt: string };
/** What GET /api/settings answers: the times, and what this server has set up (absent from older servers). */
export type Settings = Times & { features?: { backup: boolean; lightVideo: boolean } };
const DEFAULTS: Times = { scanAt: '04:00', remindAt: '09:00' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function scheduleTimes(store: Meta): Times {
  return { scanAt: store.getMeta('scan_at') ?? DEFAULTS.scanAt, remindAt: store.getMeta('remind_at') ?? DEFAULTS.remindAt };
}

/** Saves the given times (24-hour "HH:MM"); throws on anything else, changing nothing. */
export function setScheduleTimes(store: Meta, t: Partial<Record<keyof Times, unknown>>): Times {
  for (const k of ['scanAt', 'remindAt'] as const) if (t[k] !== undefined && !(typeof t[k] === 'string' && HHMM.test(t[k]))) throw new Error(`${k} must be HH:MM`);
  if (t.scanAt !== undefined) store.setMeta('scan_at', t.scanAt as string);
  if (t.remindAt !== undefined) store.setMeta('remind_at', t.remindAt as string);
  return scheduleTimes(store);
}

/** "09:00" → "9 AM", "20:30" → "8:30 PM". */
export { fmtTime } from '../shared/reminder.ts';
