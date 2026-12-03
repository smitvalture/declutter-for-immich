import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce, initial, idsOf, idsOfEntry, fmtFreed, fmtBytes, fmtClock } from '../shared/queue.ts';
import type { Card } from '../server/routes.ts';

const c = (assetId: string): Card => ({ assetId, reason: 'blurry', detail: 'Looks blurry', type: 'IMAGE', date: '' });

test('load appends only cards not already present', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'load', cards: [c('b'), c('c')] });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['a', 'b', 'c']);
});

test('decided removes the card and remembers it for undo', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'decided', assetId: 'a' });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['b']);
  assert.deepEqual(st.history.map((x) => idsOfEntry(x)[0]), ['a']);
});

test('undone puts the card back in front', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'decided', assetId: 'a' });
  st = reduce(st, { type: 'undone', entry: c('a') });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['a', 'b']);
  assert.deepEqual(st.history, []);
});

test('a duplicate card stands for its whole group', () => {
  const dup = { ...c('k'), group: ['x'] };
  let st = reduce(initial, { type: 'load', cards: [dup, c('x'), c('z')] });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['k', 'z']); // x is covered by k's card
  st = reduce(st, { type: 'decided', assetId: 'k' });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['z']);
  assert.deepEqual(idsOfEntry(st.history[0]), ['k', 'x']);
});

test('freed space reads in MB below 1 GB', () => {
  assert.equal(fmtFreed(0), '0 MB');
  assert.equal(fmtFreed(7_000_000), '7 MB');
  assert.equal(fmtFreed(4_100_000_000), '4.1 GB');
});

test('dropped removes a card without adding it to undo history (I2)', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'dropped', assetId: 'a' });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['b']);
  assert.deepEqual(st.history, []);
});

test('restoreHistory seeds undo after a reload, but never overrides this session (minor 6)', () => {
  let st = reduce(initial, { type: 'restoreHistory', card: c('old') });
  assert.deepEqual(st.history.map((x) => idsOfEntry(x)[0]), ['old']);
  st = reduce({ cards: [], history: [c('new')] }, { type: 'restoreHistory', card: c('old') });
  assert.deepEqual(st.history.map((x) => idsOfEntry(x)[0]), ['new']);
});

// ---- v2 project A ----
test('a grid batch leaves as one undo step covering every id', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b'), c('z')] });
  st = reduce(st, { type: 'batchDecided', cards: [c('a'), c('b')] });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['z']);
  assert.equal(st.history.length, 1);
  assert.deepEqual(idsOfEntry(st.history[0]), ['a', 'b']);
});

test('undoing a batch puts all its cards back in order', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b'), c('z')] });
  st = reduce(st, { type: 'batchDecided', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'undone', entry: st.history[0] });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['a', 'b', 'z']);
  assert.deepEqual(st.history, []);
});

test('reset swaps the cards (category change) but keeps undo history', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'decided', assetId: 'a' });
  st = reduce(st, { type: 'reset', cards: [c('w')] });
  assert.deepEqual(st.cards.map((x) => x.assetId), ['w']);
  assert.deepEqual(st.history.map(idsOfEntry), [['a']]);
});

test('fmtBytes formats sizes', () => {
  assert.equal(fmtBytes(950_000), '1 MB');
  assert.equal(fmtBytes(2_500_000_000), '2.5 GB');
});

test('forget drops a stuck undo step so earlier ones work again (I2)', () => {
  let st = reduce(initial, { type: 'load', cards: [c('a'), c('b')] });
  st = reduce(st, { type: 'decided', assetId: 'a' });
  st = reduce(st, { type: 'decided', assetId: 'b' });
  st = reduce(st, { type: 'forget', entry: st.history[1] });
  assert.deepEqual(st.history.map((x) => idsOfEntry(x)[0]), ['a']);
});

test('video clock: m:ss, h:mm:ss past an hour, 0:00 before metadata loads', () => {
  assert.equal(fmtClock(0), '0:00');
  assert.equal(fmtClock(7.6), '0:07');
  assert.equal(fmtClock(83), '1:23');
  assert.equal(fmtClock(3723), '1:02:03');
  assert.equal(fmtClock(NaN), '0:00');
  assert.equal(fmtClock(Infinity), '0:00');
});
