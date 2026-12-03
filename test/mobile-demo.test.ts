import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../mobile/src/lib/api-core.ts';
import { DEMO_SERVER } from '../mobile/src/lib/demo-core.ts';
import { decideCard, mediaUri, queuePath, restoreItem } from '../mobile/src/lib/review-core.ts';
import { initialKeep } from '../shared/burst.ts';
import type { Card } from '../server/routes.ts';

// Each test gets its own sample library: the demo server keeps state per createApi.
const demo = () => createApi({ server: DEMO_SERVER, token: 'demo', onSignedOut: () => {} });
const cards = (api: ReturnType<typeof demo>, reason = '') => api.get<{ items: Card[] }>(queuePath(reason, 50)).then((r) => r.items);

test('demo: signed in as the admin, with every category waiting', async () => {
  const api = demo();
  assert.deepEqual(await api.get('/api/me'), { name: 'Sample photos', isAdmin: true, enabled: true });
  const cats = (await api.get<{ items: { reason: string; cards: number }[] }>('/api/categories')).items;
  assert.deepEqual(cats.map((c) => c.reason).sort(), ['blurry', 'burst', 'duplicate', 'new', 'whatsapp']);
  const all = await cards(api);
  assert.equal(all.length, cats.reduce((n, c) => n + c.cards, 0));
  const stats = await api.get<{ cards: number; pending: number }>('/api/stats');
  assert.equal(stats.cards, all.length);
});

test('demo: a burst is one card with its sharpest shot pre-marked; Delete removes the rest', async () => {
  const api = demo();
  const [burst] = await cards(api, 'burst');
  assert.equal(burst.group?.length, 3);
  assert.ok(burst.best);
  const r = await decideCard(api, burst, 'delete', initialKeep(burst));
  assert.equal(r.kind, 'decided');
  assert.deepEqual(await cards(api, 'burst'), []);
  const recent = (await api.get<{ items: { assetId: string; inTrash: boolean }[] }>('/api/recent')).items;
  assert.equal(recent.length, 3);
  assert.ok(recent.every((x) => x.inTrash && x.assetId !== burst.best));
  const s = await api.get<{ deleted: number; kept: number; freedBytes: number }>('/api/stats');
  assert.equal(s.deleted, 3); assert.equal(s.kept, 1); assert.ok(s.freedBytes > 0);
});

test('demo: a duplicate shows the copy Immich keeps; Delete all can take it too', async () => {
  const api = demo();
  const [dup] = await cards(api, 'duplicate');
  assert.equal(dup.keep?.length, 1);
  await decideCard(api, dup, 'delete', new Set()); // nothing ticked: all go
  const recent = (await api.get<{ items: { assetId: string }[] }>('/api/recent')).items;
  assert.deepEqual(recent.map((x) => x.assetId).sort(), [dup.assetId, dup.keep![0]].sort());
});

test('demo: Restore brings a deleted photo back to review; Empty bin makes it permanent', async () => {
  const api = demo();
  const [one] = await cards(api, 'blurry');
  await decideCard(api, one, 'delete', new Set());
  assert.equal(await restoreItem(api, one.assetId), 'restored');
  assert.ok((await cards(api, 'blurry')).some((c) => c.assetId === one.assetId));

  await decideCard(api, one, 'delete', new Set());
  const r = await api.post<{ purged: string[] }>('/api/deleted/purge', { assetIds: [one.assetId] });
  assert.deepEqual(r.purged, [one.assetId]);
  assert.equal(await restoreItem(api, one.assetId), 'changed'); // gone for good
  const recent = (await api.get<{ items: { assetId: string; inTrash: boolean }[] }>('/api/recent')).items;
  assert.equal(recent.find((x) => x.assetId === one.assetId)?.inTrash, false);
});

test('demo: deciding twice answers like the server (409), progress counts the week', async () => {
  const api = demo();
  const [c] = await cards(api, 'whatsapp');
  assert.equal((await api.raw('/api/decide', { method: 'POST', body: JSON.stringify({ assetId: c.assetId, action: 'keep' }) })).status, 200);
  assert.equal((await api.raw('/api/decide', { method: 'POST', body: JSON.stringify({ assetId: c.assetId, action: 'keep' }) })).status, 409);
  const [b] = await cards(api, 'blurry');
  await decideCard(api, b, 'delete', new Set());
  const p = await api.get<{ weeks: { bytes: number }[]; totals: { deleted: number; kept: number } }>('/api/progress');
  assert.equal(p.weeks.length, 12);
  assert.ok(p.weeks.at(-1)!.bytes > 0);
  assert.deepEqual([p.totals.deleted, p.totals.kept], [1, 1]);
});

test('demo: photos come from public sample images, never from a server', () => {
  assert.match(mediaUri(DEMO_SERVER, 'burst-1', 'preview'), /^https:\/\/picsum\.photos\/id\/\d+\/\d+\/\d+/);
  assert.match(mediaUri(DEMO_SERVER, 'blurry-1', 'thumb'), /blur=\d/);
  assert.equal(mediaUri('https://s', 'x', 'thumb'), 'https://s/media/x/thumb');
});

test('demo: the admin sees sample people and can turn them off and on', async () => {
  const api = demo();
  const people = (await api.get<{ items: { id: string; enabled: boolean; isAdmin: boolean }[] }>('/api/admin/people')).items;
  assert.ok(people.length > 1);
  const other = people.find((p) => !p.isAdmin)!;
  const off = await api.post<{ items: { id: string; enabled: boolean }[] }>(`/api/admin/people/${other.id}`, { enabled: !other.enabled });
  assert.equal(off.items.find((p) => p.id === other.id)!.enabled, !other.enabled);
  assert.equal((await api.get<{ items: { id: string; enabled: boolean }[] }>('/api/admin/people')).items.find((p) => p.id === other.id)!.enabled, !other.enabled);
});
