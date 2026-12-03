import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampNegativeTfdt, createJellyfin, lightPath, LIGHT_FILE } from '../server/jellyfin.ts';

type Call = { url: URL; headers: Headers };
function fakeFetch(items: { Id: string; Path: string }[]) {
  const calls: Call[] = [];
  const fetch = async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url)); calls.push({ url: u, headers: new Headers(init.headers) });
    if (u.pathname === '/Items') return new Response(JSON.stringify({ Items: items }));
    return new Response('#EXTM3U\nmain.m3u8?x=1\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}
const ROOTS = { immichRoot: '/data/', hostRoot: '/Volumes/SSD/immich/library/' };

test('lightPath swaps Immich\'s container prefix for the folder Jellyfin reads', () => {
  assert.equal(lightPath('/data/library/admin/2025/05/26/VID1.mp4', ROOTS.immichRoot, ROOTS.hostRoot),
    '/Volumes/SSD/immich/library/library/admin/2025/05/26/VID1.mp4');
  assert.equal(lightPath('/elsewhere/VID1.mp4', ROOTS.immichRoot, ROOTS.hostRoot), null, 'outside Immich\'s library');
  assert.equal(lightPath('/data/../etc/passwd', ROOTS.immichRoot, ROOTS.hostRoot), null, 'no climbing out');
});

test('itemFor finds the Jellyfin item for an Immich path, rebuilding the index on a miss at most once a minute', async () => {
  const items = [{ Id: 'jf1', Path: '/Volumes/SSD/immich/library/library/admin/2025/VID1.mp4' }];
  const f = fakeFetch(items);
  let t = 0;
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: f.fetch, now: () => t, ...ROOTS });
  assert.equal(await jf.itemFor('/data/library/admin/2025/VID1.mp4'), 'jf1');
  assert.equal(await jf.itemFor('/data/library/admin/2025/VID1.mp4'), 'jf1');
  assert.equal(f.calls.filter((c) => c.url.pathname === '/Items').length, 1, 'cached');
  assert.equal(await jf.itemFor('/data/library/admin/2025/NEW.mp4'), null);
  assert.equal(f.calls.filter((c) => c.url.pathname === '/Items').length, 1, 'a miss right after a build does not rebuild');
  items.push({ Id: 'jf2', Path: '/Volumes/SSD/immich/library/library/admin/2025/NEW.mp4' });
  t = 61_000;
  assert.equal(await jf.itemFor('/data/library/admin/2025/NEW.mp4'), 'jf2', 'newly scanned video found after a minute');
  assert.equal(await jf.itemFor('/somewhere/else.mp4'), null);
});

test('hls asks for the light stream with the key in a header, never in the URL', async () => {
  const f = fakeFetch([]);
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'secret-key', fetch: f.fetch, ...ROOTS });
  await jf.hls('jf1', 'master.m3u8', new URLSearchParams('VideoBitrate=99999999'));
  const c = f.calls[0];
  assert.equal(c.url.pathname, '/Videos/jf1/master.m3u8');
  assert.equal(c.url.searchParams.get('MediaSourceId'), 'jf1');
  assert.equal(c.url.searchParams.get('VideoBitrate'), '3000000', 'the master uses our settings, not the browser\'s');
  assert.equal(c.url.searchParams.get('MaxWidth'), '1280');
  assert.equal(c.url.searchParams.get('MaxHeight'), '1280', 'portrait stays 720×1280, which phones decode in hardware');
  assert.ok(!c.url.search.includes('secret-key'));
  assert.match(c.headers.get('authorization') ?? '', /Token="secret-key"/);
});

