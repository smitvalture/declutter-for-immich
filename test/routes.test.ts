import { test } from 'node:test';
import { BLUR_MAX } from '../server/detect.ts';
import assert from 'node:assert/strict';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, type NewSuggestion, type Store } from '../server/db.ts';
import { createHandler } from '../server/routes.ts';
import { ImmichError, type Immich } from '../server/immich.ts';

const SECRET = 'super-secret-key';
const s = (assetId: string, o: Partial<NewSuggestion> = {}): NewSuggestion => ({
  assetId, reason: 'blurry', detail: 'Looks blurry', score: 1, groupId: null, sizeBytes: 10, batchDate: '2026-11-24', ...o,
});

function fakeImmich(o: { failStatus?: number; trashDelay?: Promise<void> } = {}) {
  const calls: string[] = [];
  const maybeFail = () => { if (o.failStatus) throw new ImmichError(o.failStatus, '/x'); };
  const im = {
    asset: async (id: string) => {
      maybeFail();
      if (id.startsWith('purged')) throw new ImmichError(400, '/assets');
      calls.push(`asset:${id}`);
      return { id, isFavorite: id.startsWith('fav'), isTrashed: id.startsWith('trashed'), originalPath: `/data/library/admin/2025/${id}.mp4`,
        exifInfo: id.startsWith('cam') ? { make: 'samsung', model: 'SM-S938B', city: 'Pune', country: 'India' } : {} };
    },
    trash: async (ids: string[]) => {
      maybeFail();
      if (ids.includes('gone')) throw new ImmichError(400, '/assets');
      if (ids.includes('boom')) throw new ImmichError(503, '/assets');
      calls.push(`trash:${ids}`); await o.trashDelay;
    },
    purge: async (ids: string[]) => { maybeFail(); if (ids.includes('trashed-boom')) throw new ImmichError(503, '/assets'); calls.push(`purge:${ids}`); },
    restore: async (ids: string[]) => { maybeFail(); if (ids.includes('purged')) throw new ImmichError(400, '/trash'); calls.push(`restore:${ids}`); },
    async media(id: string, kind: string, range?: string) {
      if (id === 'gone') throw new ImmichError(kind === 'video' ? 404 : 400, '/assets');
      if (id === 'broken') {
        const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('part')); setTimeout(() => c.error(new TypeError('terminated')), 10); } });
        return new Response(body, { headers: { 'content-type': 'video/mp4' } });
      }
      if (kind === 'video' && range === 'bytes=999999-') {
        return new Response(null, { status: 416, headers: { 'content-range': 'bytes */100' } });
      }
      if (kind === 'video' && range) {
        return new Response('0123456789', { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-9/100', 'accept-ranges': 'bytes' } });
      }
      return new Response(kind === 'full' ? 'fullbytes' : 'jpegbytes', { headers: { 'content-type': 'image/jpeg' } });
    },
  };
  return { calls, immich: im as unknown as Immich };
}

async function serve(store: Store, immich: Immich, staticDir = mkdtempSync(join(tmpdir(), 'ui-')),
  flag = async (opts: object): Promise<unknown> => ({ skippedBusy: false, candidates: [], added: 0, opts }),
  push?: { publicKey: string; send: (sub: any, payload: string) => Promise<unknown> },
  extra: Partial<Parameters<typeof createHandler>[0]> = {}) {
  const server: Server = createServer(createHandler({ store, immich, flag, staticDir, push, ...extra }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  server.unref(); // a failed assertion must not keep the test process alive
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = (path: string, body: object = {}, headers: Record<string, string> = {}) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { base, post, close: () => { server.closeAllConnections(); server.close(); } };
}

test('queue returns cards with type, date and duplicate group', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([
    s('a', { reason: 'duplicate', groupId: 'g', detail: 'Duplicate — keeping the best of 3' }),
    s('b', { reason: 'duplicate', groupId: 'g' }),
    s('v', { assetType: 'VIDEO', takenAt: '2019-03-12T10:00:00' }),
  ]);
  const app = await serve(store, fakeImmich().immich);
  const { items } = await (await fetch(`${app.base}/api/queue?limit=10`)).json();
  const { assetId, reason, detail, type, date, group } = items[0];
  assert.deepEqual({ assetId, reason, detail, type, date, group }, { assetId: 'a', reason: 'duplicate', detail: 'Duplicate — keeping the best of 3', type: 'IMAGE', date: '', group: ['b'] });
  assert.equal(items.length, 2); // b is folded into a's card
  assert.equal(items[1].type, 'VIDEO');
  assert.equal(items[1].date, '2019-03-12T10:00:00');
  app.close();
});

test('delete trashes in Immich; undo restores it, even after restart', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'dc-')), 'd.db');
  const f = fakeImmich();
  let app = await serve(openStore(file), f.immich);
  openStore(file).addSuggestions([s('a')]);
  assert.equal((await app.post('/api/decide', { assetId: 'a', action: 'delete' })).status, 200);
  app.close();
  app = await serve(openStore(file), f.immich); // restart
  const r = await (await app.post('/api/undo', { assetIds: ['a'] })).json();
  assert.deepEqual(r, { undone: [{ assetId: 'a', action: 'delete' }] });
  assert.deepEqual(trashes(f.calls), ['trash:a', 'restore:a']);
  const { items } = await (await fetch(`${app.base}/api/queue`)).json();
  assert.deepEqual(items.map((c: any) => c.assetId), ['a']);
  app.close();
});

test('deciding the same asset twice trashes once and answers 409', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  assert.equal((await app.post('/api/decide', { assetId: 'a', action: 'delete' })).status, 200);
  assert.equal((await app.post('/api/decide', { assetId: 'a', action: 'delete' })).status, 409);
  assert.deepEqual(trashes(f.calls), ['trash:a']);
  app.close();
});

test('keep does not touch Immich; undo of keep does not restore', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  await app.post('/api/decide', { assetId: 'a', action: 'keep' });
  await app.post('/api/undo', { assetIds: ['a'] });
  assert.deepEqual(trashes(f.calls), []);
  assert.equal(store.statusOf('a'), 'pending');
  app.close();
});

test('undo of an asset with no undoable action answers 409', async () => {
  const app = await serve(openStore(':memory:'), fakeImmich().immich);
  assert.equal((await app.post('/api/undo', { assetIds: ['a'] })).status, 409);
  app.close();
});

test('preview of an asset gone from Immich: 404 and dropped from queue', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('gone'), s('b')]);
  const app = await serve(store, fakeImmich().immich);
  assert.equal((await fetch(`${app.base}/media/gone/preview`)).status, 404);
  const { items } = await (await fetch(`${app.base}/api/queue`)).json();
  assert.deepEqual(items.map((c: any) => c.assetId), ['b']);
  app.close();
});

