import { test } from 'node:test';
import assert from 'node:assert/strict';
import { learnedThreshold } from '../server/learn.ts';

const d = (score: number, action: 'delete' | 'keep') => ({ score, action });

test('fewer than 20 decisions: nothing learned', () => {
  assert.equal(learnedThreshold(Array.from({ length: 19 }, () => d(1, 'keep')), 'below', 2, 2), null);
});

test('mostly deleting: the threshold stays', () => {
  const ds = Array.from({ length: 30 }, (_, i) => d(i / 20, i < 25 ? 'delete' : 'keep'));
  assert.equal(learnedThreshold(ds, 'below', 2, 2), null);
});

test('keeping most blurry suggestions tightens the bar to where deletes dominate', () => {
  // Deleted ones are very blurry (score < 0.5); kept ones are 1.0–2.0.
  const ds = [...Array.from({ length: 6 }, (_, i) => d(0.1 + i * 0.05, 'delete')), ...Array.from({ length: 24 }, (_, i) => d(1 + i / 24, 'keep'))];
  const t = learnedThreshold(ds, 'below', 2, 2)!;
  assert.ok(t > 0.35 && t < 1.2, `learned ${t}`); // ≥70% deletes below the cut (a few keeps allowed)
  assert.ok(t < 2);
});

test('never looser than the default', () => {
  const ds = [...Array.from({ length: 7 }, () => d(3, 'delete')), ...Array.from({ length: 23 }, () => d(0.5, 'keep'))];
  const t = learnedThreshold(ds, 'below', 2, 2);
  assert.ok(t === null || t <= 2);
});

test("'above' direction (big videos): raises the size bar", () => {
  const MB = 1024 * 1024;
  const ds = [...Array.from({ length: 6 }, (_, i) => d((900 + i * 50) * MB, 'delete')), ...Array.from({ length: 24 }, (_, i) => d((160 + i * 10) * MB, 'keep'))];
  const t = learnedThreshold(ds, 'above', 150 * MB, 150 * MB)!;
  assert.ok(t > 300 * MB && t <= 900 * MB, `learned ${t / MB} MB`); // ≥70% deletes above the cut
  assert.ok(t > 150 * MB);
});
