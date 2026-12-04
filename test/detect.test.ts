import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { isScreenshot, isWhatsApp, isShortVideo, imageMetrics, DARK_MAX } from '../server/detect.ts';
import type { Asset } from '../server/immich.ts';

const asset = (o: Partial<Asset>): Asset => ({
  id: 'x', type: 'IMAGE', originalFileName: 'IMG_1.jpg', isFavorite: false, isTrashed: false, ...o,
});

test('screenshots by name, or PNG without camera make', () => {
  assert.equal(isScreenshot(asset({ originalFileName: 'Screenshot_20230101-101010.png' })), true);
  assert.equal(isScreenshot(asset({ originalFileName: 'Screen_Recording_20230101.mp4', type: 'VIDEO' })), true);
  assert.equal(isScreenshot(asset({ originalFileName: 'IMG_20230101_101010.jpg', exifInfo: { make: 'samsung' } })), false);
  assert.equal(isScreenshot(asset({ originalFileName: 'export.png', originalMimeType: 'image/png', width: 1080, height: 2340, exifInfo: { make: null } })), true);
  assert.equal(isScreenshot(asset({ originalFileName: 'pano.png', originalMimeType: 'image/png', exifInfo: { make: 'samsung' } })), false);
});

test('whatsapp by -WA name pattern or gif', () => {
  assert.equal(isWhatsApp(asset({ originalFileName: 'IMG-20230101-WA0007.jpg' })), true);
  assert.equal(isWhatsApp(asset({ originalFileName: 'VID-20230101-WA0001.mp4' })), true);
  assert.equal(isWhatsApp(asset({ originalFileName: 'funny.GIF' })), false); // a .gif alone is not a WhatsApp forward
  assert.equal(isWhatsApp(asset({ originalFileName: '20250413_175503-ANIMATION.gif' })), false); // Google Photos auto-animation
  assert.equal(isWhatsApp(asset({ originalFileName: 'IMG_20230101_WALK.jpg' })), false);
});

test('short video is under 3 seconds', () => {
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: '00:00:02.100' })), true);
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: '00:00:03.000' })), false);
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: '00:01:02.000' })), false);
  assert.equal(isShortVideo(asset({ type: 'IMAGE', duration: '00:00:00.000' })), false);
});

async function checkerboard(): Promise<Buffer> {
  const w = 200, px = Buffer.alloc(w * w * 3);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) px.fill(((x >> 3) + (y >> 3)) % 2 ? 255 : 0, (y * w + x) * 3, (y * w + x) * 3 + 3);
  return sharp(px, { raw: { width: w, height: w, channels: 3 } }).jpeg().toBuffer();
}

test('blurred image scores less sharp than the original', async () => {
  const crisp = await checkerboard();
  const blurred = await sharp(crisp).blur(8).jpeg().toBuffer();
  const a = await imageMetrics(crisp), b = await imageMetrics(blurred);
  assert.ok(b.sharpness < a.sharpness, `blurred ${b.sharpness} should be < crisp ${a.sharpness}`);
});

test('black image is below the dark threshold, checkerboard is not', async () => {
  const black = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } }).jpeg().toBuffer();
  assert.ok((await imageMetrics(black)).brightness < DARK_MAX);
  assert.ok((await imageMetrics(await checkerboard())).brightness > DARK_MAX);
});

test('PNG without make is a screenshot only when screen-shaped (I4)', () => {
  const png = (width: number, height: number) => asset({ originalFileName: 'x.png', originalMimeType: 'image/png', width, height, exifInfo: { make: null } });
  assert.equal(isScreenshot(png(1080, 2400)), true);
  assert.equal(isScreenshot(png(2400, 1080)), true);
  assert.equal(isScreenshot(png(1200, 1200)), false);
  assert.equal(isScreenshot(png(1600, 1200)), false);
});

test('null duration (Immich sends null for photos) is handled', () => {
  assert.equal(isShortVideo(asset({ type: 'IMAGE', duration: null as any })), false);
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: null as any })), false);
});

test('Immich v3 durations are milliseconds', () => {
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: 2699 as any })), true);
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: 10268 as any })), false);
  assert.equal(isShortVideo(asset({ type: 'VIDEO', duration: 0 as any })), false);
});

