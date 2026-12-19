import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Card } from '../server/routes.ts';
import { createApi, ApiError } from '../mobile/src/lib/api-core.ts';
import { categoryLabel, pickLine, preloadUris, restoreItem, videoPreload, commitGrid, decideCard, mediaUri, MESSAGES, oneAtATime, queuePath, undoEntry } from '../mobile/src/lib/review-core.ts';

/** An Api over a fake server: `answer` picks each reply; every request's path and JSON body is recorded. */
function fakeApi(answer: (path: string, body: any) => [number, object]) {
  const sent: { path: string; body: any }[] = [];
  const api = createApi({ server: 'https://s', token: 't', onSignedOut: () => {},
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = url.replace('https://s', ''), body = init.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ path, body });
      const [status, reply] = answer(path, body);
      return new Response(JSON.stringify(reply), { status });
    }) as unknown as typeof fetch });
  return { api, sent };
}
const card = (c: Partial<Card> & { assetId: string }): Card => ({ reason: 'screenshot', detail: '', type: 'IMAGE', date: '', ...c });

test('decideCard keeps a photo with one /api/decide', async () => {
  const { api, sent } = fakeApi(() => [200, { ok: true }]);
  const c = card({ assetId: 'a' });
  assert.deepEqual(await decideCard(api, c, 'keep', new Set()), { kind: 'decided', as: c, note: '' });
  assert.deepEqual(sent, [{ path: '/api/decide', body: { assetId: 'a', action: 'keep' } }]);
});

test('decideCard sends every copy of a duplicate group', async () => {
  const { api, sent } = fakeApi(() => [200, {}]);
  await decideCard(api, card({ assetId: 'a', group: ['b'] }), 'later', new Set());
  assert.deepEqual(sent.map((s) => s.body.assetId), ['a', 'b']);
});

test('a burst delete sends the unticked shots in one batch and reports favourites kept', async () => {
  const { api, sent } = fakeApi(() => [200, { deleted: ['b'], kept: ['a', 'c'], gone: [] }]);
  const c = card({ reason: 'burst', assetId: 'a', group: ['b', 'c'], best: 'a' });
  const r = await decideCard(api, c, 'delete', new Set(['a']));
  assert.deepEqual(sent, [{ path: '/api/decide-batch', body: { deleteIds: ['b', 'c'], keepIds: ['a'] } }]);
  assert.equal(r.kind, 'decided');
  if (r.kind === 'decided') { assert.equal(r.note, '1 favourite kept'); assert.equal(r.as.assetId, 'a'); }
});

test('a burst Keep keeps every shot', async () => {
  const { api, sent } = fakeApi(() => [200, { deleted: [], kept: ['a', 'b'], gone: [] }]);
  await decideCard(api, card({ reason: 'burst', assetId: 'a', group: ['b'] }), 'keep', new Set(['a']));
  assert.deepEqual(sent[0].body, { deleteIds: [], keepIds: ['a', 'b'] });
});

test('a burst delete with every shot kept is refused before any request', async () => {
  const { api, sent } = fakeApi(() => [200, {}]);
  await assert.rejects(decideCard(api, card({ reason: 'burst', assetId: 'a', group: ['b'] }), 'delete', new Set(['a', 'b'])),
    { message: 'Every photo is marked to keep. Tap one to delete it, or press Keep.' });
  assert.equal(sent.length, 0);
});

test('a card decided on another device comes back as elsewhere', async () => {
  const single = fakeApi(() => [409, { error: 'Not pending', status: 'kept' }]);
  assert.deepEqual(await decideCard(single.api, card({ assetId: 'a' }), 'delete', new Set()), { kind: 'elsewhere' });
  const burst = fakeApi(() => [200, { deleted: [], kept: [], gone: [] }]);
  assert.deepEqual(await decideCard(burst.api, card({ reason: 'burst', assetId: 'a', group: ['b'] }), 'keep', new Set()), { kind: 'elsewhere' });
});

