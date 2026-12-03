import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Card } from '../server/routes.ts';
import { batchBody, itemFor, pickBatch } from '../mobile/src/lib/quick-core.ts';

const card = (c: Partial<Card> & { assetId: string }): Card => ({ reason: 'screenshot', detail: '', type: 'IMAGE', date: '', ...c });

test('pickBatch skips pick cards and videos, keeps order, caps at 10', () => {
  const cards = [
    card({ assetId: 'a' }),
    card({ assetId: 'burst', reason: 'burst' }),
    card({ assetId: 'dup', reason: 'duplicate', group: ['x'] }),
    card({ assetId: 'kept', reason: 'duplicate', keep: ['y'] }),
    card({ assetId: 'vid', reason: 'short_video', type: 'VIDEO' }),
    card({ assetId: 'b', reason: 'blurry' }),
  ];
  assert.deepEqual(pickBatch(cards).map((c) => c.assetId), ['a', 'b']);
  const many = Array.from({ length: 14 }, (_, i) => card({ assetId: `p${i}` }));
  assert.deepEqual(pickBatch(many).map((c) => c.assetId), many.slice(0, 10).map((c) => c.assetId));
  assert.deepEqual(pickBatch([]), []);
  assert.deepEqual(pickBatch([card({ assetId: 'v', type: 'VIDEO' })]), []);
});

test('batchBody keeps the last decision per photo', () => {
  assert.deepEqual(
    batchBody([{ id: 'a', action: 'delete' }, { id: 'b', action: 'keep' }, { id: 'a', action: 'keep' }]),
    { deleteIds: [], keepIds: ['a', 'b'] }, // first-seen order
  );
  assert.deepEqual(batchBody([{ id: 'a', action: 'delete' }]), { deleteIds: ['a'], keepIds: [] });
  assert.deepEqual(batchBody([]), { deleteIds: [], keepIds: [] });
});

test('itemFor labels the photo and formats its date', () => {
  assert.deepEqual(itemFor(card({ assetId: 'a', date: '2019-03-12T10:00:00.000Z' }), 'file:///w/quick-a.jpg'),
    { id: 'a', label: 'Screenshot', date: '12 Mar 2019', image: 'file:///w/quick-a.jpg' });
  assert.equal(itemFor(card({ assetId: 'b', date: '' }), 'x').date, '');
  assert.equal(itemFor(card({ assetId: 'c', reason: 'odd', detail: 'Something' }), 'x').label, 'Something');
});
