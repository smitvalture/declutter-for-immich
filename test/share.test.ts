import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPage, renderMissing, renderLocked, route, shareView, zipCatalog, zipIds, type BucketAssets, type SharedLink } from '../share/view.ts';

const link = (o: Partial<SharedLink> = {}): SharedLink => ({
  key: 'KEY1', type: 'INDIVIDUAL', description: 'Shaadi Kiski Hai', slug: 'shaadi-kiski-hai', password: null,
  allowDownload: true, allowUpload: false, expiresAt: null,
  assets: [{ id: 'v1', type: 'VIDEO', width: 2160, height: 3840, duration: 26017, fileCreatedAt: '2026-12-07T23:33:11.74+00:00', isTrashed: false }],
  ...o,
});
const bucket = (): BucketAssets => ({
  livePhotoVideoId: [null, null, null], id: ['a', 'b', 'c'], isImage: [true, false, true], ratio: [1.5, 0.5625, 1], duration: [null, 21675, null],
  fileCreatedAt: ['2026-12-06T13:42:33', '2026-12-06T13:40:16', '2026-12-06T12:00:00'], isTrashed: [false, false, true],
});

test('route: share pages, our static files, and everything else to the old proxy', () => {
  assert.deepEqual(route('/s/kankotri-lekhan'), { kind: 'slug', value: 'kankotri-lekhan' });
  assert.deepEqual(route('/s/kankotri-lekhan/'), { kind: 'slug', value: 'kankotri-lekhan' });
  assert.deepEqual(route('/share/LLOE0iOz-_9'), { kind: 'key', value: 'LLOE0iOz-_9' });
  assert.deepEqual(route('/share-web/share.css'), { kind: 'static', value: 'share.css' });
  assert.deepEqual(route('/share-web/share.js'), { kind: 'static', value: 'share.js' });
  assert.deepEqual(route('/share-web/still/LLOE0i-_z/3d537033-47fe-4c0b-af59-1df9d45ed4fc'),
    { kind: 'still', key: 'LLOE0i-_z', id: '3d537033-47fe-4c0b-af59-1df9d45ed4fc' });
  assert.deepEqual(route('/share-web/motion/K-1/3d537033-47fe-4c0b-af59-1df9d45ed4fc'),
    { kind: 'motion', key: 'K-1', id: '3d537033-47fe-4c0b-af59-1df9d45ed4fc' });
  assert.deepEqual(route('/share-web/unlock'), { kind: 'unlock' });
  assert.deepEqual(route('/share-web/zip/K-1'), { kind: 'zip', key: 'K-1' });
  for (const p of ['/', '/share/photo/K/a/original', '/share-web/motion/K/x', '/share-web/zip/K/x', '/share-web/zip/', '/share/K/download', '/share-web/../main.ts', '/share-web/x.ts', '/share-web/still/K/not-a-uuid', '/share-web/still/K/../x', '/s/a/b', '/share/static/4.2.0/style.css'])
    assert.deepEqual(route(p), { kind: 'proxy' }, p);
});

test('shareView: one video share is a single item with its title, counts and download', () => {
  const v = shareView(link())!;
  assert.equal(v.title, 'Shaadi Kiski Hai');
  assert.equal(v.single, true);
  assert.deepEqual(v.items, [{ id: 'v1', video: true, ratio: 0.5625, duration: 26017, at: '2026-12-07T23:33:11.74+00:00' }]);
  assert.equal(v.cover, 'v1');
  assert.equal(v.summary, '1 video');
  assert.equal(v.download, true);
  assert.equal(v.uploadUrl, null);
});

test('shareView: an album lists its timeline (trashed left out), its cover, and an upload address', () => {
  const v = shareView(link({ type: 'ALBUM', assets: [], allowUpload: true, description: '',
    album: { albumName: "Smit's Kankotri", albumThumbnailAssetId: 'b' } }), [bucket()])!;
  assert.equal(v.title, "Smit's Kankotri");
  assert.equal(v.single, false);
  assert.deepEqual(v.items.map((i) => [i.id, i.video, i.ratio]), [['a', false, 1.5], ['b', true, 0.5625]]);
  assert.equal(v.cover, 'b');
  assert.equal(v.summary, '1 photo · 1 video');
  assert.equal(v.uploadUrl, '/upload/s/shaadi-kiski-hai/upload');
  assert.equal(v.dates, '6 Dec 2026');
});

test('shareView: a cover that is not in the share falls back to the first item; dates span days', () => {
  const b = bucket(); b.fileCreatedAt[1] = '2026-12-09T08:00:00';
  const v = shareView(link({ type: 'ALBUM', assets: [], album: { albumName: 'X', albumThumbnailAssetId: 'zz' } }), [b])!;
  assert.equal(v.cover, 'a');
  assert.equal(v.dates, '6 – 9 Dec 2026');
});

test('shareView: empty shares are left to the old proxy; an unlocked password share is shown', () => {
  assert.equal(shareView(link({ assets: [] })), null);
  assert.equal(shareView(link({ password: 'x' }))?.title, 'Shaadi Kiski Hai');
});