test('video range requests pass through as 206', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' }), s('p1')]);
  const app = await serve(store, fakeImmich().immich);
  const r = await fetch(`${app.base}/media/v1/video`, { headers: { range: 'bytes=0-9' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 0-9/100');
  assert.equal(await r.text(), '0123456789');
  const p = await fetch(`${app.base}/media/p1/preview`);
  assert.equal(p.headers.get('content-type'), 'image/jpeg');
  app.close();
});

test('Immich auth failure becomes 502 without leaking the key', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  const app = await serve(store, fakeImmich({ failStatus: 401 }).immich);
  const r = await app.post('/api/decide', { assetId: 'a', action: 'delete' });
  assert.equal(r.status, 502);
  const body = await r.text();
  assert.deepEqual(JSON.parse(body), { error: 'Immich unavailable' });
  assert.ok(!body.includes(SECRET));
  assert.equal(store.statusOf('a'), 'pending');
  app.close();
});

test('bad decide input is rejected', async () => {
  const app = await serve(openStore(':memory:'), fakeImmich().immich);
  assert.equal((await app.post('/api/decide', { assetId: 'a', action: 'nuke' })).status, 400);
  app.close();
});

test('stats, flag-now options, static files with SPA fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-'));
  writeFileSync(join(dir, 'index.html'), '<h1>app</h1>');
  writeFileSync(join(dir, 'app.js'), 'x');
  let opts: object | undefined;
  const app = await serve(openStore(':memory:'), fakeImmich().immich, dir, async (o: object) => { opts = o; return { skippedBusy: false, candidates: [{}, {}], added: 2 }; });
  assert.deepEqual(await (await fetch(`${app.base}/api/stats`)).json(), { pending: 0, cards: 0, deleted: 0, kept: 0, later: 0, freedBytes: 0 });
  const fl = await (await app.post('/api/flag-now?uncapped=1&dry=1')).json();
  assert.deepEqual(opts, { uncapped: true, dryRun: true });
  assert.deepEqual(fl, { skippedBusy: false, added: 2 }); // counts only: the candidate list was megabytes
  assert.equal(await (await fetch(`${app.base}/some/route`)).text(), '<h1>app</h1>');
  assert.match((await fetch(`${app.base}/app.js`)).headers.get('content-type') ?? '', /javascript/);
  assert.equal((await fetch(`${app.base}/../../etc/passwd`)).status !== 500, true);
  app.close();
});

test('queue shows one card per duplicate group', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b', { groupId: 'g', reason: 'duplicate' }), s('c', { groupId: 'g', reason: 'duplicate' }), s('z')]);
  const app = await serve(store, fakeImmich().immich);
  const { items } = await (await fetch(`${app.base}/api/queue`)).json();
  assert.deepEqual(items.map((c: any) => [c.assetId, c.group]), [['b', ['c']], ['z', undefined]]);
  app.close();
});

test('media is only served for suggested assets', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('p1')]);
  let mediaCalls = 0;
  const f = fakeImmich();
  const orig = f.immich.media;
  (f.immich as any).media = (...a: Parameters<typeof orig>) => { mediaCalls++; return orig(...a); };
  const app = await serve(store, f.immich);
  assert.equal((await fetch(`${app.base}/media/someone-elses/preview`)).status, 404);
  assert.equal(mediaCalls, 0);
  assert.equal((await fetch(`${app.base}/media/p1/preview`)).status, 200);
  app.close();
});

test('Immich 400 for a missing asset marks it gone (I2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('gone')]);
  const app = await serve(store, fakeImmich().immich);
  assert.equal((await fetch(`${app.base}/media/gone/preview`)).status, 404);
  assert.equal(store.statusOf('gone'), 'gone');
  app.close();
});

test('deleting an asset Immich no longer has answers 410 and marks it gone (I2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('gone')]);
  const app = await serve(store, fakeImmich().immich);
  assert.equal((await app.post('/api/decide', { assetId: 'gone', action: 'delete' })).status, 410);
  assert.equal(store.statusOf('gone'), 'gone');
  app.close();
});

test('an upstream stream error does not crash the server (C2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('broken', { assetType: 'VIDEO' })]);
  const app = await serve(store, fakeImmich().immich);
  await fetch(`${app.base}/media/broken/video`).then((r) => r.text()).catch(() => 'aborted');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await fetch(`${app.base}/api/stats`)).status, 200);
  app.close();
});

test('undo targets the given assets, not the latest global action (I1)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('p'), s('m')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  await app.post('/api/decide', { assetId: 'p', action: 'delete' }); // phone
  await app.post('/api/decide', { assetId: 'm', action: 'keep' }); // mac
  await app.post('/api/undo', { assetIds: ['p'] }); // phone undo
  assert.equal(store.statusOf('p'), 'pending');
  assert.equal(store.statusOf('m'), 'kept');
  assert.deepEqual(trashes(f.calls), ['trash:p', 'restore:p']);
  app.close();
});

test('undo of a purged asset consumes it as gone instead of blocking (M4)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('purged')]);
  store.record('purged', 'delete');
  const app = await serve(store, fakeImmich().immich);
  const r = await app.post('/api/undo', { assetIds: ['purged'] });
  assert.equal(r.status, 410);
  assert.equal(store.statusOf('purged'), 'gone');
  app.close();
});

test('409 tells the client the current status', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  store.record('a', 'keep');
  const app = await serve(store, fakeImmich().immich);
  const r = await app.post('/api/decide', { assetId: 'a', action: 'delete' });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'Not pending', status: 'kept' });
  app.close();
});

test('a keep that lands while a delete is trashing gets the delete undone in Immich (I6)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  let release!: () => void;
  const f = fakeImmich({ trashDelay: new Promise<void>((r) => { release = r; }) });
  const app = await serve(store, f.immich);
  const del = app.post('/api/decide', { assetId: 'a', action: 'delete' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await app.post('/api/decide', { assetId: 'a', action: 'keep' })).status, 200);
  release();
  assert.equal((await del).status, 409);
  assert.deepEqual(trashes(f.calls), ['trash:a', 'restore:a']);
  assert.equal(store.statusOf('a'), 'kept');
  app.close();
});

test('duplicate cards include the kept copy, and its media is allowed (I5)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b', { reason: 'duplicate', groupId: 'g', keepIds: ['k'] })]);
  const app = await serve(store, fakeImmich().immich);
  const { items } = await (await fetch(`${app.base}/api/queue`)).json();
  assert.deepEqual(items[0].keep, ['k']);
  assert.equal((await fetch(`${app.base}/media/k/preview`)).status, 200);
  app.close();
});

test('cross-site requests are refused (M5)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  const app = await serve(store, fakeImmich().immich);
  const plain = await fetch(`${app.base}/api/decide`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"assetId":"a","action":"delete"}' });
  assert.equal(plain.status, 415);
  // fetch() ignores a custom Host header, so use a raw request (as a DNS-rebinding page would send it).
  const rebind = await new Promise<number>((resolve, reject) => {
    const u = new URL(`${app.base}/api/queue`);
    request({ host: u.hostname, port: u.port, path: u.pathname, headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode!); })
      .on('error', reject).end();
  });
  assert.equal(rebind, 403);
  assert.equal(store.statusOf('a'), 'pending');
  app.close();
});

