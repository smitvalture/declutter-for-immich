import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/db.ts';
import { runFlagging, detailsOf, addNewPhotos } from '../server/flagger.ts';
import { ImmichError, type Asset, type DuplicateGroup, type Immich } from '../server/immich.ts';

type FakeAsset = Asset & { accident?: { kind: 'flat'; score: number } | null; inAlbum?: boolean; faces?: number; sharpness?: number; brightness?: number; ocr?: string[]; hash?: bigint; bestScore?: number; closed?: number | null };
const A = (id: string, o: Partial<FakeAsset> = {}): FakeAsset => ({
  id, type: 'IMAGE', originalFileName: `IMG_${id}.jpg`, isFavorite: false, isTrashed: false,
  exifInfo: { make: 'samsung', fileSizeInByte: 100 }, sharpness: 10, brightness: 120, ...o,
});

function fakeImmich({ assets = [] as FakeAsset[], dups = [] as DuplicateGroup[], memes = [] as FakeAsset[], docs = [] as FakeAsset[], tickets = [] as FakeAsset[], accidents = [] as FakeAsset[], busy = false, failOn = '' }) {
  const fail = (what: string) => { if (failOn === what) throw new ImmichError(502, what); };
  const im = {
    queuesBusy: async () => busy,
    duplicates: async () => { fail('duplicates'); return dups; },
    async *searchMetadata(body: any) {
      fail('search');
      yield* assets.filter((a) => !a.isFavorite && (!body.isNotInAlbum || !a.inAlbum));
    },
    smartSearch: async (q: string) => { fail('smart'); return /document|notes/.test(q) ? docs : /ticket|boarding|receipt/.test(q) ? tickets : /finger|floor|ceiling|pocket/.test(q) ? accidents : memes; },
    faceCount: async (id: string) => assets.concat(memes, docs, tickets, accidents).find((a) => a.id === id)?.faces ?? 0,
    ocrText: async (id: string) => { fail('ocr'); return assets.concat(docs, tickets).find((a) => a.id === id)?.ocr ?? []; },
  };
  return im as unknown as Immich;
}
const measure = (assets: FakeAsset[]) => async (a: Asset) => {
  const f = assets.find((x) => x.id === a.id)!;
  return { sharpness: f.sharpness ?? 10, brightness: f.brightness ?? 120 };
};
const run = (immich: Immich, assets: FakeAsset[], o: Partial<Parameters<typeof runFlagging>[0]> = {}) => {
  const store = o.store ?? openStore(':memory:');
  return runFlagging({ store, immich, cap: 30, today: '2026-11-24', now: new Date('2026-11-24T00:00:00Z'), measure: measure(assets),
    hashOf: async (a) => assets.find((x) => x.id === a.id)?.hash ?? BigInt('0x' + a.id.padEnd(16, 'f').slice(0, 16).replace(/[^0-9a-f]/g, 'f')),
    bestOf: async (a) => assets.find((x) => x.id === a.id)?.bestScore ?? 1,
    closedOf: async (a) => assets.find((x) => x.id === a.id)?.closed ?? null,
    accidentalOf: async (a) => assets.find((x) => x.id === a.id)?.accident ?? null, ...o }).then((r) => ({ r, store }));
};
const reasons = (store: ReturnType<typeof openStore>) =>
  Object.fromEntries(store.nextPending(1000).map((s) => [s.assetId, s.reason]));

test('does nothing while Immich is still processing', async () => {
  const assets = [A('s', { originalFileName: 'Screenshot_1.png' })];
  const { r, store } = await run(fakeImmich({ assets, busy: true }), assets);
  assert.equal(r.skippedBusy, true);
  assert.equal(store.stats().pending, 0);
});

test('duplicates: suggest all but the kept copy, never a favorite', async () => {
  const group = (fav: boolean): DuplicateGroup => ({
    duplicateId: 'g', suggestedKeepAssetIds: ['a'],
    assets: [A('a'), A('b'), A('c', { isFavorite: fav })],
  });
  let { store } = await run(fakeImmich({ dups: [group(false)] }), []);
  const pending = store.nextPending(10);
  assert.deepEqual(pending.map((s) => s.assetId).sort(), ['b', 'c']);
  assert.ok(pending.every((s) => s.groupId === 'g' && s.detail === 'Duplicate — keeping the best of 3'));
  ({ store } = await run(fakeImmich({ dups: [group(true)] }), []));
  assert.deepEqual(store.nextPending(10).map((s) => s.assetId), ['b']);
});

test('filename rules: screenshot, whatsapp, short video', async () => {
  const assets = [
    A('s', { originalFileName: 'Screenshot_1.png' }),
    A('w', { originalFileName: 'IMG-20230101-WA0001.jpg', exifInfo: { make: null } }),
    A('v', { type: 'VIDEO', duration: '00:00:01.500' }),
    A('ok'),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { s: 'screenshot', w: 'whatsapp', v: 'short_video' });
});