test('shareView: a Live Photo keeps its moving part, from an album or a single share', () => {
  const b = { ...bucket(), livePhotoVideoId: ['m1', null, null] };
  const v = shareView(link({ type: 'ALBUM', assets: [], album: { albumName: 'X', albumThumbnailAssetId: null } }), [b])!;
  assert.equal(v.items[0].motion, 'm1');
  assert.equal('motion' in v.items[1], false, 'no key when there is none');
  const one = shareView(link({ assets: [{ id: 'p', type: 'IMAGE', width: 4, height: 3, fileCreatedAt: '2026-12-06T10:00:00Z', livePhotoVideoId: 'm2' }] }))!;
  assert.equal(one.items[0].motion, 'm2');
});

test('renderLocked: a password form for this link, saying when the last try was wrong', () => {
  const html = renderLocked('slug', 'kankotri-lekhan', false);
  assert.match(html, /<form method="post" action="\/share-web\/unlock"/);
  assert.match(html, /name="kind" value="slug"/);
  assert.match(html, /name="value" value="kankotri-lekhan"/);
  assert.match(html, /type="password" name="password"/);
  assert.doesNotMatch(html, /didn.t work/);
  assert.match(renderLocked('key', 'K', true), /That password didn’t work/);
  assert.match(renderLocked('key', 'K', true, 15), /Too many tries\. Wait 15 minutes/);
  assert.match(renderLocked('key', 'K', true, 1), /Wait a minute,/);
});

test('shareView: download off hides it; upload by key when there is no slug', () => {
  const v = shareView(link({ allowDownload: false, allowUpload: true, slug: null }))!;
  assert.equal(v.download, false);
  assert.equal(v.uploadUrl, '/upload/share/KEY1/upload');
});

test('renderPage: escapes the title and keeps the embedded data inert', () => {
  const html = renderPage(shareView(link({ description: '</script><img src=x onerror=alert(1)> & "q"' }))!, 'https://share.example');
  assert.ok(!html.includes('<img src=x'), 'title is escaped');
  assert.ok(html.includes('&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;'));
  const data = html.match(/<script type="application\/json" id="share-data">([^<]*)<\/script>/);
  assert.ok(data, 'data block has no raw < inside');
  assert.equal(JSON.parse(data[1]).title, '</script><img src=x onerror=alert(1)> & "q"');
});

test('renderPage: link previews show the title and cover on an absolute address', () => {
  const html = renderPage(shareView(link())!, 'https://share.example');
  assert.ok(html.includes('<meta property="og:title" content="Shaadi Kiski Hai">'));
  assert.ok(html.includes('<meta property="og:image" content="https://share.example/share-web/still/KEY1/v1">'));
  assert.ok(html.includes('<meta property="og:description" content="1 video">'));
});

test('renderPage: without a public origin, no og:image (it must be absolute) and a plain card', () => {
  const html = renderPage(shareView(link())!, '');
  assert.ok(html.includes('<meta property="og:title" content="Shaadi Kiski Hai">'));
  assert.ok(!html.includes('og:image'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary">'));
});

test('renderMissing: a plain page with no data', () => {
  assert.match(renderMissing(), /This link has expired or doesn.t exist/);
});

test('zipIds: the chosen photos from a download link, only well-formed and not too many', () => {
  const a = '3d537033-47fe-4c0b-af59-1df9d45ed4fc', b = '15f83f84-5f2f-46cc-9a38-3fd1b0d0f078';
  assert.deepEqual(zipIds(`${a},${b}`), [a, b]);
  assert.deepEqual(zipIds(`${a},${a}`), [a], 'each once');
  assert.equal(zipIds(''), null);
  assert.equal(zipIds(null), null);
  assert.equal(zipIds(`${a},../x`), null);
  assert.equal(zipIds(Array(501).fill(0).map((_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(',')), null, 'more than 500');
});

test('pages ask for this release’s script and styles: Cloudflare keeps them 4 hours, so the address changes when they do', () => {
  for (const html of [renderPage(shareView(link({}))!, 'https://share.example'), renderMissing(), renderLocked('key', 'K', false)]) {
    assert.match(html, /href="\/share-web\/share\.css\?v=[0-9a-f]{8}"/);
  }
  assert.match(renderPage(shareView(link({}))!, 'https://share.example'), /src="\/share-web\/share\.js\?v=[0-9a-f]{8}"/);
  assert.deepEqual(route('/share-web/share.js'), { kind: 'static', value: 'share.js' }, 'the tag is in the query, the path is the same');
});

test('zipCatalog: what a zip may hold, in the page order, each with the time on the clock where it was taken', () => {
  const b = { ...bucket(), localOffsetHours: [5.5, -4, 0] };
  const album = zipCatalog(link({ type: 'ALBUM', assets: [] }), [b])!;
  assert.deepEqual([...album.keys()], ['a', 'b'], 'not the photo in the bin');
  assert.equal(album.get('a')!.toISOString(), '2026-12-06T19:12:33.000Z');
  assert.equal(album.get('b')!.toISOString(), '2026-12-06T09:40:16.000Z');
  assert.equal(zipCatalog(link({ type: 'ALBUM', assets: [] }), [bucket()])!.get('a')!.toISOString(), '2026-12-06T13:42:33.000Z', 'an Immich with no offsets');
  const chosen = zipCatalog(link({ assets: [{ id: 'v1', type: 'VIDEO', fileCreatedAt: '2026-12-07T23:33:11.74+00:00', localDateTime: '2026-12-08T05:03:11.74Z' }] }))!;
  assert.equal(chosen.get('v1')!.toISOString(), '2026-12-08T05:03:11.740Z');
  assert.equal(zipCatalog(link({ type: 'ALBUM', assets: [] }), []), null, 'nothing to zip');
});
