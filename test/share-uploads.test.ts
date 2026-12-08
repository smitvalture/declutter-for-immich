import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { uploaderFrom, uploadText } from '../shared/share-uploads.ts';
import { readHook, verifyUpload } from '../server/share-uploads.ts';
import { openStore } from '../server/db.ts';
import { openAccounts } from '../server/accounts.ts';
import { createApp } from '../server/auth.ts';
import { ImmichError, type Asset } from '../server/immich.ts';
import { uploadsToShow } from '../mobile/src/lib/share-uploads-core.ts';

const ID = '3d537033-47fe-4c0b-af59-1df9d45ed4fc', ALBUM = '0a1b2c3d-47fe-4c0b-af59-1df9d45ed4fc';
const NOW = new Date('2026-12-08T10:00:00Z');

test('uploaderFrom: the sender from a stored upload name; null for anything else', () => {
  assert.equal(uploaderFrom('ipp_upload_mom,IMG_0042.jpg'), 'Mom');
  assert.equal(uploaderFrom('ipp_upload_jane-smith,34,IMG_0042.jpg'), 'Jane Smith');
  assert.equal(uploaderFrom('ipp_upload_,34,IMG_0042.jpg'), '', 'an empty name field');
  assert.equal(uploaderFrom('ipp_upload_IMG_0042.jpg'), '', 'no fields at all');
  assert.equal(uploaderFrom('IMG_0042.jpg'), null, 'not an upload from a share');
  assert.equal(uploaderFrom(`ipp_upload_a\u202Eb-${'x'.repeat(60)},IMG.jpg`)?.length, 40, 'controls out, and kept short');
  assert.equal(uploaderFrom('ipp_upload_a\u202Eb,IMG.jpg'), 'Ab');
});

test('uploadText: who added how many of what, to which album', () => {
  assert.equal(uploadText({ albumName: 'Kankotri', uploader: 'Mom', photos: 12, videos: 0 }), 'Mom added 12 photos to Kankotri');
  assert.equal(uploadText({ albumName: 'Kankotri', uploader: 'Mom', photos: 1, videos: 1 }), 'Mom added a photo and a video to Kankotri');
  assert.equal(uploadText({ albumName: 'Kankotri', uploader: '', photos: 0, videos: 3 }), 'Someone added 3 videos to Kankotri');
});

const hook = (o: { status?: string; id?: string; type?: string; title?: unknown } = {}) => ({
  title: 'Photo sent to Kankotri', message: '…',
  data: { event: 'upload', time: NOW.toISOString(), share: { type: o.type ?? 'album', id: ALBUM, title: 'title' in o ? o.title : 'Kankotri' },
    file: { name: 'ipp_upload_mom,IMG_1.jpg', size: 1, type: 'image/jpeg' }, asset: { id: o.id ?? ID, status: o.status ?? 'created' }, uploader: 'mom' },
});

test('readHook: a new file in an album share; duplicates, odd ids and other shapes are ignored', () => {
  assert.deepEqual(readHook(hook()), { assetId: ID, albumName: 'Kankotri' });
  assert.equal(readHook(hook({ status: 'duplicate' })), null);
  assert.equal(readHook(hook({ id: '../x' })), null);
  assert.equal(readHook(hook({ type: 'individual' })), null);
  assert.equal(readHook(hook({ title: 7 })), null);
  assert.equal(readHook({}), null);
  assert.equal(readHook(hook({ title: '  Kan‮kotri\u0007 ' }))?.albumName, 'Kankotri', 'controls and direction marks are dropped');
  assert.equal(readHook(hook({ title: 'x'.repeat(300) }))?.albumName.length, 80);
});

const asset = (o: Partial<Asset> & { createdAt?: string } = {}): Asset => ({
  id: ID, type: 'IMAGE', originalFileName: 'ipp_upload_mom,IMG_1.jpg', ownerId: 'u1', isFavorite: false, isTrashed: false,
  createdAt: '2026-12-08T09:58:00Z', ...o,
} as Asset);
const immichWith = (a: Asset | Error) => ({ asset: async () => { if (a instanceof Error) throw a; return a; } });

