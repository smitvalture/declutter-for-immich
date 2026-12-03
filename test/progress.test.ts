import { test } from 'node:test';
import { BLUR_MAX } from '../server/detect.ts';
import assert from 'node:assert/strict';
import { openStore } from '../server/db.ts';
import { progress, weeklyFreed } from '../server/progress.ts';

const NOW = new Date('2026-11-24T06:00:00Z'); // Tuesday in Kolkata
const TZ = 'Asia/Kolkata';

test('12 weeks, Monday-start in Kolkata, oldest first, empty weeks are 0', () => {
  const w = weeklyFreed([
    { at: '2026-11-22T20:00:00.000Z', sizeBytes: 5 }, // Monday 01:30 in Kolkata: this week
    { at: '2026-11-22T18:00:00.000Z', sizeBytes: 7 }, // Sunday 23:30 in Kolkata: last week
    { at: '2026-11-16T05:00:00.000Z', sizeBytes: 1 },
    { at: '2026-01-01T00:00:00.000Z', sizeBytes: 99 }, // too old for the chart
  ], NOW, TZ);
  assert.equal(w.length, 12);
  assert.deepEqual(w[0], { week: '2026-09-07', bytes: 0 });
  assert.deepEqual(w.slice(-2), [{ week: '2026-11-16', bytes: 8 }, { week: '2026-11-23', bytes: 5 }]);
});

test('per reason: keep rate per card and the current cut-off', () => {
  const st = openStore(':memory:');
  st.addSuggestions([
    { assetId: 'a', reason: 'blurry', detail: 'x', score: 1, groupId: null, sizeBytes: 1, batchDate: 'd' },
    { assetId: 'b', reason: 'blurry', detail: 'x', score: 1, groupId: null, sizeBytes: 1, batchDate: 'd' },
    { assetId: 'b1', reason: 'burst', detail: 'x', score: 3, groupId: 'g', sizeBytes: 1, batchDate: 'd' },
    { assetId: 'b2', reason: 'burst', detail: 'x', score: 3, groupId: 'g', sizeBytes: 1, batchDate: 'd' },
    { assetId: 's', reason: 'screenshot', detail: 'x', score: 1, groupId: null, sizeBytes: 1, batchDate: 'd' },
  ]);
  st.record('a', 'keep'); st.record('b', 'delete');
  st.recordBatch(['b1'], ['b2']);
  st.setThreshold('blurry', 1.5);
  const p = progress(st, NOW, TZ);
  const by = Object.fromEntries(p.reasons.map((r) => [r.reason, r]));
  assert.deepEqual(by.blurry, { reason: 'blurry', suggestions: 2, decisions: 2, keepRate: 0.5, threshold: 1.5, defaultThreshold: BLUR_MAX, learned: true });
  assert.deepEqual(by.burst, { reason: 'burst', suggestions: 2, decisions: 1, keepRate: 0, threshold: 11, defaultThreshold: 11, learned: false });
  assert.deepEqual(by.screenshot, { reason: 'screenshot', suggestions: 1, decisions: 0, keepRate: null });
  assert.deepEqual(p.totals, { deleted: 2, kept: 2, later: 0, freedBytes: 2 });
});

test('a reset restarts the learning, not the keep-rate history', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ assetId: 'a', reason: 'blurry', detail: 'x', score: 1, groupId: null, sizeBytes: 1, batchDate: 'd' }]);
  st.record('a', 'keep', new Date('2026-11-20T10:00:00Z'));
  st.resetThreshold('blurry', new Date('2026-11-21T10:00:00Z'));
  const blurry = progress(st, NOW, TZ).reasons.find((r) => r.reason === 'blurry')!;
  assert.deepEqual([blurry.decisions, blurry.keepRate], [1, 1]);
});