test('each video has its own play session, the same on every request, so a prepared stream is found again', async () => {
  // Jellyfin kills every transcode of a device when a new one starts, unless the request names its play session; and
  // it finds a running transcode by its session. One per video: streams never stop each other, a warm-up is reused.
  const f = fakeFetch([]);
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: f.fetch, ...ROOTS });
  await jf.hls('jf1', 'master.m3u8', new URLSearchParams('PlaySessionId=forced'));
  await jf.hls('jf1', 'master.m3u8', new URLSearchParams());
  await jf.hls('jf2', 'master.m3u8', new URLSearchParams());
  const [a, again, b] = f.calls.map((c) => c.url.searchParams.get('PlaySessionId'));
  assert.match(a ?? '', /^[\w-]{1,64}$/, 'comes back through the browser allowlist');
  assert.notEqual(a, 'forced', 'the browser does not choose it');
  assert.equal(again, a, 'the same video: the same session');
  assert.notEqual(a, b);
});

test('hls keeps segment timing but builds every other setting itself, so a crafted query cannot switch video or quality', async () => {
  const f = fakeFetch([]);
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: f.fetch, ...ROOTS });
  await jf.hls('jf1', 'hls1/main/3.mp4', new URLSearchParams(
    'MediaSourceId=other&mediasourceid=other2&DeviceId=x&deviceid=y&VideoBitrate=99000000&videobitrate=98000000&MaxWidth=3840'
    + '&runtimeTicks=90000000&actualSegmentLengthTicks=30000000&PlaySessionId=abc123&StartTimeTicks=5&junk=1'), 'bytes=0-9');
  const q = f.calls[0].url.searchParams;
  assert.equal(f.calls[0].url.pathname, '/Videos/jf1/hls1/main/3.mp4');
  const lower = (k: string) => [...q.keys()].filter((x) => x.toLowerCase() === k.toLowerCase());
  for (const k of ['MediaSourceId', 'DeviceId', 'VideoBitrate', 'MaxWidth']) assert.equal(lower(k).length, 1, `${k} once, any case`);
  assert.equal(q.get('MediaSourceId'), 'jf1');
  assert.equal(q.get('DeviceId'), 'declutter');
  assert.equal(q.get('VideoBitrate'), '3000000');
  assert.equal(q.get('MaxWidth'), '1280');
  assert.equal(q.get('runtimeTicks'), '90000000');
  assert.equal(q.get('actualSegmentLengthTicks'), '30000000');
  assert.equal(q.get('PlaySessionId'), 'abc123');
  assert.equal(q.get('StartTimeTicks'), null, 'not on the allowlist');
  assert.equal(q.get('junk'), null);
  assert.equal(f.calls[0].headers.get('range'), 'bytes=0-9');
});

test('hls gives up when Jellyfin does not answer, and stops when the browser leaves', async () => {
  const hang = (async (_u: string, init: RequestInit = {}) => new Promise((_r, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  })) as typeof globalThis.fetch;
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: hang, timeoutMs: 30, ...ROOTS });
  await assert.rejects(jf.hls('jf1', 'main.m3u8', new URLSearchParams()));
  const leave = new AbortController();
  const slow = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: hang, timeoutMs: 60_000, ...ROOTS });
  const p = slow.hls('jf1', 'main.m3u8', new URLSearchParams(), undefined, leave.signal);
  leave.abort();
  await assert.rejects(p);
});

test('the index is refreshed after 10 minutes, so a video Jellyfin renumbered is found again', async () => {
  const items = [{ Id: 'old', Path: '/Volumes/SSD/immich/library/library/admin/2025/VID1.mp4' }];
  const f = fakeFetch(items);
  let t = 0;
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: f.fetch, now: () => t, ...ROOTS });
  assert.equal(await jf.itemFor('/data/library/admin/2025/VID1.mp4'), 'old');
  items[0] = { ...items[0], Id: 'new' };
  t = 5 * 60_000;
  assert.equal(await jf.itemFor('/data/library/admin/2025/VID1.mp4'), 'old', 'still fresh');
  t = 10 * 60_000;
  assert.equal(await jf.itemFor('/data/library/admin/2025/VID1.mp4'), 'new');
});