test('verifyUpload: only a fresh upload from a share, owned by this person, counts', async () => {
  assert.deepEqual(await verifyUpload(immichWith(asset()), 'u1', ID, NOW), { uploader: 'Mom', video: false });
  assert.deepEqual(await verifyUpload(immichWith(asset({ type: 'VIDEO' })), 'u1', ID, NOW), { uploader: 'Mom', video: true });
  assert.equal(await verifyUpload(immichWith(asset()), 'u2', ID, NOW), null, 'someone else’s photo');
  assert.equal(await verifyUpload(immichWith(asset({ originalFileName: 'IMG_1.jpg' })), 'u1', ID, NOW), null, 'not from a share');
  assert.equal(await verifyUpload(immichWith(asset({ createdAt: '2026-12-08T09:00:00Z' })), 'u1', ID, NOW), null, 'an old upload');
  assert.equal(await verifyUpload(immichWith(asset({ isTrashed: true })), 'u1', ID, NOW), null);
  assert.equal(await verifyUpload(immichWith(new ImmichError(404, '/assets')), 'u1', ID, NOW), null, 'no such photo');
  await assert.rejects(verifyUpload(immichWith(new ImmichError(503, '/assets')), 'u1', ID, NOW), 'Immich down is not "no"');
});

test('store: uploads are kept once each and come back grouped by album and sender, after a given point', () => {
  const st = openStore(':memory:');
  const add = (assetId: string, albumName: string, uploader: string, video = false) => st.addShareUpload({ assetId, albumName, uploader, video, at: NOW.toISOString() });
  assert.deepEqual(st.shareUploadsAfter(0), { groups: [], upTo: 0 });
  assert.equal(add('a', 'Kankotri', 'Mom'), true);
  assert.equal(add('a', 'Kankotri', 'Mom'), false, 'the same photo twice counts once');
  add('b', 'Kankotri', 'Mom', true); add('c', 'Kankotri', 'Mom'); add('d', 'Shaadi', '');
  assert.deepEqual(st.shareUploadsAfter(0), { upTo: 4, groups: [
    { albumName: 'Kankotri', uploader: 'Mom', photos: 2, videos: 1 }, { albumName: 'Shaadi', uploader: '', photos: 1, videos: 0 }] });
  assert.deepEqual(st.shareUploadsAfter(3), { upTo: 4, groups: [{ albumName: 'Shaadi', uploader: '', photos: 1, videos: 0 }] });
  assert.deepEqual(st.shareUploadsAfter(4), { upTo: 4, groups: [] });
});

test('the hook: only with the upload service’s secret, from the docker network, and handed over', async () => {
  const got: unknown[] = [];
  const app = (secret: string) => createApp({ accounts: openAccounts(':memory:'), staticDir: '/nonexistent', auth: {} as any, keyWorks: async () => true,
    dbFileFor: () => ':memory:', handlerFor: () => () => {}, people: () => [], shareHookSecret: secret, onShareUpload: async (b) => { got.push(b); } });
  const SECRET = 's3cret-0123456789abcdef0123456789';
  const servers = [createServer(app(SECRET)), createServer(app(''))];
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
  // node:http, not fetch: fetch sends its own Host, and this is about a foreign one
  const call = (n: number, method: string, path: string, body?: unknown, auth?: string) => new Promise<number>((done, fail) => {
    const r = request({ port: (servers[n].address() as any).port, method, path,
      headers: { host: 'declutter:4747', 'content-type': 'application/json', ...(auth && { authorization: auth }) } }, (res) => { res.resume(); done(res.statusCode!); });
    r.on('error', fail);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    assert.equal(await call(0, 'POST', '/api/hooks/share-upload', hook(), `Bearer ${SECRET}`), 200);
    assert.deepEqual(got, [hook()]);
    assert.equal(await call(0, 'POST', '/api/hooks/share-upload', hook()), 401, 'no secret');
    assert.equal(await call(0, 'POST', '/api/hooks/share-upload', hook(), `Bearer ${SECRET}x`), 401, 'a wrong one');
    assert.equal(await call(0, 'POST', '/api/hooks/share-upload', hook(), `Bearer ${SECRET.slice(0, -2)}é`), 401, 'same length in letters, not in bytes');
    assert.equal(await call(1, 'POST', '/api/hooks/share-upload', hook(), 'Bearer '), 401, 'no secret set: the hook is off');
    assert.equal(got.length, 1);
    assert.equal(await call(0, 'GET', '/api/stats'), 403, 'everything else still checks the host');
  } finally { servers.forEach((s) => s.close()); }
});

test('uploadsToShow (app): the first check only sets the mark; later ones show what came in since', () => {
  const groups = [{ albumName: 'Kankotri', uploader: 'Mom', photos: 2, videos: 0 }];
  assert.deepEqual(uploadsToShow(null, { groups, upTo: 9 }), { show: [], seen: 9 });
  assert.deepEqual(uploadsToShow(7, { groups, upTo: 9 }), { show: ['Mom added 2 photos to Kankotri'], seen: 9 });
  assert.deepEqual(uploadsToShow(9, { groups: [], upTo: 9 }), { show: [], seen: 9 });
});
