import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spread } from '../scripts/tuning-sheets.ts';

test('samples spread evenly across the score range, ends included', () => {
  const xs = Array.from({ length: 100 }, (_, i) => i);
  assert.deepEqual(spread(xs, 5), [0, 25, 50, 74, 99]);
  assert.deepEqual(spread([1, 2], 5), [1, 2]); // fewer than asked: all of them
});
