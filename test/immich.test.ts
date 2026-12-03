import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImmich, createImmichAuth, ImmichError } from '../server/immich.ts';

type Call = { url: string; method: string; headers: Headers; body: any };

function fakeFetch(route: (c: Call) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const fetch = async (url: string | URL, init: RequestInit = {}) => {
    const c: Call = {
      url: String(url), method: init.method ?? 'GET', headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(c);
    const r = route(c);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status ?? 200, headers: r.headers });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

const BASE = 'http://immich/api';

test('every request sends the api key; trash never forces', async () => {
  const f = fakeFetch(() => ({ status: 204 }));
  const im = createImmich({ baseUrl: BASE, apiKey: 'k123', fetch: f.fetch });
  await im.trash(['a']);
  assert.equal(f.calls[0].method, 'DELETE');
  assert.equal(f.calls[0].url, `${BASE}/assets`);
  assert.equal(f.calls[0].headers.get('x-api-key'), 'k123');
  assert.deepEqual(f.calls[0].body, { ids: ['a'], force: false });
});

test('restore posts ids to trash/restore/assets', async () => {
  const f = fakeFetch(() => ({ status: 204 }));
  await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).restore(['a', 'b']);
  assert.equal(f.calls[0].url, `${BASE}/trash/restore/assets`);
  assert.deepEqual(f.calls[0].body, { ids: ['a', 'b'] });
});

test('purge forces the delete past Immich\'s trash', async () => {
  const f = fakeFetch(() => ({ status: 204 }));
  await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).purge(['a', 'b']);
  assert.equal(f.calls[0].method, 'DELETE');
  assert.equal(f.calls[0].url, `${BASE}/assets`);
  assert.deepEqual(f.calls[0].body, { ids: ['a', 'b'], force: true });
});

test('searchMetadata follows nextPage and forces exif + timeline', async () => {
  const f = fakeFetch((c) => c.body.page === 2
    ? { json: { assets: { items: [{ id: 'c' }], nextPage: null } } }
    : { json: { assets: { items: [{ id: 'a' }, { id: 'b' }], nextPage: '2' } } });
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch });
  const ids: string[] = [];
  for await (const a of im.searchMetadata({ isFavorite: false })) ids.push(a.id);
  assert.deepEqual(ids, ['a', 'b', 'c']);
  assert.deepEqual(f.calls[0].body, { isFavorite: false, withExif: true, visibility: 'timeline', size: 250, page: 1 });
});

test('queuesBusy only looks at the processing queues', async () => {
  const q = (name: string, waiting = 0, active = 0) => ({ name, isPaused: false, statistics: { active, waiting, completed: 9, failed: 0, delayed: 0, paused: 0 } });
  let queues = [q('smartSearch', 3), q('backupDatabase', 5)];
  const f = fakeFetch(() => ({ json: queues }));
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch });
  assert.equal(await im.queuesBusy(), true);
  queues = [q('smartSearch'), q('faceDetection'), q('backupDatabase', 5, 1)];
  assert.equal(await im.queuesBusy(), false);
});

test('faceCount counts faces on an asset', async () => {
  const f = fakeFetch(() => ({ json: [{ id: 'f1' }, { id: 'f2' }] }));
  assert.equal(await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).faceCount('x'), 2);
  assert.equal(f.calls[0].url, `${BASE}/faces?id=x`);
});

test('media forwards range and asks for preview size', async () => {
  const f = fakeFetch(() => ({ status: 206, headers: { 'content-range': 'bytes 0-9/100' } }));
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch });
  const r = await im.media('v1', 'video', 'bytes=0-9');
  assert.equal(r.status, 206);
  assert.equal(f.calls[0].url, `${BASE}/assets/v1/video/playback`);
  assert.equal(f.calls[0].headers.get('range'), 'bytes=0-9');
  await im.media('p1', 'preview');
  assert.equal(f.calls[1].url, `${BASE}/assets/p1/thumbnail?size=preview`);
});

test('non-2xx rejects with ImmichError carrying status', async () => {
  const f = fakeFetch(() => ({ status: 401, json: { message: 'bad key' } }));
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch });
  await assert.rejects(im.duplicates(), (e: unknown) => e instanceof ImmichError && e.status === 401);
});

test('smartSearch excludes favorites and album photos', async () => {
  const f = fakeFetch(() => ({ json: { assets: { items: [{ id: 'm' }], nextPage: null } } }));
  const r = await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).smartSearch('meme with text', 200);
  assert.deepEqual(r.map((a) => a.id), ['m']);
  assert.deepEqual(f.calls[0].body, {
    query: 'meme with text', withExif: true, visibility: 'timeline', size: 200, page: 1, isFavorite: false, isNotInAlbum: true,
  });
});

test('network failure (Immich down) becomes ImmichError 503', async () => {
  const fetch = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof globalThis.fetch;
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch });
  await assert.rejects(im.queuesBusy(), (e: unknown) => e instanceof ImmichError && e.status === 503);
});

test('thumb media asks Immich for the small thumbnail size', async () => {
  const f = fakeFetch(() => ({ status: 200 }));
  await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).media('p1', 'thumb');
  assert.equal(f.calls[0].url, `${BASE}/assets/p1/thumbnail?size=thumbnail`);
});