test('a failing index build is tried at most once a minute, and concurrent lookups share one build', async () => {
  let builds = 0, fail = true;
  const fetch = (async () => { builds++; await new Promise((r) => setTimeout(r, 5));
    if (fail) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ Items: [{ Id: 'jf1', Path: '/Volumes/SSD/immich/library/library/admin/VID1.mp4' }] })); }) as typeof globalThis.fetch;
  let t = 0;
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch, now: () => t, ...ROOTS });
  const P = '/data/library/admin/VID1.mp4';
  assert.deepEqual(await Promise.all([jf.itemFor(P), jf.itemFor(P), jf.itemFor(P)]), [null, null, null], 'Jellyfin down: no light version');
  assert.equal(builds, 1, 'one build for three lookups');
  assert.equal(await jf.itemFor(P), null);
  assert.equal(builds, 1, 'no retry within the minute');
  fail = false; t = 61_000;
  assert.equal(await jf.itemFor(P), 'jf1');
  assert.equal(builds, 2);
});

test('only Jellyfin\'s HLS file names are allowed through', async () => {
  for (const ok of ['master.m3u8', 'main.m3u8', 'hls1/main/0.mp4', 'hls1/main/-1.mp4', 'hls1/main/123.mp4']) assert.ok(LIGHT_FILE.test(ok), ok);
  for (const bad of ['../../System/Info', 'stream.mp4', 'hls1/main/0.mp4/../x', 'main.m3u8/x', '']) assert.ok(!LIGHT_FILE.test(bad), bad);
  const jf = createJellyfin({ baseUrl: 'http://jf:8096', apiKey: 'k', fetch: fakeFetch([]).fetch, ...ROOTS });
  await assert.rejects(jf.hls('jf1', '../../System/Info', new URLSearchParams()));
});

// An fMP4 box: 4-byte size, 4-byte type, payload.
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
const tfdt = (version: 0 | 1, t: bigint) => { const b = Buffer.alloc(version ? 12 : 8); b[0] = version; if (version) b.writeBigInt64BE(t, 4); else b.writeUInt32BE(Number(t), 4); return box('tfdt', b); };
const decodeTimes = (seg: Buffer) => { const out: bigint[] = []; for (let o = seg.indexOf('tfdt'); o > 0 && o < seg.indexOf('mdat'); o = seg.indexOf('tfdt', o + 4)) out.push(seg[o + 4] ? seg.readBigInt64BE(o + 8) : BigInt(seg.readUInt32BE(o + 8))); return out; };

test('clampNegativeTfdt: a negative decode time (AAC priming in the first segment) becomes 0 for Android\'s player; nothing else changes', () => {
  const mdatBody = Buffer.concat([Buffer.from('xx'), tfdt(1, -5n), Buffer.from('yy')]); // look-alike bytes inside the media data
  const seg = Buffer.concat([box('styp', Buffer.from('msdh')),
    box('moof', box('mfhd', Buffer.alloc(8)), box('traf', box('tfhd', Buffer.alloc(8)), tfdt(1, 0n)), box('traf', box('tfhd', Buffer.alloc(8)), tfdt(1, -2112n))),
    box('mdat', mdatBody)]);
  const before = Buffer.from(seg);
  const out = clampNegativeTfdt(seg);
  assert.equal(out.length, before.length);
  assert.deepEqual(decodeTimes(out), [0n, 0n]);
  assert.deepEqual(out.subarray(out.indexOf('mdat')), before.subarray(before.indexOf('mdat')), 'media data untouched');
  const later = Buffer.concat([box('moof', box('traf', tfdt(1, 287_000n), tfdt(0, 5n))), box('mdat', Buffer.alloc(4))]);
  assert.deepEqual(clampNegativeTfdt(Buffer.from(later)), later, 'positive and version-0 times unchanged');
});

test('clampNegativeTfdt: anything that is not a well-formed segment passes through unchanged', () => {
  for (const b of [Buffer.alloc(0), Buffer.from('seg'), Buffer.from([0, 0, 0, 99, 0x6d, 0x6f, 0x6f, 0x66]), box('moof', Buffer.alloc(3))]) {
    assert.deepEqual(clampNegativeTfdt(Buffer.from(b)), b);
  }
});