test('Tailscale IP addresses are allowed hosts; other IPs are not', async () => {
  const app = await serve(openStore(':memory:'), fakeImmich().immich);
  const statusFor = (host: string) => new Promise<number>((resolve, reject) => {
    const u = new URL(`${app.base}/api/stats`);
    request({ host: u.hostname, port: u.port, path: u.pathname, headers: { host } }, (r) => { r.resume(); resolve(r.statusCode!); })
      .on('error', reject).end();
  });
  assert.equal(await statusFor('100.101.20.7:4747'), 200);
  assert.equal(await statusFor('[fd7a:115c:a1e0::a601:b7ea]:4747'), 200);
  assert.equal(await statusFor('192.168.1.38:4747'), 403);
  assert.equal(await statusFor('100.128.0.1:4747'), 403); // outside 100.64.0.0/10
  app.close();
});

test('small thumbnails are served for suggested assets', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('p1')]);
  const kinds: string[] = [];
  const f = fakeImmich();
  const orig = f.immich.media;
  (f.immich as any).media = (id: string, kind: any, range?: string) => { kinds.push(kind); return orig(id, kind, range); };
  const app = await serve(store, f.immich);
  assert.equal((await fetch(`${app.base}/media/p1/thumb`)).status, 200);
  assert.deepEqual(kinds, ['thumb']);
  app.close();
});

test('a photo favourited after it was flagged is never deleted (minor 2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('fav1')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const r = await app.post('/api/decide', { assetId: 'fav1', action: 'delete' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).status, 'favorite');
  assert.deepEqual(trashes(f.calls), []);
  assert.equal(store.statusOf('fav1'), 'kept');
  app.close();
});

test('malformed percent-encoding is a 400, not a 500 (minor 3)', async () => {
  const app = await serve(openStore(':memory:'), fakeImmich().immich);
  assert.equal((await fetch(`${app.base}/media/%E0%A4%A/preview`)).status, 400);
  assert.equal((await fetch(`${app.base}/%E0%A4%A`)).status, 400);
  app.close();
});

test('a seek past the end passes Immich 416 through (minor 4)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' })]);
  const app = await serve(store, fakeImmich().immich);
  const r = await fetch(`${app.base}/media/v1/video`, { headers: { range: 'bytes=999999-' } });
  assert.equal(r.status, 416);
  assert.equal(r.headers.get('content-range'), 'bytes */100');
  app.close();
});

test('starting a scan while one runs answers 409 (minor 5)', async () => {
  const busy = async () => ({ error: 'A flagging run is already in progress' });
  const app = await serve(openStore(':memory:'), fakeImmich().immich, undefined, busy);
  assert.equal((await app.post('/api/flag-now')).status, 409);
  app.close();
});

test('the last decision can be undone after a reload (minor 6)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a', { groupId: 'g', reason: 'duplicate' }), s('b', { groupId: 'g', reason: 'duplicate' })]);
  const app = await serve(store, fakeImmich().immich);
  await app.post('/api/decide', { assetId: 'a', action: 'delete' });
  await app.post('/api/decide', { assetId: 'b', action: 'delete' });
  const { last } = await (await fetch(`${app.base}/api/last`)).json();
  assert.deepEqual([last.assetId, last.group], ['a', ['b']]);
  assert.equal((await app.post('/api/undo', { assetIds: ['a', 'b'] })).status, 200);
  assert.deepEqual(await (await fetch(`${app.base}/api/last`)).json(), { last: null });
  app.close();
});

test('kept copy stays viewable after its group was decided (for undo)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b', { reason: 'duplicate', groupId: 'g', keepIds: ['k'] })]);
  store.record('b', 'delete');
  const app = await serve(store, fakeImmich().immich);
  assert.equal((await fetch(`${app.base}/media/k/thumb`)).status, 200);
  assert.equal((await fetch(`${app.base}/media/unrelated/thumb`)).status, 404);
  app.close();
});

// ---- v2 project A ----
const trashes = (calls: string[]) => calls.filter((c) => c.startsWith('trash') || c.startsWith('restore'));

test('queue filters by reason and cards carry size, details and space freed', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([
    s('d1', { reason: 'duplicate', groupId: 'g', sizeBytes: 300, keepIds: ['k'] }), s('d2', { reason: 'duplicate', groupId: 'g', sizeBytes: 200 }),
    s('cam1', { sizeBytes: 50 }),
  ]);
  const app = await serve(store, fakeImmich().immich);
  const dup = (await (await fetch(`${app.base}/api/queue?reason=duplicate`)).json()).items;
  assert.deepEqual(dup.map((c: any) => [c.assetId, c.freesBytes]), [['d1', 500]]);
  const [blur] = (await (await fetch(`${app.base}/api/queue?reason=blurry`)).json()).items;
  assert.deepEqual([blur.sizeBytes, blur.camera, blur.place], [50, 'samsung SM-S938B', 'Pune, India']); // backfilled
  assert.equal(store.nextPending(10, { reason: 'blurry' })[0].camera, 'samsung SM-S938B'); // stored
  app.close();
});

test('categories endpoint lists pending cards per reason', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a'), s('b'), s('w', { reason: 'whatsapp' })]);
  const app = await serve(store, fakeImmich().immich);
  assert.deepEqual(await (await fetch(`${app.base}/api/categories`)).json(), { items: [{ reason: 'blurry', cards: 2 }, { reason: 'whatsapp', cards: 1 }] });
  app.close();
});

test('decide later hides a card without touching Immich; undo brings it back', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  assert.equal((await app.post('/api/decide', { assetId: 'a', action: 'later' })).status, 200);
  assert.deepEqual((await (await fetch(`${app.base}/api/queue`)).json()).items, []);
  assert.deepEqual(trashes(f.calls), []);
  await app.post('/api/undo', { assetIds: ['a'] });
  assert.equal(store.statusOf('a'), 'pending');
  app.close();
});

test('decide-batch trashes marked tiles and keeps the rest; a favourite is kept', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a'), s('fav1'), s('b')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const r = await app.post('/api/decide-batch', { deleteIds: ['a', 'fav1'], keepIds: ['b'] });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { deleted: ['a'], kept: ['fav1', 'b'], gone: [] });
  assert.deepEqual(trashes(f.calls), ['trash:a']);
  assert.deepEqual([store.statusOf('a'), store.statusOf('fav1'), store.statusOf('b')], ['deleted', 'kept', 'kept']);
  app.close();
});

test('decide-batch with everything kept trashes nothing', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a'), s('b')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  assert.deepEqual(await (await app.post('/api/decide-batch', { deleteIds: [], keepIds: ['a', 'b'] })).json(), { deleted: [], kept: ['a', 'b'], gone: [] });
  assert.deepEqual(trashes(f.calls), []);
  app.close();
});

test('decide-batch can delete every shot of a burst', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('e1', { groupId: 'g2' }), s('e2', { groupId: 'g2' })]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const r = await app.post('/api/decide-batch', { deleteIds: ['e1', 'e2'], keepIds: [] });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).deleted, ['e1', 'e2']);
  assert.deepEqual([store.statusOf('e1'), store.statusOf('e2')], ['deleted', 'deleted']);
  app.close();
});