test('a 409 that already matches the action is not "elsewhere" (a retried decision)', async () => {
  const { api } = fakeApi(() => [409, { status: 'deleted' }]);
  assert.equal((await decideCard(api, card({ assetId: 'a' }), 'delete', new Set())).kind, 'decided');
});

test('a batch the server refuses throws its error text', async () => {
  const { api } = fakeApi(() => [409, { error: 'Those changed meanwhile' }]);
  await assert.rejects(decideCard(api, card({ reason: 'burst', assetId: 'a', group: ['b'] }), 'keep', new Set()), { message: 'Those changed meanwhile' });
  const bare = fakeApi(() => [409, {}]);
  await assert.rejects(commitGrid(bare.api, [card({ assetId: 'a' })], []), { message: 'Nothing was changed.' });
});

test('a failed decision throws and records nothing', async () => {
  const { api } = fakeApi(() => [502, { error: 'Immich unavailable' }]);
  await assert.rejects(decideCard(api, card({ assetId: 'a' }), 'keep', new Set()), (e: any) => e instanceof ApiError && e.status === 502 && /Immich/.test(e.message));
  const broken = fakeApi(() => [500, {}]);
  await assert.rejects(undoEntry(broken.api, card({ assetId: 'a' })), { message: 'Something went wrong (error 500).' });
});

test('undoEntry: undone, changed elsewhere, or already gone from the trash', async () => {
  const ok = fakeApi(() => [200, { ok: true }]);
  assert.equal(await undoEntry(ok.api, { batch: [card({ assetId: 'a', group: ['b'] }), card({ assetId: 'c' })] }), 'undone');
  assert.deepEqual(ok.sent[0], { path: '/api/undo', body: { assetIds: ['a', 'b', 'c'] } });
  assert.equal(await undoEntry(fakeApi(() => [409, {}]).api, card({ assetId: 'a' })), 'changed');
  assert.equal(await undoEntry(fakeApi(() => [410, { gone: ['a'] }]).api, card({ assetId: 'a' })), 'gone');
  assert.equal(await undoEntry(fakeApi(() => [410, { gone: ['a'] }]).api, card({ assetId: 'a', group: ['b'] })), 'undone'); // only part gone
});

test('commitGrid records only what the server recorded and words the toast as the web does', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => card({ assetId: id }));
  const one = fakeApi(() => [200, { deleted: ['a'], kept: ['b'], gone: ['c'] }]);
  assert.deepEqual(await commitGrid(one.api, [a, c], [b]), { done: [a, b], gone: ['c'], toast: '1 deleted' });
  assert.deepEqual(one.sent[0].body, { deleteIds: ['a', 'c'], keepIds: ['b'] });
  assert.equal((await commitGrid(fakeApi(() => [200, { deleted: [], kept: ['a'], gone: [] }]).api, [a], [])).toast, '0 deleted. 1 favourite kept.');
  assert.equal((await commitGrid(fakeApi(() => [200, { deleted: [], kept: ['a'], gone: [] }]).api, [], [a])).toast, 'All kept');
  assert.deepEqual((await commitGrid(fakeApi(() => [200, { deleted: [], kept: [], gone: [] }]).api, [a], [])).done, []);
});

test('oneAtATime runs one action at a time and drops the ones started meanwhile', async () => {
  let calls = 0, finish = () => {};
  const gate = oneAtATime();
  const slow = () => { calls++; return new Promise<number>((r) => { finish = () => r(calls); }); };
  const first = gate(slow), second = gate(slow);
  assert.equal(await second, undefined);
  finish();
  assert.equal(await first, 1);
  const third = gate(slow); finish();
  assert.equal(await third, 2);
});

test('oneAtATime frees itself after a failure', async () => {
  const gate = oneAtATime();
  await assert.rejects(gate(async () => { throw new Error('x'); }));
  assert.equal(await gate(async () => 2), 2);
});

test('the all-kept refusal text is shared with the screen', () => {
  assert.equal(MESSAGES.allKept, 'Every photo is marked to keep. Tap one to delete it, or press Keep.');
});