test('blurry needs no faces and no album', async () => {
  const assets = [
    A('face', { sharpness: 0.3, faces: 1 }),
    A('album', { sharpness: 0.3, inAlbum: true }),
    A('blur', { sharpness: 0.3 }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { blur: 'blurry' });
  assert.equal(store.nextPending(1)[0].detail, 'Looks blurry');
});

test('dark video is flagged, bright one is not', async () => {
  const assets = [
    A('dark', { type: 'VIDEO', duration: '00:00:20.000', brightness: 5 }),
    A('bright', { type: 'VIDEO', duration: '00:00:20.000', brightness: 120 }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { dark: 'dark_video' });
});

test('memes are still images only, never videos or Snapchat saves', async () => {
  const memes = [
    A('vid', { type: 'VIDEO', exifInfo: { make: null } }),
    A('snap', { originalFileName: 'Snapchat-783992507.jpg', exifInfo: { make: null } }),
    A('card', { originalFileName: 'ae0c9b43.JPG', exifInfo: { make: null } }),
  ];
  const { store } = await run(fakeImmich({ memes }), memes);
  assert.deepEqual(reasons(store), { card: 'meme' });
});

test('short video: motion half of a kept photo is labelled; other clips only without faces', async () => {
  const assets = [
    A('still', { originalFileName: '20250612_181752.jpg' }),
    A('motion', { type: 'VIDEO', duration: 2900 as any, originalFileName: '20250612_181752.MP4', faces: 2 }),
    A('people', { type: 'VIDEO', duration: 2000 as any, originalFileName: '20260823_073811.mp4', faces: 1 }),
    A('clip', { type: 'VIDEO', duration: 1500 as any, originalFileName: '20251026_104538.mp4' }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { motion: 'short_video', clip: 'short_video' });
  const detail = Object.fromEntries(store.nextPending(10).map((s) => [s.assetId, s.detail]));
  assert.deepEqual(detail, { motion: 'Motion part of a photo you have', clip: 'Very short video' });
});

test('memes only when the hit has no camera make', async () => {
  const memes = [A('cam'), A('meme', { exifInfo: { make: null } })];
  const { store } = await run(fakeImmich({ memes }), memes);
  assert.deepEqual(reasons(store), { meme: 'meme' });
  assert.equal(store.nextPending(1)[0].detail, 'Greeting card / meme');
});

test('cap limits new suggestions; uncapped takes all; dry run writes nothing', async () => {
  const assets = Array.from({ length: 40 }, (_, i) => A(`s${i}`, { originalFileName: `Screenshot_${i}.png` }));
  assert.equal((await run(fakeImmich({ assets }), assets)).r.added, 30);
  assert.equal((await run(fakeImmich({ assets }), assets, { uncapped: true })).r.added, 40);
  const dry = await run(fakeImmich({ assets }), assets, { dryRun: true, uncapped: true });
  assert.equal(dry.r.candidates.length, 40);
  assert.equal(dry.store.stats().pending, 0);
});

test('capped run leaves the rest for the next day', async () => {
  const assets = Array.from({ length: 40 }, (_, i) => A(`s${i}`, { originalFileName: `Screenshot_${i}.png` }));
  const store = openStore(':memory:');
  await run(fakeImmich({ assets }), assets, { store });
  const day2 = await run(fakeImmich({ assets }), assets, { store, today: '2026-11-25' });
  assert.equal(day2.r.added, 10);
  assert.equal(store.stats().pending, 40);
});

test('already suggested or scanned assets are not re-evaluated', async () => {
  const assets = [A('blur', { sharpness: 0.3 })];
  const store = openStore(':memory:');
  let measured = 0;
  const m = async () => { measured++; return { sharpness: 0.3, brightness: 100 }; };
  await runFlagging({ store, immich: fakeImmich({ assets }), cap: 30, today: 'd1', measure: m });
  await runFlagging({ store, immich: fakeImmich({ assets }), cap: 30, today: 'd2', measure: m });
  assert.equal(measured, 1);
});

test('Immich failure mid-run writes nothing', async () => {
  const assets = [A('s', { originalFileName: 'Screenshot_1.png' })];
  const store = openStore(':memory:');
  await assert.rejects(run(fakeImmich({ assets, failOn: 'smart' }), assets, { store }), ImmichError);
  assert.equal(store.stats().pending, 0);
  assert.equal(store.isScanned('s'), false);
});

test('suggestions carry asset type and date', async () => {
  const assets = [A('v', { type: 'VIDEO', duration: '00:00:01.000', localDateTime: '2020-01-02T03:04:05.000Z' })];
  const { store } = await run(fakeImmich({ assets }), assets);
  const [p] = store.nextPending(1);
  assert.equal(p.assetType, 'VIDEO');
  assert.equal(p.takenAt, '2020-01-02T03:04:05.000Z');
});

test('one unreadable asset does not stop the run (C1)', async () => {
  const assets = [
    A('bad-preview', { sharpness: 0.3 }), A('bad-faces', { sharpness: 0.3 }),
    A('blur', { sharpness: 0.3 }), A('s', { originalFileName: 'Screenshot_1.png' }),
  ];
  const im = fakeImmich({ assets }) as any;
  const faceCount = im.faceCount;
  im.faceCount = async (id: string) => { if (id === 'bad-faces') throw new ImmichError(400, '/faces'); return faceCount(id); };
  const store = openStore(':memory:');
  const m = async (a: Asset) => { if (a.id === 'bad-preview') throw new Error('Input buffer contains unsupported image format'); return { sharpness: 0.3, brightness: 100 }; };
  const r = await runFlagging({ store, immich: im, cap: 30, today: 'd', measure: m });
  assert.deepEqual(reasons(store), { s: 'screenshot', blur: 'blurry' });
  assert.equal(store.isScanned('bad-preview'), true); // not retried forever
  assert.equal(r.added, 2);
});

test('a 5xx on one asset is retried, then skipped for this run only (I4)', async () => {
  const assets = [A('flaky', { sharpness: 0.3 }), A('blur', { sharpness: 0.3 })];
  const store = openStore(':memory:');
  let calls = 0;
  const m = async (a: Asset) => { if (a.id === 'flaky') { calls++; throw new ImmichError(503, '/thumb'); } return { sharpness: 0.3, brightness: 100 }; };
  await runFlagging({ store, immich: fakeImmich({ assets }), cap: 30, today: 'd', measure: m, retryDelayMs: 0 });
  assert.equal(calls, 2); // retried once
  assert.deepEqual(reasons(store), { blur: 'blurry' });
  assert.equal(store.isScanned('flaky'), false); // tried again next run
});

test('many consecutive 5xx failures still abort the run (Immich really down) (I4)', async () => {
  const assets = Array.from({ length: 30 }, (_, i) => A(`x${i}`, { sharpness: 0.3 }));
  const store = openStore(':memory:');
  const m = async () => { throw new ImmichError(503, '/thumb'); };
  await assert.rejects(runFlagging({ store, immich: fakeImmich({ assets }), cap: 30, today: 'd', measure: m, retryDelayMs: 0 }), ImmichError);
  assert.equal(store.stats().pending, 0);
});

test('a previously scanned asset can still become a duplicate suggestion (I3)', async () => {
  const store = openStore(':memory:');
  store.commitRun([], ['p']);
  const dups: DuplicateGroup[] = [{ duplicateId: 'g', suggestedKeepAssetIds: ['p2'], assets: [A('p'), A('p2')] }];
  await run(fakeImmich({ dups }), [], { store });
  assert.deepEqual(reasons(store), { p: 'duplicate' });
  assert.deepEqual(store.nextPending(1)[0].keepIds, ['p2']);
});

test('videos with missing or zero duration are not "very short" (M1)', async () => {
  const assets = [A('none', { type: 'VIDEO', duration: '' }), A('zero', { type: 'VIDEO', duration: '0:00:00.00000' })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), {});
});

test('a capped day is mixed across clutter types; the rest waits for tomorrow (minor 1)', async () => {
  const assets = [
    ...Array.from({ length: 20 }, (_, i) => A(`s${i}`, { originalFileName: `Screenshot_${i}.png` })),
    ...Array.from({ length: 20 }, (_, i) => A(`b${i}`, { sharpness: 0.3 })),
  ];
  const store = openStore(':memory:');
  const { r } = await run(fakeImmich({ assets }), assets, { store, cap: 10 });
  const counts = Object.values(reasons(store)).reduce((m: any, x) => ({ ...m, [x as string]: (m[x as string] ?? 0) + 1 }), {});
  assert.deepEqual(counts, { screenshot: 5, blurry: 5 });
  assert.equal(r.added, 10);
  assert.equal(store.isScanned('s19'), false); // not chosen today: found again tomorrow
});

test("a duplicate group's kept copy is never suggested for another reason (minor 8)", async () => {
  const assets = [A('k', { originalFileName: 'Screenshot_1.png' })];
  const dups: DuplicateGroup[] = [{ duplicateId: 'g', suggestedKeepAssetIds: ['k'], assets: [A('k'), A('d')] }];
  const { store } = await run(fakeImmich({ assets, dups }), assets);
  assert.deepEqual(reasons(store), { d: 'duplicate' });
});

test('detailsOf builds camera and place labels', () => {
  assert.deepEqual(detailsOf(A('x', { exifInfo: { make: 'samsung', model: 'SM-S938B', city: 'Pune', country: 'India' } as any })),
    { camera: 'samsung SM-S938B', place: 'Pune, India' });
  assert.deepEqual(detailsOf(A('x', { exifInfo: { make: 'Google', model: 'Google Pixel 9', city: null, country: 'India' } as any })),
    { camera: 'Google Pixel 9', place: 'India' });
  assert.deepEqual(detailsOf(A('x', { exifInfo: undefined })), { camera: null, place: null });
});

test('flagged suggestions carry camera and place', async () => {
  const assets = [A('s', { originalFileName: 'Screenshot_1.png', exifInfo: { make: 'samsung', model: 'SM-S938B', city: 'Pune', country: 'India' } as any })];
  const { store } = await run(fakeImmich({ assets }), assets);
  const [p] = store.nextPending(1);
  assert.deepEqual([p.camera, p.place], ['samsung SM-S938B', 'Pune, India']);
});

// ---- v2 project B ----
const MB = 1024 * 1024;
const T = (sec: number) => new Date(Date.UTC(2025, 5, 1, 10, 0, sec)).toISOString();
const H = (x: bigint) => 0x5a5a5a5a5a5a5a5an ^ x; // a detailed frame, x bits changed

test('big videos: 150 MB or more, even in albums or with faces; never favourites', async () => {
  const assets = [
    A('v1', { type: 'VIDEO', duration: 60000 as any, exifInfo: { make: 's', fileSizeInByte: 200 * MB }, inAlbum: true, faces: 2 }),
    A('v2', { type: 'VIDEO', duration: 60000 as any, exifInfo: { make: 's', fileSizeInByte: 100 * MB } }),
    A('v3', { type: 'VIDEO', duration: 60000 as any, exifInfo: { make: 's', fileSizeInByte: 900 * MB }, isFavorite: true }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { v1: 'big_video' });
  assert.equal(store.nextPending(1)[0].duration, 60000);
});

test('bursts: close-in-time look-alikes become one group; the best is flagged; favourites stay out', async () => {
  const assets = [
    A('b1', { localDateTime: T(0), hash: H(0n), bestScore: 3 }), A('b2', { localDateTime: T(3), hash: H(1n), bestScore: 9 }),
    A('b3', { localDateTime: T(6), hash: H(3n), isFavorite: true }), A('b4', { localDateTime: T(8), hash: H(3n), bestScore: 2 }),
    A('lone', { localDateTime: T(300), hash: H(0n) }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  const p = store.nextPending(10);
  assert.deepEqual(p.map((x) => [x.assetId, x.reason, x.best]), [['b1', 'burst', false], ['b2', 'burst', true], ['b4', 'burst', false]]);
  assert.ok(p.every((x) => x.groupId === p[0].groupId && x.keepIds.length === 0));
});

test('burst shots scored once are not scored again (left over by the cap), unless asked to rescore', async () => {
  const assets = [A('b1', { localDateTime: T(0), hash: H(0n), bestScore: 3 }), A('b2', { localDateTime: T(3), hash: H(1n), bestScore: 9 })];
  let hashes = 0, bests = 0;
  const counting = {
    hashOf: async (a: Asset) => { hashes++; return assets.find((x) => x.id === a.id)!.hash!; },
    bestOf: async (a: Asset) => { bests++; return assets.find((x) => x.id === a.id)!.bestScore!; },
  };
  const store = openStore(':memory:');
  const once = () => run(fakeImmich({ assets }), assets, { store, dryRun: true, ...counting });
  await once();
  assert.deepEqual([hashes, bests], [2, 2]);
  const { r } = await once();
  assert.deepEqual([hashes, bests], [2, 2]); // from the saved scores
  assert.deepEqual(r.candidates.map((c) => [c.assetId, c.best]), [['b1', false], ['b2', true]]);
  await run(fakeImmich({ assets }), assets, { store, dryRun: true, rescore: true, ...counting });
  assert.deepEqual([hashes, bests], [4, 4]);
});

const burstOf = (shots: [number, number | null][]) =>
  shots.map(([bestScore, closed], i) => A(`s${i}`, { localDateTime: T(i * 2), hash: H(BigInt(i)), bestScore, closed }));
const kept = async (assets: FakeAsset[], o: Partial<Parameters<typeof runFlagging>[0]> = {}) =>
  (await run(fakeImmich({ assets }), assets, { dryRun: true, ...o })).r.candidates.filter((c) => c.best).map((c) => c.assetId);

test("bursts keep the shot with everyone's eyes open, even if another is sharper", async () => {
  assert.deepEqual(await kept(burstOf([[9, 1], [5, 0]])), ['s1']);
});

test('when everyone blinked somewhere, the fewest closed eyes wins, then sharpness', async () => {
  assert.deepEqual(await kept(burstOf([[9, 2], [3, 1], [6, 1]])), ['s2']);
});

test('no eye reading (null) falls back to sharpness, and nothing is saved for it', async () => {
  const store = openStore(':memory:');
  assert.deepEqual(await kept(burstOf([[3, null], [9, null], [6, null]]), { store }), ['s1']);
  assert.equal(store.shotScore('s1')?.closed, null);
});

test('if any shot in a burst has no eye reading, the whole burst goes by sharpness', async () => {
  assert.deepEqual(await kept(burstOf([[9, 1], [2, null]])), ['s0']);
});

test('a shot where Immich found a face beats one where it found none, whatever their scores (face and centre scores differ in scale)', async () => {
  const assets = burstOf([[9, null], [4, null]]);
  assets[1].faces = 1;
  assert.deepEqual(await kept(assets), ['s1']);
});

test('bursts already waiting are picked again by the current scoring, so an older pick does not stick', async () => {
  const assets = burstOf([[3, null], [9, null]]);
  const store = openStore(':memory:');
  store.addSuggestions(assets.map((a, i) => ({ assetId: a.id, reason: 'burst', detail: 'Burst', score: 1, groupId: 'burst:s0', sizeBytes: 1, batchDate: 'd', takenAt: a.localDateTime, best: i === 0 })));
  const picked = () => store.nextPending(10).filter((s) => s.best).map((s) => s.assetId);
  await run(fakeImmich({ assets }), assets, { store, dryRun: true });
  assert.deepEqual(picked(), ['s0'], 'a dry run changes nothing');
  await run(fakeImmich({ assets }), assets, { store });
  assert.deepEqual(picked(), ['s1']);
});

test('a saved closed count is reused, unless asked to rescore', async () => {
  const assets = burstOf([[9, 1], [5, 0]]);
  let asked = 0;
  const closedOf = async (a: Asset) => { asked++; return assets.find((x) => x.id === a.id)!.closed!; };
  const store = openStore(':memory:');
  assert.deepEqual(await kept(assets, { store, closedOf }), ['s1']);
  assert.deepEqual(await kept(assets, { store, closedOf }), ['s1']);
  assert.equal(asked, 2);
  await kept(assets, { store, closedOf, rescore: true });
  assert.equal(asked, 4);
});

test('old receipts: screenshot older than 6 months whose text matches; relabels a pending screenshot', async () => {
  const assets = [
    A('r1', { originalFileName: 'Screenshot_1.png', localDateTime: '2025-01-01T00:00:00Z', ocr: ['UPI transaction successful'] }),
    A('r2', { originalFileName: 'Screenshot_2.png', localDateTime: '2025-01-01T00:00:00Z', ocr: ['Happy Diwali'] }),
    A('r3', { originalFileName: 'Screenshot_3.png', localDateTime: '2026-11-01T00:00:00Z', ocr: ['Your OTP is 123'] }), // an OTP is old after a day
    A('r4', { originalFileName: 'Screenshot_4.png', localDateTime: '2025-01-01T00:00:00Z', ocr: ['Paid 250'], faces: 1 }),
  ];
  const store = openStore(':memory:');
  store.addSuggestions([{ assetId: 'r1', reason: 'screenshot', detail: 'Screenshot', score: 1, groupId: null, sizeBytes: 1, batchDate: 'd0' }]);
  await run(fakeImmich({ assets }), assets, { store });
  assert.deepEqual(reasons(store), { r1: 'old_receipt', r2: 'screenshot', r3: 'old_receipt', r4: 'screenshot' });
  assert.equal(store.nextPending(10).find((s) => s.assetId === 'r3')?.detail, 'OTP');
});

test('tickets wait until a week after their date, and are looked at again until then', async () => {
  const shot = (id: string, ocr: string[]) => A(id, { originalFileName: `Screenshot_${id}.png`, localDateTime: '2026-11-01T00:00:00Z', ocr });
  const assets = [shot('past', ['PNR 123', 'Journey 10/11/2026']), shot('future', ['PNR 456', 'Journey 20/11/2026']), shot('bill', ['Paid 250'])];
  const { store } = await run(fakeImmich({ assets }), assets); // now = 2026-11-24
  assert.equal(store.nextPending(10).find((s) => s.assetId === 'past')?.detail, 'Old ticket');
  assert.equal(reasons(store).future, undefined, 'trip + 7 days is 27 Nov: not suggested at all yet, not even as a screenshot');
  assert.equal(store.isScannedFor('future', 'old_receipt'), false, 'looked at again next run');
  assert.equal(store.isScannedFor('bill', 'old_receipt'), false, 'a young receipt too');
  await run(fakeImmich({ assets }), assets, { store, now: new Date('2026-11-28T00:00:00Z') });
  assert.equal(store.nextPending(10).find((s) => s.assetId === 'future')?.detail, 'Old ticket', 'suggested once due');
  const only = await run(fakeImmich({ assets }), assets, { only: ['screenshot'] });
  assert.equal(reasons(only.store).future, undefined, 'a Screenshots-only scan holds it back too');
});

test('screen recordings never go through the OCR check', async () => {
  const assets = [A('rec', { type: 'VIDEO', originalFileName: 'Screen_Recording_20250101.mp4', localDateTime: '2025-01-01T00:00:00Z' })];
  let asked = 0;
  const im = fakeImmich({ assets }); const ocr = im.ocrText; im.ocrText = async (id) => { asked++; return ocr(id); };
  await run(im, assets);
  assert.equal(asked, 0);
});

test('OCR failing for one asset just skips it for receipts (Review Focus 4)', async () => {
  const assets = [A('r1', { originalFileName: 'Screenshot_1.png', localDateTime: '2025-01-01T00:00:00Z', ocr: ['UPI'] })];
  const im = fakeImmich({ assets }) as any;
  im.ocrText = async () => { throw new ImmichError(400, '/ocr'); };
  const { store } = await run(im, assets);
  assert.deepEqual(reasons(store), { r1: 'screenshot' });
});

test('better blur: a fast shutter means not blurry', async () => {
  const assets = [
    A('slow', { sharpness: 0.3, exifInfo: { make: 's', exposureTime: '1/30' } as any }),
    A('fast', { sharpness: 0.3, exifInfo: { make: 's', exposureTime: '1/500' } as any }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { slow: 'blurry' });
});

test('v1-scanned assets are checked once by each new pass, not every day (Review Focus 3)', async () => {
  const v = A('v1', { type: 'VIDEO', duration: 60000 as any, exifInfo: { make: 's', fileSizeInByte: 200 * MB } });
  const store = openStore(':memory:');
  store.commitRun([], ['v1']); // scanned by v1 already
  await run(fakeImmich({ assets: [v] }), [v], { store });
  assert.deepEqual(reasons(store), { v1: 'big_video' });
  store.record('v1', 'keep');
  const again = await run(fakeImmich({ assets: [v] }), [v], { store, today: 'd2' });
  assert.equal(again.r.candidates.length, 0);
});

test('the daily cap counts cards: a 5-shot burst is one card', async () => {
  const assets = [
    ...[0, 2, 4, 6, 8].map((t, i) => A(`b${i}`, { localDateTime: T(t), hash: H(0n) })),
    A('s1', { originalFileName: 'Screenshot_1.png', localDateTime: T(100) }), A('s2', { originalFileName: 'Screenshot_2.png', localDateTime: T(200) }),
  ];
  const { r, store } = await run(fakeImmich({ assets }), assets, { cap: 2 });
  assert.equal(store.stats().cards, 2);
  assert.equal(r.added, 6); // 5 burst shots + 1 screenshot
});

test('learned thresholds are used and updated', async () => {
  const store = openStore(':memory:');
  store.setThreshold('blurry', 0.3);
  const assets = [A('x', { sharpness: 0.3, exifInfo: { make: 's', exposureTime: null } as any })];
  await run(fakeImmich({ assets }), assets, { store });
  assert.deepEqual(reasons(store), {}); // 0.5 is not below the learned 0.3
});

test('burst shots in an album are marked, and the score is distance from the first shot (I1, I2)', async () => {
  const assets = [
    A('b1', { localDateTime: T(0), hash: 0x5a5a5a5a5a5a5a50n, bestScore: 1 }), A('b2', { localDateTime: T(3), hash: 0x5a5a5a5a5a5a5a53n, bestScore: 9, inAlbum: true }),
  ];
  const { store } = await run(fakeImmich({ assets }), assets);
  const p = store.nextPending(10);
  assert.deepEqual(p.map((x) => [x.assetId, x.inAlbum]), [['b1', false], ['b2', true]]);
  assert.equal(p[0].score, 2);
});

test('flat frames never form bursts (I1)', async () => {
  const assets = [A('d1', { localDateTime: T(0), hash: 0n }), A('d2', { localDateTime: T(2), hash: 0n })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), {});
});

test('a screenshot whose OCR came back empty is checked again next run (I3)', async () => {
  const assets = [A('r1', { originalFileName: 'Screenshot_1.png', localDateTime: '2025-01-01T00:00:00Z', ocr: [] })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.equal(store.isScannedFor('r1', 'old_receipt'), false);
});

test('burst learning counts one decision per card (I6)', () => {
  const st = openStore(':memory:');
  st.addSuggestions([
    { assetId: 'a1', reason: 'burst', detail: 'Burst', score: 4, groupId: 'g1', sizeBytes: 1, batchDate: 'd', best: true },
    { assetId: 'a2', reason: 'burst', detail: 'Burst', score: 4, groupId: 'g1', sizeBytes: 1, batchDate: 'd' },
    { assetId: 'c1', reason: 'burst', detail: 'Burst', score: 7, groupId: 'g2', sizeBytes: 1, batchDate: 'd', best: true },
    { assetId: 'c2', reason: 'burst', detail: 'Burst', score: 7, groupId: 'g2', sizeBytes: 1, batchDate: 'd' },
  ]);
  st.recordBatch(['a2'], ['a1']); // accepted the suggestion
  st.recordBatch([], ['c1', 'c2']); // kept the whole burst
  assert.deepEqual(st.decisionsFor('burst'), [{ score: 4, action: 'delete' }, { score: 7, action: 'keep' }]);
});

test('a learned burst cut-off flags only distances below it, like the other reasons (I6)', async () => {
  const store = openStore(':memory:');
  store.setThreshold('burst', 3);
  const assets = [
    A('a1', { localDateTime: T(0), hash: H(0n) }), A('a2', { localDateTime: T(2), hash: H(7n) }), // 3 bits apart: not below 3
    A('c1', { localDateTime: T(100), hash: H(0n) }), A('c2', { localDateTime: T(102), hash: H(3n) }), // 2 bits apart
  ];
  await run(fakeImmich({ assets }), assets, { store });
  assert.deepEqual(reasons(store), { c1: 'burst', c2: 'burst' });
});

test('B9: a screenshot snoozed with Later is relabelled an old receipt too', async () => {
  const assets = [A('r1', { originalFileName: 'Screenshot_1.png', localDateTime: '2025-01-01T00:00:00Z', ocr: ['UPI transaction successful'] })];
  const store = openStore(':memory:');
  store.addSuggestions([{ assetId: 'r1', reason: 'screenshot', detail: 'Screenshot', score: 1, groupId: null, sizeBytes: 1, batchDate: 'd0' }]);
  store.record('r1', 'later', new Date('2026-11-23T00:00:00Z'));
  await run(fakeImmich({ assets }), assets, { store });
  assert.equal(store.statusOf('r1'), 'later');
  const woken = store.nextPending(10, { now: new Date('2026-12-01T00:00:00Z') }); // back after its 3 days
  assert.deepEqual(woken.map((x) => [x.assetId, x.reason]), [['r1', 'old_receipt']]);
});

test('B10: a burst whose shots arrive on different days is still found', async () => {
  const day1 = [A('early', { localDateTime: T(0), hash: H(0n), bestScore: 5 })];
  const store = openStore(':memory:');
  await run(fakeImmich({ assets: day1 }), day1, { store });           // alone yesterday: nothing to group
  assert.equal(store.isScannedFor('early', 'burst'), true);
  const day2 = [...day1, A('late', { localDateTime: T(4), hash: H(1n), bestScore: 2 }), A('far', { localDateTime: T(600), hash: H(0n) })];
  await run(fakeImmich({ assets: day2 }), day2, { store });
  const p = store.nextPending(10);
  assert.deepEqual(p.map((x) => [x.assetId, x.reason, x.best]), [['early', 'burst', true], ['late', 'burst', false]]);
});

// New photos: everything Immich received recently is a card, from yesterday 00:00 (local) at the first run.
function newImmich(assets: FakeAsset[], fail = false) {
  const asked: any[] = [];
  const im = { async *searchMetadata(body: any) { asked.push(body); if (fail) throw new ImmichError(502, 'search'); yield* assets; } };
  return { asked, immich: im as unknown as Immich };
}
const NOW = new Date('2026-11-25T19:40:00Z'); // 26 Nov, 01:10 in India

test('new photos: the first check asks for uploads from yesterday 00:00 local until 10 minutes ago', async () => {
  const store = openStore(':memory:');
  const { asked, immich } = newImmich([A('n1'), A('v1', { type: 'VIDEO', duration: 4000 })]);
  assert.equal(await addNewPhotos({ store, immich, now: NOW, tz: 'Asia/Kolkata' }), 2);
  assert.equal(asked[0].createdAfter, '2026-11-24T18:30:00.000Z', '25 Nov 00:00 in India');
  assert.equal(asked[0].createdBefore, '2026-11-25T19:30:00.000Z', 'thumbnails have had 10 minutes');
  const cards = store.nextPending(10);
  assert.deepEqual(cards.map((c) => [c.assetId, c.reason, c.assetType]), [['n1', 'new', 'IMAGE'], ['v1', 'new', 'VIDEO']]);
  assert.equal(cards[0].batchDate, '2026-11-26', 'today, in India');
});

test('new photos: favourites, trashed, already-known and duplicate keepers are skipped', async () => {
  const store = openStore(':memory:');
  store.addSuggestions([{ assetId: 'known', reason: 'screenshot', detail: 'x', score: 1, groupId: null, sizeBytes: 1, batchDate: '2026-11-25' },
    { assetId: 'd2', reason: 'duplicate', detail: 'x', score: 1, groupId: 'g', sizeBytes: 1, batchDate: '2026-11-25', keepIds: ['keeper'] }]);
  const { immich } = newImmich([A('fav', { isFavorite: true }), A('bin', { isTrashed: true }), A('known'), A('keeper'), A('ok')]);
  assert.equal(await addNewPhotos({ store, immich, now: NOW, tz: 'Asia/Kolkata' }), 1);
  assert.equal(store.statusOf('ok'), 'pending');
});

test('new photos: the next check starts where the last one ended; a failed check moves nothing', async () => {
  const store = openStore(':memory:');
  await addNewPhotos({ store, immich: newImmich([]).immich, now: NOW, tz: 'Asia/Kolkata' });
  const failing = newImmich([], true);
  await assert.rejects(addNewPhotos({ store, immich: failing.immich, now: new Date(NOW.getTime() + 15 * 60_000), tz: 'Asia/Kolkata' }));
  const next = newImmich([]);
  await addNewPhotos({ store, immich: next.immich, now: new Date(NOW.getTime() + 30 * 60_000), tz: 'Asia/Kolkata' });
  assert.equal(next.asked[0].createdAfter, '2026-11-25T19:30:00.000Z', 'from the last successful check, not the failed one');
  assert.equal(next.asked[0].createdBefore, '2026-11-25T20:00:00.000Z');
});

test('a scan reports its progress: every step in order, each with how far through it is', async () => {
  const assets = [A('s', { originalFileName: 'Screenshot_1.png' }), A('p1'), A('p2')];
  const seen: { step: number; steps: number; label: string; done: number; total: number }[] = [];
  await run(fakeImmich({ assets }), assets, { onProgress: (p) => seen.push(p) });
  const steps = [...new Set(seen.map((p) => p.step))];
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'steps only move forward');
  assert.equal(steps[0], 1);
  assert.equal(steps.at(-1), seen[0].steps, 'ends on the last step');
  assert.ok(seen.every((p) => p.label && p.done <= p.total), 'a label, and never past the total');
  assert.ok(seen.some((p) => p.total === 3 && p.done === 2), 'counts through the library');
});

// More categories: social-media saves, Google Photos creations, dark photos, photos of documents.
const NO_MAKE = { exifInfo: { fileSizeInByte: 100 } };

test('saves from Snapchat, Instagram and Facebook are found by file name, photos and videos', async () => {
  const assets = [A('sn', { originalFileName: 'Snapchat-273690755.jpg', ...NO_MAKE }), A('snv', { originalFileName: 'Snapchat-1151828392.mp4', type: 'VIDEO', duration: 9000, ...NO_MAKE }),
    A('fb', { originalFileName: 'FB_IMG_1635084723717.jpg', ...NO_MAKE }), A('ig', { originalFileName: 'vicky_tarkase_20210804_3.mp4', type: 'VIDEO', duration: 20000, ...NO_MAKE }),
    A('cam', { originalFileName: 'IMG_20261110_202339.jpg', ...NO_MAKE }), A('scan', { originalFileName: 'Scan_20261104_193107.jpg', ...NO_MAKE })];
  const { store } = await run(fakeImmich({ assets }), assets);
  const got = Object.fromEntries(store.nextPending(20).map((x) => [x.assetId, `${x.reason}:${x.detail}`]));
  assert.equal(got.sn, 'social:Saved from Snapchat');
  assert.equal(got.snv, 'social:Saved from Snapchat');
  assert.equal(got.fb, 'social:Saved from Facebook');
  assert.equal(got.ig, 'social:Saved from Instagram');
  assert.equal(got.cam, undefined, 'a camera file name is not a save');
  assert.equal(got.scan, undefined);
});

test('collages, photo frames and animations made by Google Photos are their own category', async () => {
  const assets = [A('c', { originalFileName: '20260923_053411-COLLAGE.jpg', ...NO_MAKE }), A('f', { originalFileName: 'IMG_20191029_124020-PHOTO_FRAME.jpg', ...NO_MAKE }),
    A('an', { originalFileName: '20251206_222848-ANIMATION.gif', ...NO_MAKE })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { c: 'collage', f: 'collage', an: 'collage' });
});

test('a nearly black photo outside albums is a dark photo; a dark one with faces is not', async () => {
  const assets = [A('dk', { brightness: 5 }), A('dkf', { brightness: 5, faces: 1 }), A('ok', { brightness: 120 })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { dk: 'dark_photo' });
});

test('photos of documents: smart-search hits that are camera photos full of text and without faces', async () => {
  const words = 'Minutes of the society meeting held on Sunday members present agenda water tank repair lift maintenance parking rules garden budget next meeting secretary chairman notes'.split(' ');
  const docs = [A('doc', { ocr: [words.join(' ')] }), A('little', { ocr: ['Hello world'] }), A('face', { faces: 2, ocr: [words.join(' ')] }),
    A('shot', { originalFileName: 'Screenshot_1.png', ocr: [words.join(' ')] })];
  const { store } = await run(fakeImmich({ docs }), []);
  assert.deepEqual(reasons(store), { doc: 'document' });
});

test('a scan of chosen categories looks only for those, and leaves the rest for a full scan', async () => {
  const assets = [A('sn', { originalFileName: 'Snapchat-273690755.jpg', ...NO_MAKE }), A('s', { originalFileName: 'Screenshot_1.png' }), A('dk', { brightness: 5 })];
  const labels = new Set<string>();
  const { store } = await run(fakeImmich({ assets }), assets, { only: ['social'], onProgress: (p) => p.labels?.forEach((l) => labels.add(l)) });
  assert.deepEqual(reasons(store), { sn: 'social' });
  assert.deepEqual([...labels], ['Reading your library', 'Screenshots, app saves, collages and short videos', 'Saving'], 'the checklist lists only what runs');
  await run(fakeImmich({ assets }), assets, { store });
  assert.deepEqual(reasons(store), { sn: 'social', s: 'screenshot', dk: 'dark_photo' }, 'a later full scan still finds the others');
});

test('choosing only blurry and dark still measures photos the filename step would have passed on', async () => {
  const assets = [A('dk', { brightness: 5 }), A('s', { originalFileName: 'Screenshot_1.png', brightness: 5 })];
  const { store } = await run(fakeImmich({ assets }), assets, { only: ['blurry', 'dark_photo', 'dark_video'] });
  assert.deepEqual(reasons(store), { dk: 'dark_photo' }, 'a screenshot is never measured as a dark photo');
});

test('new rules also look once at photos an earlier scan already checked and found nothing in', async () => {
  const words = 'Minutes of the society meeting held on Sunday members present agenda water tank repair lift maintenance parking rules garden budget next meeting secretary chairman notes'.split(' ');
  const assets = [A('sn', { originalFileName: 'Snapchat-273690755.jpg', ...NO_MAKE }), A('c', { originalFileName: '20260923_053411-COLLAGE.jpg', ...NO_MAKE }),
    A('dk', { brightness: 5 })];
  const docs = [A('doc', { ocr: [words.join(' ')] })];
  const store = openStore(':memory:');
  store.commitRun([], ['sn', 'c', 'dk', 'doc']); // scanned clean by an older version
  await run(fakeImmich({ assets, docs }), assets, { store });
  assert.deepEqual(reasons(store), { sn: 'social', c: 'collage', dk: 'dark_photo', doc: 'document' });
  await run(fakeImmich({ assets: [...assets, A('dk2', { brightness: 5 })], docs }), [...assets, A('dk2', { brightness: 5 })], { store });
  assert.equal(reasons(store).dk2, 'dark_photo', 'and new photos as before');
});

test('a scan says how many it found in all and what it added per category', async () => {
  const assets = [A('s1', { originalFileName: 'Screenshot_1.png' }), A('s2', { originalFileName: 'Screenshot_2.png' }), A('sn', { originalFileName: 'Snapchat-1.jpg', ...NO_MAKE })];
  const { r } = await run(fakeImmich({ assets }), assets, { cap: 2 });
  assert.equal(r.found, 3, 'found, before the daily cap');
  assert.equal(r.added, 2);
  assert.equal(Object.values(r.byReason).reduce((a, b) => a + b, 0), 2);
});

test('camera photos of tickets: same timing, never faces/favourites/albums, ticket beats document', async () => {
  const words = Array.from({ length: 25 }, (_, i) => `word${i}x`).join(' ');
  const t = (id: string, o: Partial<FakeAsset> = {}) => A(id, { localDateTime: '2025-01-01T00:00:00Z', ocr: ['PNR 123', 'Journey 05/01/2025', words], ...o });
  const tickets = [t('tk'), t('face', { faces: 1 }), t('fav', { isFavorite: true }), t('alb', { inAlbum: true }),
    t('soon', { localDateTime: '2026-11-20T00:00:00Z', ocr: ['PNR 9', 'Journey 30/11/2026', words], sharpness: 0.3 })]; // blurry, but a ticket not due
  const im = fakeImmich({ assets: tickets, tickets, docs: tickets });
  const { store } = await run(im, tickets);
  assert.deepEqual(reasons(store), { tk: 'old_receipt' });
  assert.equal(store.nextPending(1)[0].detail, 'Old ticket');
  assert.equal(store.isScannedFor('soon', 'old_receipt'), false, 'not due: looked at again, and not a document meanwhile');
});

test('a document-search hit that is really a receipt is not lost: it becomes an old receipt when due', async () => {
  const docs = [A('inv', { localDateTime: '2025-01-01T00:00:00Z', ocr: ['Tax invoice', 'Amount paid 1,200'] }),
    A('young', { localDateTime: '2026-11-01T00:00:00Z', ocr: ['Tax invoice', 'Amount paid 1,200'] })];
  const { store } = await run(fakeImmich({ assets: docs, docs }), docs);
  assert.deepEqual(reasons(store), { inv: 'old_receipt' });
  assert.equal(store.isScannedFor('young', 'document'), false, 'not due yet: looked at again');
});

test('a screen recording is a screenshot card that says so', async () => {
  const assets = [A('rp', { type: 'VIDEO', originalFileName: 'RPReplay_Final1.MP4', duration: 20000 })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { rp: 'screenshot' });
  assert.equal(store.nextPending(1)[0].detail, 'Screen recording');
});

test('accidental shots: smart-search hits confirmed by pixels; never faces, favourites, albums or screenshots', async () => {
  const hit = { kind: 'flat' as const, score: 0.1 };
  const acc = [A('fg', { accident: hit }), A('fl', { accident: { kind: 'flat', score: 0.3 } }), A('no', { accident: null }),
    A('face', { accident: hit, faces: 1 }), A('fav', { accident: hit, isFavorite: true }), A('alb', { accident: hit, inAlbum: true }),
    A('shot', { accident: hit, originalFileName: 'Screenshot_9.png' })];
  const { store } = await run(fakeImmich({ assets: acc, accidents: acc }), acc, { only: ['accidental'] });
  assert.deepEqual(reasons(store), { fg: 'accidental', fl: 'accidental' });
  assert.deepEqual(store.nextPending(10).map((s) => s.detail), ['Nothing in the frame', 'Nothing in the frame']);
});

test('screen recordings keep the album and face protection', async () => {
  const rec = (id: string, o: Partial<FakeAsset> = {}) => A(id, { type: 'VIDEO', originalFileName: `RPReplay_Final${id}.MP4`, duration: 20000, ...o });
  const assets = [rec('ok'), rec('alb', { inAlbum: true }), rec('face', { faces: 2 })];
  const { store } = await run(fakeImmich({ assets }), assets);
  assert.deepEqual(reasons(store), { ok: 'screenshot' });
});
