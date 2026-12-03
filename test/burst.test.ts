import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialKeep, toggleKeep, burstPlan, burstOutcome, missingAction, selectionFor, shotsOf, isPick, shownShot, emptyCategory } from '../shared/burst.ts';
import type { Card } from '../server/routes.ts';

const card: Card = { assetId: 'b1', group: ['b2', 'b3'], best: 'b2', reason: 'burst', detail: 'Burst', type: 'IMAGE', date: '' };

test('the sharpest shot starts as keep', () => {
  assert.deepEqual([...initialKeep(card)], ['b2']);
  assert.deepEqual([...initialKeep({ ...card, best: undefined })], ['b1']);
});

test('any shot can be toggled, including the sharpest', () => {
  let k = initialKeep(card);
  k = toggleKeep(k, 'b3');
  k = toggleKeep(k, 'b2');
  assert.deepEqual([...k].sort(), ['b3']);
});

test('plan: unkept shots are deleted; with none ticked, Delete removes them all', () => {
  assert.deepEqual(burstPlan(card, new Set(['b2'])), { deleteIds: ['b1', 'b3'], keepIds: ['b2'], canDelete: true });
  assert.deepEqual(burstPlan(card, new Set()), { deleteIds: ['b1', 'b2', 'b3'], keepIds: [], canDelete: true });
  assert.equal(burstPlan(card, new Set(['b1', 'b2', 'b3'])).canDelete, false); // nothing to delete
});

test('shots that are in an album start as keep too (I2)', () => {
  assert.deepEqual([...initialKeep({ ...card, albumShots: ['b3'] })].sort(), ['b2', 'b3']);
});

test('a burst decision undoes only what the server recorded, and counts favourites it kept (M3)', () => {
  // b1 was a favourite (kept instead of deleted); b3 was already gone from Immich
  const out = burstOutcome(card, ['b1', 'b3'], { deleted: [], kept: ['b1', 'b2'] });
  assert.deepEqual(out.decided && [out.decided.assetId, ...(out.decided.group ?? [])], ['b1', 'b2']);
  assert.equal(out.favouritesKept, 1);
  assert.equal(burstOutcome(card, ['b1'], { deleted: [], kept: [] }).decided, null); // nothing recorded: decided elsewhere
});

test('B4: a lone restored shot can be deleted, with or without a shot kept earlier', () => {
  const restored: Card = { assetId: 'b2', reason: 'burst', detail: 'Burst', type: 'IMAGE', date: '', keptShots: ['b1'] };
  assert.equal(burstPlan(restored, new Set()).canDelete, true);
  assert.equal(burstPlan({ ...restored, keptShots: [] }, new Set()).canDelete, true);
});

test('B4: when a shot was kept earlier, a lone restored shot starts unmarked; with more, the sharpest still starts kept', () => {
  const restored: Card = { assetId: 'b2', reason: 'burst', detail: 'Burst', type: 'IMAGE', date: '', keptShots: ['b1'] };
  assert.deepEqual([...initialKeep(restored)], []);
  assert.deepEqual([...initialKeep({ ...restored, albumShots: ['b2'] })], ['b2']);
  assert.deepEqual([...initialKeep({ ...restored, group: ['b3'], best: 'b3' })], ['b3']); // two restored: one still starts kept
});

test('B5: a new card never shows the previous card\'s selection', () => {
  const prev = { id: 'other', keep: new Set(['x']) };
  assert.deepEqual([...selectionFor(card, prev)], ['b2']);                       // fresh card: its own default
  assert.deepEqual([...selectionFor(card, { id: 'b1', keep: new Set(['b3']) })], ['b3']); // same card: what was picked
});

test('B6: a missing preview of another shot falls back to the main one instead of dropping the card', () => {
  assert.equal(missingAction(card, 'b3'), 'show-main');
  assert.equal(missingAction(card, 'b1'), 'drop');
  assert.equal(missingAction(card, 'zzz'), 'drop');
});

// Duplicates pick like bursts: every copy is a photo to tick, the one Immich keeps starts ticked, and all may go.
const dup: Card = { assetId: 'd1', group: ['d2'], keep: ['k'], reason: 'duplicate', detail: 'Duplicate', type: 'IMAGE', date: '' };

test('duplicates: the kept copy comes first and starts ticked; with none ticked, Delete removes every copy', () => {
  assert.equal(isPick(dup), true);
  assert.equal(isPick({ assetId: 'x', reason: 'blurry', detail: '', type: 'IMAGE', date: '' }), false);
  assert.deepEqual(shotsOf(dup), ['k', 'd1', 'd2']);
  assert.deepEqual(shotsOf({ ...dup, group: ['d2', 'k'] }), ['k', 'd1', 'd2'], 'a kept copy restored by undo is listed once');
  assert.deepEqual([...initialKeep(dup)], ['k']);
  assert.deepEqual(burstPlan(dup, new Set(['k'])), { deleteIds: ['d1', 'd2'], keepIds: ['k'], canDelete: true });
  assert.deepEqual(burstPlan(dup, new Set()), { deleteIds: ['k', 'd1', 'd2'], keepIds: [], canDelete: true });
});

test('duplicates: undo covers the kept copy when it was deleted too; a missing kept-copy preview never drops the card', () => {
  const out = burstOutcome(dup, ['k', 'd1', 'd2'], { deleted: ['k', 'd1', 'd2'], kept: [] });
  assert.deepEqual(out.decided && [out.decided.assetId, ...(out.decided.group ?? [])], ['k', 'd1', 'd2']);
  assert.equal(missingAction(dup, 'k'), 'show-main');
});

test('the photo on screen: what was tapped on this card, else the sharpest or the kept copy; a video shows its own', () => {
  assert.equal(shownShot(card, null), 'b2');
  assert.equal(shownShot(dup, null), 'k');
  assert.equal(shownShot(dup, { id: 'd1', shot: 'd2' }), 'd2');
  assert.equal(shownShot(dup, { id: 'other', shot: 'd2' }), 'k', 'another card\'s pick is ignored');
  assert.equal(shownShot({ ...dup, type: 'VIDEO' }, null), 'd1', 'a video card always plays its own file');
});

test('an emptied category shows "All caught up" only when nothing else is waiting', () => {
  assert.equal(emptyCategory('short_video', [{ reason: 'short_video', cards: 1 }, { reason: 'burst', cards: 9 }]), 'switching');
  assert.equal(emptyCategory('short_video', [{ reason: 'short_video', cards: 1 }]), 'done');
  assert.equal(emptyCategory('', [{ reason: 'burst', cards: 9 }]), 'switching', 'All empty but counts say more: reloading');
  assert.equal(emptyCategory('', []), 'done');
});