test('decide-batch can delete a duplicate\'s kept copy too; undo brings every copy back', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('d1', { reason: 'duplicate', groupId: 'g', keepIds: ['k'] }), s('d2', { reason: 'duplicate', groupId: 'g', keepIds: ['k'] })]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const r = await (await app.post('/api/decide-batch', { deleteIds: ['k', 'd1', 'd2'], keepIds: [] })).json();
  assert.deepEqual(r.deleted.sort(), ['d1', 'd2', 'k']);
  assert.ok(f.calls.includes('trash:k'));
  assert.equal(store.statusOf('k'), 'deleted');
  const u = await (await app.post('/api/undo', { assetIds: ['k', 'd1', 'd2'] })).json();
  assert.deepEqual(u.undone.map((x: any) => x.assetId).sort(), ['d1', 'd2', 'k']);
  assert.ok(f.calls.some((c) => c.startsWith('restore:') && c.includes('k')));
  app.close();
});

test('decide-batch never trashes an asset that is neither suggested nor a kept copy', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('d1', { reason: 'duplicate', groupId: 'g', keepIds: ['k'] })]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const r = await (await app.post('/api/decide-batch', { deleteIds: ['stranger', 'fav-k'], keepIds: [] })).json();
  assert.deepEqual(r.deleted, []);
  assert.deepEqual(trashes(f.calls), []);
  app.close();
});

test('recently deleted lists newest first with trash state; purged ones are marked gone', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('trashed-a'), s('purged1')]);
  store.record('purged1', 'delete');
  store.record('trashed-a', 'delete');
  const app = await serve(store, fakeImmich().immich);
  const { items } = await (await fetch(`${app.base}/api/recent`)).json();
  assert.deepEqual(items.map((i: any) => [i.assetId, i.inTrash]), [['trashed-a', true], ['purged1', false]]);
  assert.equal(store.statusOf('purged1'), 'deleted'); // still counted as cleared, still listed (I1)
  assert.equal(store.stats().deleted, 2);
  assert.equal((await (await fetch(`${app.base}/api/recent`)).json()).items.length, 2);
  app.close();
});

test('empty bin purges only what Declutter trashed and Immich still has in its trash', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('trashed-a'), s('trashed-b'), s('restored-c'), s('purged1'), s('trashed-p')]);
  for (const id of ['trashed-a', 'trashed-b', 'restored-c', 'purged1']) store.record(id, 'delete');
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const ids = ['trashed-a', 'trashed-b', 'restored-c', 'purged1', 'trashed-p', 'trashed-unknown'];
  const r = await app.post('/api/deleted/purge', { assetIds: ids });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { purged: ['trashed-a', 'trashed-b'], skipped: ['restored-c', 'purged1', 'trashed-p', 'trashed-unknown'] });
  assert.deepEqual(f.calls.filter((c) => c.startsWith('purge')), ['purge:trashed-a,trashed-b']); // one call, nothing the person trashed in Immich
  assert.deepEqual(ids.map((id) => store.statusOf(id)), ['purged', 'purged', 'deleted', 'deleted', 'pending', null]);
  // They leave Recently deleted, still count as cleared, and can't be restored.
  const { items } = await (await fetch(`${app.base}/api/recent`)).json();
  assert.deepEqual(items.map((i: any) => [i.assetId, i.inTrash, i.inLibrary]).sort(), [['purged1', false, false], ['restored-c', false, true]]);
  assert.deepEqual([store.stats().deleted, store.stats().freedBytes, store.deletions().length], [4, 40, 4]);
  assert.equal((await app.post('/api/undo', { assetIds: ['trashed-a'] })).status, 409);
  assert.ok(!f.calls.includes('restore:trashed-a'));
  assert.ok(!(await (await fetch(`${app.base}/api/last`)).json()).last.assetId.startsWith('trashed'));
  app.close();
});

test('empty bin records first and puts things back if Immich refuses', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('trashed-a'), s('trashed-boom')]);
  store.record('trashed-a', 'delete'); store.record('trashed-boom', 'delete');
  const app = await serve(store, fakeImmich().immich);
  assert.equal((await app.post('/api/deleted/purge', { assetIds: ['trashed-a', 'trashed-boom'] })).status, 502);
  assert.deepEqual(['trashed-a', 'trashed-boom'].map((id) => store.statusOf(id)), ['deleted', 'deleted']); // still restorable
  assert.equal((await app.post('/api/deleted/purge', { assetIds: [] })).status, 400);
  app.close();
});

test('full-size media is served for suggested assets', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('p1')]);
  const app = await serve(store, fakeImmich().immich);
  assert.equal(await (await fetch(`${app.base}/media/p1/full`)).text(), 'fullbytes');
  assert.equal((await fetch(`${app.base}/media/other/full`)).status, 404);
  app.close();
});

test('Immich failing mid-batch leaves every already-trashed tile recorded as deleted (C2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a'), s('b'), s('boom'), s('c'), s('k')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  const r = await app.post('/api/decide-batch', { deleteIds: ['a', 'b', 'boom', 'c'], keepIds: ['k'] });
  assert.equal(r.status, 502);
  assert.deepEqual(trashes(f.calls), ['trash:a', 'trash:b']);
  assert.deepEqual(['a', 'b', 'boom', 'c', 'k'].map((id) => store.statusOf(id)), ['deleted', 'deleted', 'pending', 'pending', 'pending']);
  app.close();
});

test('a purged tile in a batch is marked gone and the rest still commit (C2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('purged9'), s('a')]);
  const app = await serve(store, fakeImmich().immich);
  const r = await app.post('/api/decide-batch', { deleteIds: ['purged9', 'a'], keepIds: [] });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { deleted: ['a'], kept: [], gone: ['purged9'] });
  app.close();
});

test('details are looked up once, even when a photo has none (I4)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('nodetail')]);
  const f = fakeImmich();
  const app = await serve(store, f.immich);
  await fetch(`${app.base}/api/queue`);
  await fetch(`${app.base}/api/queue`);
  assert.equal(f.calls.filter((c) => c === 'asset:nodetail').length, 1);
  const [card] = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.deepEqual([card.camera, card.place], [null, null]);
  app.close();
});

test('a deleted photo whose preview is gone stays counted as deleted (I1)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('gone')]);
  store.record('gone', 'delete');
  const app = await serve(store, fakeImmich().immich);
  assert.equal((await fetch(`${app.base}/media/gone/thumb`)).status, 404);
  assert.equal(store.statusOf('gone'), 'deleted');
  app.close();
});

// ---- v2 project B ----
test('a burst card names its sharpest shot', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([
    s('b1', { reason: 'burst', groupId: 'burst:b1' }), s('b2', { reason: 'burst', groupId: 'burst:b1', best: true }), s('b3', { reason: 'burst', groupId: 'burst:b1' }),
  ]);
  const app = await serve(store, fakeImmich().immich);
  const [card] = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.deepEqual([card.assetId, card.group, card.best], ['b1', ['b2', 'b3'], 'b2']);
  app.close();
});

