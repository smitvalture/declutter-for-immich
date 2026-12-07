import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrappedNoticeAt } from '../mobile/src/lib/wrapped-notice-core.ts';

const d = (m: number, day: number, h = 0) => new Date(2026, m - 1, day, h); // phone's local time

test('wrappedNoticeAt: from 1 to 25 December, the notice is for 26 December at 9 AM', () => {
  assert.equal(wrappedNoticeAt(d(12, 1, 8))?.getTime(), d(12, 26, 9).getTime());
  assert.equal(wrappedNoticeAt(d(12, 25, 23))?.getTime(), d(12, 26, 9).getTime());
});

test('wrappedNoticeAt: any other day plans nothing', () => {
  assert.equal(wrappedNoticeAt(d(12, 26, 8)), null);
  assert.equal(wrappedNoticeAt(d(11, 30, 12)), null);
  assert.equal(wrappedNoticeAt(d(1, 5, 12)), null);
});