// ---- v2 project B ----
import { dHash, hamming, exposureSeconds, slowOrUnknownShutter, centreSharpness, faceSharpness, receiptKind as kindOf, olderThanDays, burstGroups, lowDetail } from '../server/detect.ts';

async function scene(seed: number): Promise<Buffer> {
  // A few shapes whose layout depends on seed: different seeds → different pictures.
  const w = 320, h = 240, shapes = [0, 1, 2, 3].map((i) => {
    const x = (seed * 53 + i * 71) % (w - 60), y = (seed * 37 + i * 43) % (h - 60);
    return `<rect x="${x}" y="${y}" width="60" height="60" fill="${i % 2 ? '#fff' : '#000'}"/>`;
  }).join('');
  return sharp(Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#888"/>${shapes}</svg>`)).jpeg().toBuffer();
}

test('dHash: same picture ~0 apart, slightly blurred copy close, different picture far', async () => {
  const a = await scene(1), b = await sharp(a).blur(1.5).jpeg().toBuffer(), c = await scene(7);
  const [ha, hb, hc] = await Promise.all([dHash(a), dHash(b), dHash(c)]);
  assert.equal(hamming(ha, await dHash(a)), 0);
  assert.ok(hamming(ha, hb) <= 10, `blurred copy distance ${hamming(ha, hb)}`);
  assert.ok(hamming(ha, hc) > 10, `different picture distance ${hamming(ha, hc)}`);
});

test('exposure parsing and the slow-shutter rule', () => {
  assert.equal(exposureSeconds('1/30'), 1 / 30);
  assert.equal(exposureSeconds('0.5'), 0.5);
  assert.equal(exposureSeconds(null), null);
  assert.equal(exposureSeconds('fast'), null);
  const a = (exposureTime: string | null) => asset({ exifInfo: { make: 'x', exposureTime } });
  assert.equal(slowOrUnknownShutter(a('1/30')), true);
  assert.equal(slowOrUnknownShutter(a('1/60')), true);
  assert.equal(slowOrUnknownShutter(a('1/250')), false);
  assert.equal(slowOrUnknownShutter(a(null)), true);
});

test('centre sharpness ignores a sharp border around a blurry middle', async () => {
  const crisp = await checkerboard();
  const blurredMiddle = await sharp(crisp).composite([{ input: await sharp(crisp).extract({ left: 50, top: 50, width: 100, height: 100 }).blur(8).toBuffer(), left: 50, top: 50 }]).jpeg().toBuffer();
  assert.ok((await centreSharpness(blurredMiddle)) < (await centreSharpness(crisp)));
});

test('face sharpness measures the face box (scaled to the preview), else the centre', async () => {
  const crisp = await checkerboard(); // 200x200
  const box = { x1: 0, y1: 0, x2: 400, y2: 400, w: 1000, h: 1000 }; // top-left 40% at original size
  const blurredFace = await sharp(crisp).composite([{ input: await sharp(crisp).extract({ left: 0, top: 0, width: 80, height: 80 }).blur(8).toBuffer(), left: 0, top: 0 }]).jpeg().toBuffer();
  assert.ok((await faceSharpness(blurredFace, [box])) < (await faceSharpness(crisp, [box])));
  // libvips sums in parallel, so identical measurements can differ in the last few bits.
  assert.ok(Math.abs((await faceSharpness(crisp, [])) - (await centreSharpness(crisp))) < 1e-9);
});

test('region sharpness looks only at the region (sharp stats() ignores extract())', async () => {
  const crisp = await checkerboard(); // 200x200
  const flatFace = await sharp(crisp).composite([{ input: await sharp({ create: { width: 80, height: 80, channels: 3, background: '#888' } }).png().toBuffer(), left: 0, top: 0 }]).jpeg().toBuffer();
  const box = { x1: 0, y1: 0, x2: 400, y2: 400, w: 1000, h: 1000 };
  assert.ok((await faceSharpness(flatFace, [box])) < 0.5, 'a flat face is not sharp, however sharp the rest is');
});

test('receipt text: payment/OTP words match, greetings do not', () => {
  assert.equal(kindOf(['UPI transaction successful', '₹250 paid to Ramesh']), 'receipt');
  assert.equal(kindOf(['Your OTP is 482913']), 'otp');
  assert.equal(kindOf(['Boarding Pass', 'PNR 4XK2']), 'ticket');
  assert.equal(kindOf(['Happy Diwali!', 'Wishing you joy']), null);
  assert.equal(kindOf(['Unpaid leave policy']), null); // "paid" must be a word
  assert.equal(kindOf([]), null);
});

test('older than N days', () => {
  const now = new Date('2026-11-24T00:00:00Z');
  assert.equal(olderThanDays(asset({ localDateTime: '2026-05-01T10:00:00Z' }), 183, now), true);
  assert.equal(olderThanDays(asset({ localDateTime: '2026-10-01T10:00:00Z' }), 183, now), false);
  assert.equal(olderThanDays(asset({}), 183, now), false);
});

test('burst grouping chains close-in-time look-alikes', () => {
  const h = (n: number) => BigInt(n);
  const items = [
    { id: 'a', t: 0, hash: h(0b0000) }, { id: 'b', t: 4000, hash: h(0b0001) }, { id: 'c', t: 8000, hash: h(0b0011) }, // one burst
    { id: 'd', t: 23000, hash: h(0b0011) }, // 15 s later: new group (alone)
    { id: 'e', t: 26000, hash: h(0xffffffffn as unknown as number) }, // close in time but different picture
    { id: 'f', t: 27000, hash: h(0xfffffffen as unknown as number) },
  ];
  assert.deepEqual(burstGroups(items), [['a', 'b', 'c'], ['e', 'f']]);
});

test('bursts compare with the first shot of the group, so slow drift splits (I1)', () => {
  const items = [0n, 0b111n, 0b111111n, 0b111111111n].map((hash, i) => ({ id: `p${i}`, t: i * 3000, hash }));
  // neighbours differ by 3 bits, but p2 is 6 and p3 is 9 bits from p0
  assert.deepEqual(burstGroups(items, 10_000, 5), [['p0', 'p1'], ['p2', 'p3']]);
});

test('flat, detail-free frames are recognised (I1)', () => {
  assert.equal(lowDetail(0n), true);
  assert.equal(lowDetail((1n << 64n) - 1n), true);
  assert.equal(lowDetail(0x5a5a5a5a5a5a5a5an), false);
});

test('B11: one decode gives the whole-frame sharpness and brightness', async () => {
  const { previewMetrics } = await import('../server/detect.ts');
  const img = await sharp(await checkerboard()).composite([{ input: await sharp(await checkerboard()).extract({ left: 50, top: 50, width: 100, height: 100 }).blur(5).toBuffer(), left: 50, top: 50 }]).jpeg().toBuffer();
  const one = await previewMetrics(img);
  const sharpness = (await sharp(img).stats()).sharpness, brightness = (await imageMetrics(img)).brightness;
  assert.ok(Math.abs(one.sharpness - sharpness) < 1e-6, `${one.sharpness} vs ${sharpness}`);
  assert.ok(Math.abs(one.brightness - brightness) < 1e-6, `${one.brightness} vs ${brightness}`);
});

// ---- detection touch-ups: OTPs, tickets, receipts ----
import { receiptKind, latestDate, receiptDue } from '../server/detect.ts';
const day = (s: string) => new Date(`${s}T00:00:00Z`);
test('receiptKind: first match wins, OTP before ticket before receipt', () => {
  assert.equal(receiptKind(['Your OTP is 123456']), 'otp');
  assert.equal(receiptKind(['Use verification code 4411']), 'otp');
  assert.equal(receiptKind(['PNR 4512345678', 'Payment successful']), 'ticket');
  assert.equal(receiptKind(['Booking confirmed']), 'ticket');
  assert.equal(receiptKind(['UPI transaction successful']), 'receipt');
  assert.equal(receiptKind(['Happy Diwali']), null);
});
test('latestDate reads day-month order and the formats on Indian tickets', () => {
  assert.deepEqual(latestDate(['03/04/2026']), day('2026-04-03')); // 3 April, never 4 March
  assert.deepEqual(latestDate(['12-03-26']), day('2026-03-12'));
  assert.deepEqual(latestDate(['12 Mar 2026']), day('2026-03-12'));
  assert.deepEqual(latestDate(['12 March 2026']), day('2026-03-12'));
  assert.deepEqual(latestDate(['12-Mar-2026 22:05']), day('2026-03-12'));
  assert.deepEqual(latestDate(['2026-03-12']), day('2026-03-12'));
  assert.deepEqual(latestDate(['Booked 01/03/2026', 'Journey 15/03/2026']), day('2026-03-15'));
  assert.equal(latestDate(['31/02/2026', 'call 98-76-543210']), null); // not a real date; not a date at all
});
test('receiptDue: OTP after a day, ticket a week after its date (30 days without one), receipt after 183 days', () => {
  const taken = day('2026-03-01');
  assert.deepEqual(receiptDue(['OTP 1234'], taken), { kind: 'otp', due: day('2026-03-02') });
  assert.deepEqual(receiptDue(['PNR 123', 'Journey 15/03/2026'], taken), { kind: 'ticket', due: day('2026-03-22') });
  assert.deepEqual(receiptDue(['Boarding pass'], taken), { kind: 'ticket', due: day('2026-03-31') });
  assert.deepEqual(receiptDue(['Ticket', 'Valid till 31/12/2099'], taken), { kind: 'ticket', due: day('2026-03-31') }); // > 365 days after: ignored
  assert.deepEqual(receiptDue(['Paid 250'], taken), { kind: 'receipt', due: day('2026-08-31') });
  assert.equal(receiptDue(['Hello'], taken), null);
});

test('screen recordings from iPhone, Samsung and Android count as screenshots', () => {
  for (const f of ['RPReplay_Final1700000000.MP4', 'ScreenRecording_01-02-2026 10-00-00_1.MP4', 'Screen Recording 2026-01-02 at 10.00.00.mov',
    'Screen_Recording_20260102.mp4', 'screen-20260102-100000.mp4']) {
    assert.equal(isScreenshot(asset({ originalFileName: f, type: 'VIDEO' })), true, f);
  }
  assert.equal(isScreenshot(asset({ originalFileName: 'screensaver.jpg' })), false);
  assert.equal(isScreenshot(asset({ originalFileName: 'IMG_screen.jpg' })), false);
});

// ---- accidental shots ----
import { accidentalKind } from '../server/detect.ts';
const S = 300;
const checkerRaw = () => { const b = Buffer.alloc(S * S * 3); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) b.fill(((x / 10 | 0) + (y / 10 | 0)) % 2 ? 255 : 0, (y * S + x) * 3, (y * S + x) * 3 + 3); return b; };
const png = (raw: Buffer) => sharp(raw, { raw: { width: S, height: S, channels: 3 } }).png().toBuffer();
const withCorner = async (c: { r: number; g: number; b: number }) => {
  const patch = await sharp({ create: { width: 100, height: 100, channels: 3, background: c } }).png().toBuffer();
  return sharp(await png(checkerRaw())).composite([{ input: patch, left: 0, top: 0 }]).png().toBuffer();
};
test('accidentalKind: a flat frame only; a blurry skin-coloured corner is not enough (trial run)', async () => {
  const checker = await png(checkerRaw());
  const flat = await sharp({ create: { width: S, height: S, channels: 3, background: { r: 128, g: 120, b: 110 } } }).png().toBuffer();
  assert.equal((await accidentalKind(flat))?.kind, 'flat');
  assert.equal(await accidentalKind(await withCorner({ r: 200, g: 120, b: 90 })), null, 'the finger check flagged portraits and hands holding things');
  assert.equal(await accidentalKind(checker), null);
  assert.equal(await accidentalKind(await withCorner({ r: 60, g: 90, b: 200 })), null, 'a blurry corner that is not skin-coloured');
});

test('latestDate also reads ordinals, month-first, short years after a month name, and year-less dates', () => {
  const taken = day('2026-01-01');
  assert.deepEqual(latestDate(['12th March 2026']), day('2026-03-12'));
  assert.deepEqual(latestDate(['Flight on Mar 20, 2026']), day('2026-03-20'));
  assert.deepEqual(latestDate(['12 Mar 26']), day('2026-03-12'));
  assert.deepEqual(latestDate(['DEP 12MAR2026']), day('2026-03-12'));
  assert.deepEqual(latestDate(['Sat, 14 Mar'], taken), day('2026-03-14'), 'year-less: the next 14 March after the photo');
  assert.deepEqual(latestDate(['Mon, 5 Jan'], day('2026-12-28')), day('2027-01-05'), 'year-less across new year');
  assert.equal(latestDate(['Sat, 14 Mar']), null, 'year-less needs the photo date');
  assert.equal(latestDate(['you may pay 5 more']), null);
});
