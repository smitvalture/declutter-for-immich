import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtTime, localClock, scheduleTimes, setScheduleTimes, shouldRunAt } from '../server/schedule.ts';
import { openStore } from '../server/db.ts';

test('localClock converts to the configured time zone', () => {
  // 22:30 UTC = 04:00 next day in Asia/Kolkata (UTC+5:30)
  assert.deepEqual(localClock(new Date('2026-11-24T22:30:00Z'), 'Asia/Kolkata'), { date: '2026-11-25', hhmm: '04:00' });
});

test('the daily scan runs once in the hour of its time, catching up after a restart', () => {
  const at = (iso: string) => localClock(new Date(iso), 'Asia/Kolkata');
  assert.equal(shouldRunAt(at('2026-11-24T22:30:00Z'), '04:00', null), true);         // 04:00 local
  assert.equal(shouldRunAt(at('2026-11-24T22:30:30Z'), '04:00', '2026-11-25'), false); // already ran today
  assert.equal(shouldRunAt(at('2026-11-24T22:45:00Z'), '04:00', '2026-11-24'), true);  // restarted at 04:15
});

test('F3: scan and reminder times — defaults, saved values, validation, and how they read', () => {
  const st = openStore(':memory:');
  assert.deepEqual(scheduleTimes(st), { scanAt: '04:00', remindAt: '09:00' });
  assert.deepEqual(setScheduleTimes(st, { remindAt: '20:30' }), { scanAt: '04:00', remindAt: '20:30' });
  assert.deepEqual(scheduleTimes(st), { scanAt: '04:00', remindAt: '20:30' });
  assert.throws(() => setScheduleTimes(st, { scanAt: '25:00' }));
  assert.throws(() => setScheduleTimes(st, { scanAt: '4:00' }));
  assert.throws(() => setScheduleTimes(st, { remindAt: 7 as any }));
  assert.deepEqual(scheduleTimes(st), { scanAt: '04:00', remindAt: '20:30' }); // a bad value changes nothing
  assert.deepEqual(['09:00', '20:30', '00:00', '12:15', '04:00'].map(fmtTime), ['9 AM', '8:30 PM', '12 AM', '12:15 PM', '4 AM']);
});

test('the 9 AM nudge runs once in its hour, catching up after a restart', () => {
  const NUDGE_AT = '09:00';
  const c = (date: string, hhmm: string) => ({ date, hhmm });
  assert.equal(shouldRunAt(c('2026-11-24', '08:59'), NUDGE_AT, null), false);
  assert.equal(shouldRunAt(c('2026-11-24', '09:00'), NUDGE_AT, null), true);
  assert.equal(shouldRunAt(c('2026-11-24', '09:37'), NUDGE_AT, '2026-11-23'), true); // restarted mid-hour
  assert.equal(shouldRunAt(c('2026-11-24', '09:37'), NUDGE_AT, '2026-11-24'), false);
  assert.equal(shouldRunAt(c('2026-11-24', '10:00'), NUDGE_AT, '2026-11-23'), false); // never an afternoon nudge
});