test('media passes a 416 (seek past end) through instead of throwing (minor 4)', async () => {
  const f = fakeFetch(() => ({ status: 416, headers: { 'content-range': 'bytes */100' } }));
  const r = await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).media('v', 'video', 'bytes=999999-');
  assert.equal(r.status, 416);
});

test('asset() reads one asset (minor 2)', async () => {
  const f = fakeFetch(() => ({ json: { id: 'a', isFavorite: true } }));
  assert.equal((await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).asset('a')).isFavorite, true);
  assert.equal(f.calls[0].url, `${BASE}/assets/a`);
});

test('full media asks Immich for the full-size image', async () => {
  const f = fakeFetch(() => ({ status: 200 }));
  await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).media('p1', 'full');
  assert.equal(f.calls[0].url, `${BASE}/assets/p1/thumbnail?size=fullsize`);
});

// ---- v2 project B ----
test('ocrText returns the recognised lines', async () => {
  const f = fakeFetch(() => ({ json: [{ text: 'UPI transaction', textScore: 0.9 }, { text: 'Paid ₹250', textScore: 0.8 }] }));
  assert.deepEqual(await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).ocrText('a'), ['UPI transaction', 'Paid ₹250']);
  assert.equal(f.calls[0].url, `${BASE}/assets/a/ocr`);
});

test('faces maps bounding boxes; faceCount counts them', async () => {
  const f = fakeFetch(() => ({ json: [{ boundingBoxX1: 10, boundingBoxY1: 20, boundingBoxX2: 110, boundingBoxY2: 140, imageWidth: 1000, imageHeight: 800 }] }));
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch });
  assert.deepEqual(await im.faces('a'), [{ x1: 10, y1: 20, x2: 110, y2: 140, w: 1000, h: 800 }]);
  assert.equal(await im.faceCount('a'), 1);
});

test('the OCR queue counts as busy (I3)', async () => {
  const q = (name: string, waiting = 0) => ({ name, isPaused: false, statistics: { active: 0, waiting, completed: 0, failed: 0, delayed: 0, paused: 0 } });
  const f = fakeFetch(() => ({ json: [q('ocr', 12), q('smartSearch')] }));
  assert.equal(await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).queuesBusy(), true);
});

test('a request Immich never answers times out as unavailable (I4)', { timeout: 2000 }, async () => {
  const hang = ((_u: string, init: RequestInit) => new Promise((_, reject) =>
    init.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof globalThis.fetch;
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: hang, timeoutMs: 20 });
  await assert.rejects(im.duplicates(), (e: any) => e instanceof ImmichError && e.status === 503);
});

test('me: who the key belongs to', async () => {
  const f = fakeFetch(() => ({ json: { id: 'u1', name: 'Ana', isAdmin: true, email: 'x' } }));
  const me = await createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }).me();
  assert.equal(f.calls[0].url, `${BASE}/users/me`);
  assert.deepEqual(me, { id: 'u1', name: 'Ana', isAdmin: true });
});

test('sign-in: login with the password, make a Declutter key with that session, then log the session out', async () => {
  const f = fakeFetch((c) => c.url.endsWith('/auth/login') ? { status: 201, json: { accessToken: 'tok', userId: 'u2', name: 'Bea', isAdmin: false } }
    : c.url.endsWith('/api-keys') ? { status: 201, json: { secret: 'sec', apiKey: { id: 'k' } } } : { status: 200, json: {} });
  const auth = createImmichAuth({ baseUrl: BASE, fetch: f.fetch });
  assert.deepEqual(await auth.login('t@x', 'pw'), { token: 'tok', id: 'u2', name: 'Bea', isAdmin: false });
  assert.deepEqual(f.calls[0].body, { email: 't@x', password: 'pw' });
  assert.equal(await auth.createKey('tok'), 'sec');
  assert.equal(f.calls[1].headers.get('authorization'), 'Bearer tok');
  assert.equal(f.calls[1].body.name, 'Declutter');
  assert.deepEqual(f.calls[1].body.permissions, ['asset.read', 'asset.view', 'asset.delete', 'duplicate.read', 'face.read', 'user.read']);
  await auth.logout('tok');
  assert.equal(f.calls[2].url, `${BASE}/auth/logout`);
  assert.equal(f.calls[2].headers.get('authorization'), 'Bearer tok');
  assert.equal(f.calls.some((c) => c.headers.has('x-api-key')), false);
});

test('sign-in: a wrong password is an ImmichError 401', async () => {
  const auth = createImmichAuth({ baseUrl: BASE, fetch: fakeFetch(() => ({ status: 401, json: {} })).fetch });
  await assert.rejects(auth.login('t@x', 'bad'), (e: any) => e instanceof ImmichError && e.status === 401);
});

test('with an owner, searches keep only that person’s photos (a partner’s shared ones are left out)', async () => {
  const items = [{ id: 'mine', ownerId: 'u2' }, { id: 'partners', ownerId: 'u1' }];
  const f = fakeFetch(() => ({ json: { assets: { items, nextPage: null } } }));
  const im = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch, ownerId: 'u2' });
  const seen = [];
  for await (const a of im.searchMetadata({})) seen.push(a.id);
  assert.deepEqual(seen, ['mine']);
  assert.deepEqual((await im.smartSearch('q', 10)).map((a) => a.id), ['mine']);
  const all = createImmich({ baseUrl: BASE, apiKey: 'k', fetch: f.fetch }); // no owner: as before
  assert.equal((await all.smartSearch('q', 10)).length, 2);
});
