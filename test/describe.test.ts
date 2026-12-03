import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gridLabel, summary, titleOf } from '../shared/describe.ts';
import type { Card } from '../server/routes.ts';

const card = (o: Partial<Card>): Card => ({ assetId: 'a', reason: 'blurry', detail: '', type: 'IMAGE', date: '', ...o });

test('summary: reason plus the one most useful fact', () => {
  assert.equal(summary(card({ reason: 'duplicate', freesBytes: 1_000_000 })), 'Duplicate · frees 1 MB');
  assert.equal(summary(card({ reason: 'big_video', type: 'VIDEO', sizeBytes: 8.5e9, duration: 2_244_000 })), 'Big video · 8.5 GB, 37 min');
  assert.equal(summary(card({ reason: 'burst', group: ['b', 'c'] })), 'Burst · 3 shots');
  assert.equal(summary(card({ reason: 'blurry', freesBytes: 0, sizeBytes: 0 })), 'Blurry');
});

test('grid button label', () => {
  assert.equal(gridLabel(12, 40_000_000), 'Delete 12 · frees 40 MB');
  assert.equal(gridLabel(0, 0), 'Keep all');
});

test('titleOf shows the kind for receipts and screenshots, the category otherwise', () => {
  assert.equal(titleOf({ reason: 'old_receipt', detail: 'OTP' }), 'OTP');
  assert.equal(titleOf({ reason: 'screenshot', detail: 'Screen recording' }), 'Screen recording');
  assert.equal(titleOf({ reason: 'social', detail: 'Saved from Snapchat' }), 'App saves');
  assert.equal(titleOf({ reason: 'screenshot', detail: '' }), 'Screenshot', 'no detail: the category');
});
