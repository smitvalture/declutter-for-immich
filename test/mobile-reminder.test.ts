import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextAt, plan, seqFor, turnedOn } from '../mobile/src/lib/reminder-core.ts';

const at = (h: number, m = 0, day = 28) => new Date(2026, 10, day, h, m); // local time

test('nextAt: today if the reminder time is still ahead, else tomorrow (also exactly now)', () => {
  assert.equal(nextAt('09:00', at(8)).getTime(), at(9).getTime());
  assert.equal(nextAt('08:00', at(8)).getTime(), at(8, 0, 29).getTime());
  assert.equal(nextAt('07:59', at(8)).getTime(), at(7, 59, 29).getTime());
});

test('turning reminders on starts from what is already waiting', () => {
  assert.deepEqual(turnedOn(670), { announced: 670, pending: null });
});

test('something new schedules the next reminder with its text', () => {
  const r = plan({ announced: 10, pending: null }, { cards: 2, bytes: 5e6, upTo: 12 }, '09:00', at(8));
  assert.deepEqual(r.notify, { at: at(9), body: '2 new suggestions, about 5 MB' });
  assert.deepEqual(r.state, { announced: 10, pending: { upTo: 12, at: at(9).getTime() } });
});

test('a check before the scheduled reminder fires keeps it (updated), instead of cancelling it', () => {
  const s = { announced: 10, pending: { upTo: 12, at: at(9).getTime() } };
  assert.equal(seqFor(s, at(8, 30)), 10, 'still asks from what was really announced');
  const r = plan(s, { cards: 3, bytes: 6e6, upTo: 13 }, '09:00', at(8, 30));
  assert.deepEqual(r.notify, { at: at(9), body: '3 new suggestions, about 6 MB' });
  assert.deepEqual(r.state, { announced: 10, pending: { upTo: 13, at: at(9).getTime() } });
});

test('after a reminder fired, it counts as announced: nothing newer means no reminder', () => {
  const s = { announced: 10, pending: { upTo: 12, at: at(9).getTime() } };
  assert.equal(seqFor(s, at(9, 5)), 12);
  const r = plan(s, { cards: 0, bytes: 0, upTo: 12 }, '09:00', at(9, 5));
  assert.equal(r.notify, null);
  assert.deepEqual(r.state, { announced: 12, pending: null });
});

test('nothing new and nothing pending: no reminder', () => {
  const r = plan({ announced: 12, pending: null }, { cards: 0, bytes: 0, upTo: 12 }, '09:00', at(8));
  assert.equal(r.notify, null);
  assert.deepEqual(r.state, { announced: 12, pending: null });
});

test('a late reminder still waiting to be shown is left alone (Android may deliver it late)', () => {
  const s = { announced: 10, pending: { upTo: 12, at: at(9).getTime() } };
  const r = plan(s, { cards: 0, bytes: 0, upTo: 12 }, '09:00', at(9, 5), true);
  assert.equal(r.keep, true);
  assert.equal(r.notify, null);
  assert.deepEqual(r.state, s);
  assert.equal(plan(s, { cards: 0, bytes: 0, upTo: 12 }, '09:00', at(9, 5), false).keep, false, 'shown already: settles as before');
});