test('photos trashed or purged in Immich after being suggested leave the queue, burst shots included', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([
    s('trashed-solo'),
    s('trashed-b1', { reason: 'burst', groupId: 'burst:b1' }), s('b2', { reason: 'burst', groupId: 'burst:b1' }),
    s('purged-b3', { reason: 'burst', groupId: 'burst:b1', best: true }),
    s('trashed-c1', { reason: 'burst', groupId: 'burst:c1' }), s('trashed-c2', { reason: 'burst', groupId: 'burst:c1' }),
    s('ok'),
  ]);
  const app = await serve(store, fakeImmich().immich);
  const items = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.deepEqual(items.map((c: any) => [c.assetId, c.group, c.best]), [['b2', [], undefined], ['ok', undefined, undefined]]);
  assert.deepEqual(['trashed-solo', 'trashed-b1', 'purged-b3', 'trashed-c1', 'b2'].map((id) => store.statusOf(id)), ['gone', 'gone', 'gone', 'gone', 'pending']);
  app.close();
});

test('Immich being down keeps cards in the queue', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('a')]);
  const app = await serve(store, fakeImmich({ failStatus: 503 }).immich);
  assert.equal((await (await fetch(`${app.base}/api/queue`)).json()).items.length, 1);
  app.close();
});

test('big videos come biggest first, with their length', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([
    s('small', { reason: 'big_video', assetType: 'VIDEO', sizeBytes: 200, duration: 60000 }),
    s('huge', { reason: 'big_video', assetType: 'VIDEO', sizeBytes: 900, duration: 360000 }),
  ]);
  const app = await serve(store, fakeImmich().immich);
  const items = (await (await fetch(`${app.base}/api/queue?reason=big_video`)).json()).items;
  assert.deepEqual(items.map((c: any) => [c.assetId, c.duration]), [['huge', 360000], ['small', 60000]]);
  app.close();
});

test('after a reload, undo covers a whole burst decision (I5)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b1', { reason: 'burst', groupId: 'burst:b1' }), s('b2', { reason: 'burst', groupId: 'burst:b1', best: true }), s('b3', { reason: 'burst', groupId: 'burst:b1' })]);
  const app = await serve(store, fakeImmich().immich);
  await app.post('/api/decide-batch', { deleteIds: ['b1', 'b3'], keepIds: ['b2'] });
  const { last } = await (await fetch(`${app.base}/api/last`)).json();
  assert.deepEqual([last.assetId, ...last.group].sort(), ['b1', 'b2', 'b3']);
  app.close();
});

test('a burst card lists which shots are in albums (I2)', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b1', { reason: 'burst', groupId: 'burst:b1' }), s('b2', { reason: 'burst', groupId: 'burst:b1', best: true, inAlbum: true })]);
  const app = await serve(store, fakeImmich().immich);
  const [card] = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.deepEqual(card.albumShots, ['b2']);
  app.close();
});

test('a burst whose shots are all in albums lists none: the album says nothing about which shot to keep', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b1', { reason: 'burst', groupId: 'burst:b1', inAlbum: true }), s('b2', { reason: 'burst', groupId: 'burst:b1', best: true, inAlbum: true }),
    s('l1', { reason: 'burst', groupId: 'burst:l1', inAlbum: true })]); // a lone shot left of its burst keeps its album protection
  const app = await serve(store, fakeImmich().immich);
  const items = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.deepEqual(items.map((c: any) => [c.assetId, c.albumShots ?? null]), [['b1', null], ['l1', ['l1']]]);
  app.close();
});

// ---- v2 project C ----
test('progress API and threshold reset', async () => {
  const store = openStore(':memory:');
  store.setThreshold('blurry', 1.5);
  const app = await serve(store, fakeImmich().immich);
  const p = await (await fetch(`${app.base}/api/progress`)).json();
  assert.equal(p.weeks.length, 12);
  let r = await app.post('/api/thresholds/reset', { reason: 'blurry' });
  assert.deepEqual([r.status, await r.json()], [200, { threshold: BLUR_MAX }]);
  assert.equal(store.thresholds().blurry, undefined);
  r = await app.post('/api/thresholds/reset', { reason: 'screenshot' });
  assert.equal(r.status, 400);
  app.close();
});

test('push: key, subscribe (validated, confirmed), unsubscribe (Review Focus 5)', async () => {
  const store = openStore(':memory:');
  const sent: any[] = [];
  const app = await serve(store, fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async (sub, payload) => { sent.push([sub.endpoint, JSON.parse(payload)]); } });
  assert.deepEqual(await (await fetch(`${app.base}/api/push/key`)).json(), { publicKey: 'PUB' });
  const keys = { p256dh: 'p', auth: 'a' };
  const FCM = 'https://fcm.googleapis.com/fcm/send/abc';
  for (const bad of [
    { endpoint: 'http://fcm.googleapis.com/fcm/send/abc', keys }, { endpoint: 'not a url', keys }, { endpoint: FCM }, { endpoint: FCM, keys: { p256dh: 1, auth: 'a' } },
    { endpoint: 'https://169.254.169.254/latest', keys }, { endpoint: 'https://evil.example/x', keys }, { endpoint: 'https://fcm.googleapis.com.evil.example/x', keys }, { endpoint: 'https://google.com.evil.example/x', keys }, { endpoint: 'https://evilgoogle.com/x', keys }, { endpoint: 'https://accounts.google.com/x', keys }, { endpoint: 'https://jmt.google.com/x', keys },
  ]) {
    assert.equal((await app.post('/api/push/subscribe', { subscription: bad })).status, 400, bad.endpoint);
  }
  assert.deepEqual(store.subs(), []);
  const r = await app.post('/api/push/subscribe', { subscription: { endpoint: FCM, keys, expirationTime: null } });
  assert.deepEqual([r.status, await r.json()], [200, {}]); // no hint whether the push service answered
  assert.deepEqual(store.subs(), [{ endpoint: FCM, keys }]);
  assert.deepEqual(sent, [[FCM, { title: 'Declutter', body: 'Daily reminder is on. You’ll hear from me at 9 AM when there’s something new.', url: '/' }]]);
  for (const host of ['jmt17.google.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-par02p.notify.windows.com']) { // jmt17.google.com: Chrome 159 on Android
    assert.equal((await app.post('/api/push/subscribe', { subscription: { endpoint: `https://${host}/x`, keys } })).status, 200, host);
  }
  assert.equal((await app.post('/api/push/unsubscribe', { endpoint: FCM })).status, 200);
  assert.equal(store.subs().length, 4);
  app.close();
});

