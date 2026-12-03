import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHeavy, startsLight, warmLight } from '../shared/videoQuality.ts';

test('warmLight follows the playlists to the first segment and asks for one byte of it, so Jellyfin starts preparing', async () => {
  const asked: { url: string; range: string | null }[] = [];
  const files: Record<string, string> = {
    '/media/a1/light/master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?PlaySessionId=s\n',
    '/media/a1/light/main.m3u8': '#EXTM3U\n#EXT-X-MAP:URI="hls1/main/-1.mp4?x=1"\n#EXTINF:3,\nhls1/main/0.mp4?x=1\n',
  };
  const fetch = (async (u: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(u));
    asked.push({ url: url.pathname + url.search, range: new Headers(init.headers).get('range') });
    return new Response(files[url.pathname] ?? 'x', { status: url.pathname.endsWith('.mp4') ? 206 : 200 });
  }) as typeof globalThis.fetch;
  await warmLight('a1', 'https://h/review', fetch);
  assert.deepEqual(asked.map((a) => a.url), ['/media/a1/light/master.m3u8', '/media/a1/light/main.m3u8?PlaySessionId=s', '/media/a1/light/hls1/main/0.mp4?x=1']);
  assert.equal(asked[2].range, 'bytes=0-0');

  asked.length = 0;
  const none = (async (u: string | URL) => { asked.push({ url: String(u), range: null }); return new Response('{"error":"No light version"}', { status: 404 }); }) as typeof globalThis.fetch;
  await warmLight('a1', 'https://h/review', none);
  assert.equal(asked.length, 1, 'no light version: stop at once');
});

test('heavy = over 8 Mbit/s: those start on the light stream', () => {
  assert.equal(isHeavy({ sizeBytes: 586e6, duration: 307_648 }), true, '586 MB in 5 min ≈ 15 Mbit/s');
  assert.equal(isHeavy({ sizeBytes: 20e6, duration: 60_000 }), false, '20 MB in a minute ≈ 2.7 Mbit/s');
  assert.equal(isHeavy({ sizeBytes: 586e6, duration: null }), false, 'unknown length: play the original');
  assert.equal(isHeavy({ sizeBytes: undefined, duration: 60_000 }), false);
});

test('choosing Original sticks for the next heavy videos; choosing Light brings the default back', () => {
  const heavy = { sizeBytes: 586e6, duration: 307_648 }, small = { sizeBytes: 20e6, duration: 60_000 };
  assert.equal(startsLight(heavy, null), true, 'nothing chosen yet: heavy starts light');
  assert.equal(startsLight(heavy, 'original'), false);
  assert.equal(startsLight(heavy, 'light'), true);
  assert.equal(startsLight(small, 'light'), false, 'a small video always plays the original');
});

test('warmLight sends the given headers on every request (the app signs in with a bearer token)', async () => {
  const auths: (string | null)[] = [];
  const fetch = (async (u: string | URL, init: RequestInit = {}) => {
    auths.push(new Headers(init.headers).get('authorization'));
    const p = new URL(String(u)).pathname;
    return new Response(p.endsWith('master.m3u8') ? 'main.m3u8\n' : p.endsWith('main.m3u8') ? 'hls1/main/0.mp4\n' : 'x', { status: 200 });
  }) as typeof globalThis.fetch;
  await warmLight('a1', 'https://h', fetch, { authorization: 'Bearer t' });
  assert.deepEqual(auths, ['Bearer t', 'Bearer t', 'Bearer t']);
});