test('queue and media addresses', () => {
  assert.equal(queuePath(''), '/api/queue?limit=12');
  assert.equal(queuePath('old_receipt'), '/api/queue?limit=12&reason=old_receipt');
  assert.equal(queuePath('screenshot', 30), '/api/queue?limit=30&reason=screenshot');
  assert.equal(mediaUri('https://s', 'a/b', 'light'), 'https://s/media/a%2Fb/light/master.m3u8');
  assert.equal(mediaUri('https://s', 'a', 'thumb'), 'https://s/media/a/thumb');
  assert.equal(MESSAGES.later, 'Back in 3 days');
  assert.equal(categoryLabel({ reason: 'burst', cards: 12345 }), 'Burst  12,345');
});

test('the pick-card line says what Delete does, in the web app wording', () => {
  const burst = card({ reason: 'burst', assetId: 'a', group: ['b', 'c'] });
  const tail = ' Tap a photo to see it, its circle to keep or delete it.';
  assert.equal(pickLine(burst, { deleteIds: ['b', 'c'], keepIds: ['a'] }), 'Delete removes 2, keeps 1. Keep keeps all.' + tail);
  assert.equal(pickLine(burst, { deleteIds: ['a', 'b', 'c'], keepIds: [] }), 'Delete removes all 3.' + tail);
  const restored = card({ reason: 'burst', assetId: 'a', keptShots: ['x'] });
  assert.equal(pickLine(restored, { deleteIds: ['a'], keepIds: [] }), 'Delete removes 1, keeps 0. 1 shot kept earlier stays.' + tail);
  assert.equal(pickLine({ ...restored, keptShots: ['x', 'y'] }, { deleteIds: ['a'], keepIds: [] }), 'Delete removes 1, keeps 0. 2 shots kept earlier stay.' + tail);
});

test('restoreItem: restored, already purged from the trash, or changed elsewhere', async () => {
  const ok = fakeApi(() => [200, { ok: true }]);
  assert.equal(await restoreItem(ok.api, 'a'), 'restored');
  assert.deepEqual(ok.sent[0], { path: '/api/undo', body: { assetIds: ['a'] } });
  assert.equal(await restoreItem(fakeApi(() => [410, { gone: ['a'] }]).api, 'a'), 'gone');
  assert.equal(await restoreItem(fakeApi(() => [409, {}]).api, 'a'), 'changed');
  await assert.rejects(restoreItem(fakeApi(() => [502, {}]).api, 'a'), /Immich/);
});

test('preloadUris: the other shots of the card on screen, then the next 5 cards, once each', () => {
  const u = (id: string) => `https://s/media/${id}/preview`;
  const burst = card({ reason: 'burst', assetId: 'a', group: ['b', 'c'], best: 'b' });
  const next = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map((id) => card({ assetId: id }));
  assert.deepEqual(preloadUris([burst, ...next], 'https://s'), [u('a'), u('c'), u('n1'), u('n2'), u('n3'), u('n4'), u('n5')]);
  const dup = card({ reason: 'duplicate', assetId: 'x', group: ['y'], keep: ['k'] });
  assert.deepEqual(preloadUris([card({ assetId: 'p' }), dup], 'https://s'), [u('k')], 'a duplicate shows its kept copy first');
  assert.deepEqual(preloadUris([], 'https://s'), []);
});

test('videoPreload: Light when it starts Light, a small video as is, never a heavy original', () => {
  const heavy = card({ assetId: 'v', type: 'VIDEO', sizeBytes: 8e9, duration: 60_000 });
  const small = card({ assetId: 'w', type: 'VIDEO', sizeBytes: 5e6, duration: 60_000 });
  assert.equal(videoPreload(heavy, null), 'light');
  assert.equal(videoPreload(heavy, 'light'), 'light');
  assert.equal(videoPreload(heavy, 'original'), null);
  assert.equal(videoPreload(small, 'original'), 'original');
  assert.equal(videoPreload(small, null), 'original');
  assert.equal(videoPreload(card({ assetId: 'p' }), null), null, 'a photo');
});