test('push subscriptions are capped', async () => {
  const store = openStore(':memory:');
  const app = await serve(store, fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async () => {} });
  const sub = (i: number) => ({ subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${i}`, keys: { p256dh: 'p', auth: 'a' } } });
  for (let i = 0; i < 10; i++) assert.equal((await app.post('/api/push/subscribe', sub(i))).status, 200);
  assert.equal((await app.post('/api/push/subscribe', sub(10))).status, 409);
  assert.equal((await app.post('/api/push/subscribe', sub(3))).status, 200); // re-subscribing an existing browser is fine
  app.close();
});

test('re-sending a known subscription (app opened again) re-registers it quietly (final review I1)', async () => {
  const store = openStore(':memory:');
  const sent: string[] = [];
  const app = await serve(store, fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async (sub) => { sent.push(sub.endpoint); } });
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } };
  await app.post('/api/push/subscribe', { subscription });
  await app.post('/api/push/subscribe', { subscription }); // same browser, app reopened
  assert.deepEqual(sent, [subscription.endpoint]); // one confirmation only
  store.removeSub(subscription.endpoint); // e.g. dropped after a push service hiccup
  await app.post('/api/push/subscribe', { subscription });
  assert.equal(store.subs().length, 1); // back on the list
  app.close();
});

test('push: send now goes to every device, without using up the 9 AM nudge', async () => {
  const store = openStore(':memory:');
  const sent: string[] = [];
  const app = await serve(store, fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async (_s, payload) => { sent.push(JSON.parse(payload).body); } });
  store.addSub({ endpoint: 'https://fcm.googleapis.com/a', keys: { p256dh: 'p', auth: 'a' } });
  const r = await app.post('/api/push/send');
  assert.deepEqual([r.status, await r.json()], [200, { sent: 1, removed: 0 }]);
  assert.deepEqual(sent, ['Nothing new. 0 cards waiting for review.']);
  assert.equal(store.getMeta('last_nudge_date'), null);
  app.close();
});

test('C4: a JSON body of null (or any non-object) is a 400, not a crash', async () => {
  const app = await serve(openStore(':memory:'), fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async () => {} });
  const raw = (path: string, body: string) => fetch(app.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.equal((await raw('/api/push/subscribe', 'null')).status, 400);
  assert.equal((await raw('/api/push/unsubscribe', 'null')).status, 400);
  assert.equal((await raw('/api/decide', '7')).status, 400);
  app.close();
});

test('C2: turning reminders back on after a break starts from now, not the whole backlog', async () => {
  const store = openStore(':memory:');
  const app = await serve(store, fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async () => {} });
  const keys = { p256dh: 'p', auth: 'a' };
  store.setMeta('last_nudge_seq', '0'); // announced up to 0 weeks ago, then turned off
  store.addSuggestions([s('a'), s('b')]);
  assert.equal((await app.post('/api/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com/x', keys } })).status, 200);
  assert.equal(store.getMeta('last_nudge_seq'), String(store.maxSeq()));
  app.close();
});

test('F3: settings API reads and saves the scan and reminder times; the reminder confirmation follows them', async () => {
  const store = openStore(':memory:');
  const sent: string[] = [];
  const app = await serve(store, fakeImmich().immich, undefined, undefined, { publicKey: 'PUB', send: async (_s, p) => { sent.push(JSON.parse(p).body); } });
  assert.deepEqual(await (await fetch(`${app.base}/api/settings`)).json(), { scanAt: '04:00', remindAt: '09:00', features: { lightVideo: false } });
  let r = await app.post('/api/settings', { remindAt: '21:00' });
  assert.deepEqual([r.status, await r.json()], [200, { scanAt: '04:00', remindAt: '21:00', features: { lightVideo: false } }]);
  r = await app.post('/api/settings', { scanAt: 'noon' });
  assert.equal(r.status, 400);
  await app.post('/api/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com/y', keys: { p256dh: 'p', auth: 'a' } } });
  assert.deepEqual(sent, ['Daily reminder is on. You’ll hear from me at 9 PM when there’s something new.']);
  app.close();
});

test('B4: a burst shot restored after its sibling was kept can be deleted on its own', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('b1', { groupId: 'burst:b1', reason: 'burst' }), s('b2', { groupId: 'burst:b1', reason: 'burst' })]);
  store.record('b1', 'keep');                       // b1 kept earlier; b2 is the restored one, pending again
  const app = await serve(store, fakeImmich().immich);
  const [card] = (await (await fetch(`${app.base}/api/queue?reason=burst`)).json()).items;
  assert.deepEqual(card.keptShots, ['b1']);
  const r = await app.post('/api/decide-batch', { deleteIds: ['b2'], keepIds: [] });
  assert.equal(r.status, 200);
  assert.equal(store.statusOf('b2'), 'deleted');
  app.close();
});

test('B7: a burst straddling the first 1000 waiting cards still shows whole', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('g1', { groupId: 'burst:g1', reason: 'burst' })]);                      // first in the queue
  store.addSuggestions(Array.from({ length: 999 }, (_, i) => s(`x${i}`, { reason: 'screenshot' })));
  store.addSuggestions([s('g2', { groupId: 'burst:g1', reason: 'burst' }), s('g3', { groupId: 'burst:g1', reason: 'burst' })]); // past card 1000
  const app = await serve(store, fakeImmich().immich);
  const [card] = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.equal(card.assetId, 'g1');
  assert.deepEqual(card.group, ['g2', 'g3']);
  app.close();
});

test('B8: videos flagged before durations were recorded get theirs filled in once', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('vid', { reason: 'short_video', assetType: 'VIDEO' })]);
  const f = fakeImmich();
  const orig = f.immich.asset;
  (f.immich as any).asset = async (id: string) => ({ ...(await orig(id)), duration: 2700 });
  const app = await serve(store, f.immich);
  const [card] = (await (await fetch(`${app.base}/api/queue`)).json()).items;
  assert.equal(card.duration, 2700);
  assert.equal(store.nextPending(1)[0].duration, 2700); // stored: not looked up again
  app.close();
});

// Light video: Jellyfin's live 720p stream, proxied so the Jellyfin key stays on the server.
function fakeJellyfin() {
  const calls: { item: string; file: string; query: string; range?: string }[] = [];
  const jf = {
    itemFor: async (immichPath: string) => (immichPath.endsWith('/v1.mp4') ? 'jf-v1' : immichPath.endsWith('/v3.mp4') ? 'jf-live' : null),
    hls: async (item: string, file: string, query: URLSearchParams, range?: string) => {
      calls.push({ item, file, query: query.toString(), range });
      if (item === 'jf-live') return new Response('#EXTM3U\nlive.m3u8?a=1\n'); // not measured by Jellyfin yet
      return file.endsWith('.m3u8')
        ? new Response('#EXTM3U\nmain.m3u8?a=1\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } })
        : new Response('seg', { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-2/3' } });
    },
  };
  return { calls, jellyfin: jf as any };
}

test('light video: the master playlist of a suggested video comes from Jellyfin, uncached', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' })]);
  const j = fakeJellyfin();
  const app = await serve(store, fakeImmich().immich, undefined, undefined, undefined, { jellyfin: j.jellyfin });
  const r = await fetch(`${app.base}/media/v1/light/master.m3u8`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  assert.match(r.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(await r.text(), '#EXTM3U\nmain.m3u8?a=1\n');
  assert.deepEqual(j.calls.map((c) => [c.item, c.file]), [['jf-v1', 'master.m3u8']]);
  app.close();
});

test('light video: segments pass the range and the query through', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' })]);
  const j = fakeJellyfin();
  const app = await serve(store, fakeImmich().immich, undefined, undefined, undefined, { jellyfin: j.jellyfin });
  const r = await fetch(`${app.base}/media/v1/light/hls1/main/4.mp4?runtimeTicks=120000000`, { headers: { range: 'bytes=0-2' } });
  assert.equal(r.status, 206);
  assert.equal(await r.text(), 'seg');
  assert.deepEqual(j.calls[0], { item: 'jf-v1', file: 'hls1/main/4.mp4', query: 'runtimeTicks=120000000', range: 'bytes=0-2' });
  app.close();
});

test('light video: a whole segment (200) reaches the player with a negative decode time clamped to 0', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' })]);
  const b = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
  const t = Buffer.alloc(12); t[0] = 1; t.writeBigInt64BE(-2112n, 4);
  const seg = Buffer.concat([b('moof', b('traf', b('tfdt', t))), b('mdat', Buffer.from('frames'))]);
  const jellyfin = { itemFor: async () => 'jf-v1', hls: async () => new Response(seg, { headers: { 'content-type': 'video/mp4', 'content-length': String(seg.length) } }) };
  const app = await serve(store, fakeImmich().immich, undefined, undefined, undefined, { jellyfin: jellyfin as any });
  const r = await fetch(`${app.base}/media/v1/light/hls1/main/0.mp4`);
  const got = Buffer.from(await r.arrayBuffer());
  assert.equal(r.status, 200);
  assert.equal(got.length, seg.length);
  assert.equal(got.readBigInt64BE(got.indexOf('tfdt') + 8), 0n);
  app.close();
});

test('light video: a segment that stops half-way (the viewer swiped on) is not logged as unhandled', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' })]);
  const broken = () => new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.error(new Error('aborted')); } });
  const jellyfin = { itemFor: async () => 'jf-v1', hls: async () => new Response(broken(), { headers: { 'content-type': 'video/mp4' } }) };
  const app = await serve(store, fakeImmich().immich, undefined, undefined, undefined, { jellyfin: jellyfin as any });
  const logged: unknown[][] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    await fetch(`${app.base}/media/v1/light/hls1/main/0.mp4`).then((r) => r.arrayBuffer()).catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
  } finally { console.error = was; }
  assert.deepEqual(logged.filter((a) => a[0] === 'Unhandled'), []);
  assert.equal((await fetch(`${app.base}/api/stats`)).status, 200, 'still answering');
  app.close();
});

test('light video: 404 for an unsuggested asset, a video Jellyfin has not got, a bad file name, or no Jellyfin', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' }), s('v2', { assetType: 'VIDEO' })]);
  const j = fakeJellyfin();
  const im = fakeImmich();
  const app = await serve(store, im.immich, undefined, undefined, undefined, { jellyfin: j.jellyfin });
  assert.equal((await fetch(`${app.base}/media/other/light/master.m3u8`)).status, 404, 'not suggested');
  assert.equal(im.calls.length, 0, 'not even looked up');
  assert.equal((await fetch(`${app.base}/media/v2/light/master.m3u8`)).status, 404, 'not in Jellyfin (yet)');
  assert.equal((await fetch(`${app.base}/media/v1/light/stream.mp4`)).status, 404, 'not an HLS file name');
  assert.equal((await fetch(`${app.base}/media/v1/light/..%2F..%2FSystem%2FInfo`)).status, 404);
  assert.equal(j.calls.length, 0, 'Jellyfin never asked');
  app.close();
  const plain = await serve(store, fakeImmich().immich);
  assert.equal((await fetch(`${plain.base}/media/v1/light/master.m3u8`)).status, 404, 'no Jellyfin configured');
  plain.close();
});

test('light video: a video Jellyfin has not measured yet (live, unseekable playlist) is "not ready", not streamed', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v3', { assetType: 'VIDEO' })]);
  const app = await serve(store, fakeImmich().immich, undefined, undefined, undefined, { jellyfin: fakeJellyfin().jellyfin });
  const r = await fetch(`${app.base}/media/v3/light/master.m3u8`);
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /not ready/i);
  app.close();
});

test('light video: when Jellyfin no longer knows an item (renumbered by a rescan), it is looked up again next time', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('v1', { assetType: 'VIDEO' })]);
  let lookups = 0;
  const ids = ['jf-old', 'jf-new'];
  const jellyfin = {
    itemFor: async () => ids[lookups++] ?? null,
    hls: async (item: string) => (item === 'jf-old' ? new Response('gone', { status: 404 })
      : new Response('#EXTM3U\nmain.m3u8?a=1\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } })),
  };
  const app = await serve(store, fakeImmich().immich, undefined, undefined, undefined, { jellyfin: jellyfin as any });
  assert.equal((await fetch(`${app.base}/media/v1/light/master.m3u8`)).status, 502);
  assert.equal((await fetch(`${app.base}/media/v1/light/master.m3u8`)).status, 200, 'found under its new id');
  assert.equal(lookups, 2);
  app.close();
});

test('scan progress: what the running scan is doing, or how the last one ended', async () => {
  let status: unknown = { running: { step: 3, steps: 9, label: 'Old receipts', done: 10, total: 40 }, last: null };
  const app = await serve(openStore(':memory:'), fakeImmich().immich, undefined, undefined, undefined, { scanStatus: () => status as any });
  assert.deepEqual(await (await fetch(`${app.base}/api/scan`)).json(), status);
  status = { running: null, last: { added: 4, skippedBusy: false, finishedAt: '2026-11-28T03:00:00.000Z' } };
  assert.deepEqual(await (await fetch(`${app.base}/api/scan`)).json(), status);
  app.close();
});

test('flag-now can scan chosen categories only; unknown ones are refused', async () => {
  let opts: any;
  const app = await serve(openStore(':memory:'), fakeImmich().immich, undefined, async (o: object) => { opts = o; return { skippedBusy: false, candidates: [], added: 0 }; });
  assert.equal((await app.post('/api/flag-now', { only: ['social', 'burst'] })).status, 200);
  assert.deepEqual(opts.only, ['social', 'burst']);
  assert.equal((await app.post('/api/flag-now', { only: ['nonsense'] })).status, 400);
  assert.equal((await app.post('/api/flag-now', { only: [] })).status, 400, 'nothing chosen: nothing to scan');
  await app.post('/api/flag-now', {});
  assert.equal(opts.only, undefined, 'no choice: everything');
  assert.equal(opts.rescore, undefined, 'saved burst scores by default');
  await app.post('/api/flag-now', { rescore: true });
  assert.equal(opts.rescore, true);
  assert.equal((await app.post('/api/flag-now', { rescore: 'yes' })).status, 400);
  app.close();
});

test('the scan history is served newest first', async () => {
  const store = openStore(':memory:');
  store.logScan({ startedAt: '2026-11-28T03:00:00.000Z', finishedAt: '2026-11-28T03:20:00.000Z', trigger: 'daily', only: null, found: 6000, added: 30, byReason: { burst: 20, screenshot: 10 }, skippedBusy: false, error: null });
  const app = await serve(store, fakeImmich().immich);
  const r = await (await fetch(`${app.base}/api/scans`)).json();
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].trigger, 'daily');
  app.close();
});

test('new-since: cards added after a sequence number, and the newest number to remember', async () => {
  const store = openStore(':memory:');
  const card = (id: string) => ({ assetId: id, reason: 'screenshot' as const, detail: 'S', score: 0, groupId: null, sizeBytes: 10, batchDate: 'd', camera: 'c', place: '' });
  store.addSuggestions([card('a')]);
  const after = store.maxSeq();
  store.addSuggestions([card('b'), card('c')]);
  const app = await serve(store, fakeImmich().immich);
  assert.deepEqual(await (await fetch(`${app.base}/api/new-since?seq=${after}`)).json(), { cards: 2, bytes: 20, upTo: store.maxSeq() });
  assert.deepEqual(await (await fetch(`${app.base}/api/new-since?seq=${store.maxSeq() + 50}`)).json(), { cards: 0, bytes: 0, upTo: store.maxSeq() });
  for (const bad of ['', 'seq=-1', 'seq=1.5', 'seq=abc']) assert.equal((await fetch(`${app.base}/api/new-since?${bad}`)).status, 400, bad);
  app.close();
});

// Year in photos: a library of n camera photos taken on 10 May 2026, minutes apart.
function wrappedImmich(n: number, o: { fail?: boolean; slow?: Promise<void> } = {}) {
  const f = fakeImmich();
  const lib = Array.from({ length: n }, (_, i) => ({ id: `w${String(i).padStart(3, '0')}`, type: 'IMAGE', originalFileName: 'x.jpg',
    isFavorite: false, isTrashed: false, localDateTime: `2026-05-10T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000Z`,
    exifInfo: { model: 'Cam', fileSizeInByte: 10 } }));
  (f.immich as any).searchMetadata = async function* (body: any) {
    f.calls.push(`search:${body.takenAfter}`);
    await o.slow;
    if (o.fail) throw new ImmichError(503, '/search/metadata');
    yield* lib;
  };
  return f;
}
const at = (iso: string) => () => new Date(iso);
const searches = (calls: string[]) => calls.filter((c) => c.startsWith('search:'));

test('wrapped: outside 26 Dec–31 Jan there is none, and Immich is not asked', async () => {
  const f = wrappedImmich(120);
  const app = await serve(openStore(':memory:'), f.immich, undefined, undefined, undefined, { now: at('2026-12-07T10:00:00+05:30') });
  assert.deepEqual(await (await fetch(`${app.base}/api/wrapped`)).json(), { available: false });
  assert.deepEqual(searches(f.calls), []);
  app.close();
});

test('wrapped: in the window it answers the pages, and keeps them for the hour', async () => {
  const f = wrappedImmich(120);
  const app = await serve(openStore(':memory:'), f.immich, undefined, undefined, undefined, { now: at('2026-12-27T10:00:00+05:30') });
  const w = await (await fetch(`${app.base}/api/wrapped`)).json();
  assert.equal(w.available, true);
  assert.equal(w.year, 2026);
  assert.equal(w.pages[0].kind, 'year');
  await fetch(`${app.base}/api/wrapped`);
  assert.deepEqual(searches(f.calls), ['search:2025-12-31T00:00:00.000Z']);
  app.close();
});

test('wrapped: preview ignores the dates but not the 100-item floor', async () => {
  const opts = { now: at('2026-12-07T10:00:00+05:30') };
  let app = await serve(openStore(':memory:'), wrappedImmich(120).immich, undefined, undefined, undefined, opts);
  const w = await (await fetch(`${app.base}/api/wrapped?preview=1`)).json();
  assert.deepEqual([w.available, w.year], [true, 2026]);
  app.close();
  app = await serve(openStore(':memory:'), wrappedImmich(50).immich, undefined, undefined, undefined, opts);
  assert.deepEqual(await (await fetch(`${app.base}/api/wrapped?preview=1`)).json(), { available: false });
  app.close();
});

test('wrapped: its page photos pass the media route, other library photos still do not', async () => {
  const app = await serve(openStore(':memory:'), wrappedImmich(120).immich, undefined, undefined, undefined, { now: at('2026-12-27T10:00:00+05:30') });
  assert.equal((await fetch(`${app.base}/media/w060/preview`)).status, 404, 'not before Wrapped has been worked out');
  const w = await (await fetch(`${app.base}/api/wrapped`)).json();
  assert.equal(w.pages[0].assetId, 'w060');
  assert.equal((await fetch(`${app.base}/media/w060/preview`)).status, 200);
  assert.equal((await fetch(`${app.base}/media/w001/preview`)).status, 404);
  app.close();
});

test('wrapped: a photo pending as a card is never a page photo', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([s('w060')]);
  const app = await serve(store, wrappedImmich(120).immich, undefined, undefined, undefined, { now: at('2026-12-27T10:00:00+05:30') });
  const w = await (await fetch(`${app.base}/api/wrapped`)).json();
  assert.ok(w.pages.every((p: any) => p.assetId !== 'w060'));
  assert.equal(w.pages[0].assetId, 'w059');
  app.close();
});

test('wrapped: Immich failing means none (not an error), and the next call tries again', async (t) => {
  t.mock.method(console, 'error', () => {});
  const f = wrappedImmich(120, { fail: true });
  const app = await serve(openStore(':memory:'), f.immich, undefined, undefined, undefined, { now: at('2026-12-27T10:00:00+05:30') });
  const r = await fetch(`${app.base}/api/wrapped`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { available: false });
  await fetch(`${app.base}/api/wrapped`);
  assert.equal(searches(f.calls).length, 2);
  app.close();
});

test('wrapped: calls that arrive while the year is being worked out share that one search', async () => {
  let go!: () => void;
  const f = wrappedImmich(120, { slow: new Promise<void>((r) => { go = r; }) });
  const app = await serve(openStore(':memory:'), f.immich, undefined, undefined, undefined, { now: at('2026-12-27T10:00:00+05:30') });
  const both = Promise.all([fetch(`${app.base}/api/wrapped`), fetch(`${app.base}/api/wrapped?preview=1`)]);
  await new Promise((r) => setTimeout(r, 50));
  go();
  const [a, b] = await Promise.all((await both).map((r) => r.json()));
  assert.deepEqual([a.available, b.available], [true, true]);
  assert.equal(searches(f.calls).length, 1);
  app.close();
});

test('wrapped: after the hour, its old page photos no longer pass the media route', async () => {
  let clock = new Date('2026-12-27T10:00:00+05:30');
  const app = await serve(openStore(':memory:'), wrappedImmich(120).immich, undefined, undefined, undefined, { now: () => clock });
  await fetch(`${app.base}/api/wrapped`);
  assert.equal((await fetch(`${app.base}/media/w060/preview`)).status, 200);
  clock = new Date('2026-12-27T11:01:00+05:30');
  assert.equal((await fetch(`${app.base}/media/w060/preview`)).status, 404);
  app.close();
});
