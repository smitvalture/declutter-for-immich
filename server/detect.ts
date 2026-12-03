import sharp from 'sharp';
import type { Asset } from './immich.ts';

// Initial thresholds; tuned on the real library in Task 7 (dry run).
export const BLUR_MAX = 2.0; // sharp stats().sharpness below this = blurry (your swipes deleted ~90% of 0.5–2)
export const DARK_MAX = 18; // mean brightness (0–255) below this = dark frame

export function isScreenshot(a: Asset): boolean {
  if (/^(screenshot|screen[ _]?recording|rpreplay|screen-\d{8}-)/i.test(a.originalFileName)) return true; // + iPhone, Samsung, Android recordings
  // PNG with no camera make AND phone-screen proportions (spec: screen-shaped dimensions).
  const w = a.width ?? 0, h = a.height ?? 0;
  const screenShaped = w > 0 && h > 0 && Math.max(w, h) / Math.min(w, h) >= 1.7;
  return a.originalMimeType === 'image/png' && !a.exifInfo?.make && screenShaped;
}

/** Saved from a social app, by file name: Snapchat-123.jpg, FB_IMG_….jpg, Instagram's username_YYYYMMDD_N (no camera). */
export function socialSource(a: Asset): 'Snapchat' | 'Instagram' | 'Facebook' | null {
  const f = a.originalFileName;
  if (/^snapchat-\d+\./i.test(f)) return 'Snapchat';
  if (/^FB_IMG_\d+/i.test(f)) return 'Facebook';
  if (!a.exifInfo?.make && /^(?!(IMG|VID|PXL|SCAN|DSC|PANO|MVIMG|GALAXYAVATAR|SCREENSHOT|WA)_)[a-z][a-z0-9.]*(_[a-z][a-z0-9.]*)*_\d{8}_\d{1,2}\.\w+$/i.test(f)) return 'Instagram';
  return null;
}

/** Made by Google Photos from other photos: name-COLLAGE.jpg, -PHOTO_FRAME, -ANIMATION.gif. */
export const isCollage = (a: Asset): boolean => /[-_](COLLAGE|PHOTO_FRAME|ANIMATION)\.\w+$/i.test(a.originalFileName);

const DOC_MIN_WORDS = 20;
/** A photo of a document: its text (Immich's OCR lines) has at least 20 real words. */
export const isDocumentText = (lines: string[]): boolean =>
  lines.join(' ').split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length >= DOC_MIN_WORDS;

export function isWhatsApp(a: Asset): boolean {
  return /-WA\d+/i.test(a.originalFileName); // not every .gif: Google Photos' -ANIMATION.gif files are family clips
}

// Immich v3 sends milliseconds (number), null for photos; older versions sent "HH:MM:SS.mmm".
export function durationSeconds(d?: number | string | null): number {
  if (typeof d === 'number') return d / 1000;
  const [h = 0, m = 0, s = 0] = (d ?? '').split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

export function isShortVideo(a: Asset, maxSeconds = 3): boolean {
  const secs = durationSeconds(a.duration);
  return a.type === 'VIDEO' && secs > 0 && secs < maxSeconds; // 0 means unknown (metadata failed), not short
}

export async function imageMetrics(buf: Buffer): Promise<{ sharpness: number; brightness: number }> {
  const st = await sharp(buf).stats();
  const means = st.channels.slice(0, 3).map((c) => c.mean);
  return { sharpness: st.sharpness, brightness: means.reduce((x, y) => x + y, 0) / means.length };
}

// ---- v2 project B ----
import type { Face } from './immich.ts';

/** 64-bit difference hash: tiny greyscale thumbnail, each pixel compared with its right neighbour. */
export async function dHash(buf: Buffer): Promise<bigint> {
  const px = await sharp(buf).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let h = 0n;
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) h = (h << 1n) | (px[r * 9 + c] > px[r * 9 + c + 1] ? 1n : 0n);
  return h;
}
export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b, n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

/** "1/30" → 0.0333, "0.5" → 0.5; null when unknown or unparseable. */
export function exposureSeconds(e: string | null | undefined): number | null {
  if (!e) return null;
  const m = e.trim().match(/^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/);
  if (!m) return null;
  return m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1]);
}
/** Blur is only plausible with a slow shutter (≥ 1/60 s) or when the shutter speed is unknown. */
export function slowOrUnknownShutter(a: Asset): boolean {
  const s = exposureSeconds(a.exifInfo?.exposureTime);
  return s === null || s >= 1 / 60 - 1e-9;
}

async function regionSharpness(buf: Buffer, left: number, top: number, width: number, height: number): Promise<number> {
  return (await sharp(buf).extract({ left, top, width: Math.max(8, width), height: Math.max(8, height) }).stats()).sharpness;
}
/** Sharpness of the middle 50% of the picture (the subject), ignoring busy edges. */
export async function centreSharpness(buf: Buffer): Promise<number> {
  const { width = 0, height = 0 } = await sharp(buf).metadata();
  return regionSharpness(buf, Math.floor(width / 4), Math.floor(height / 4), Math.floor(width / 2), Math.floor(height / 2));
}
/** Centre sharpness and brightness from a single decode of the preview (the blur/dark pass measures every photo). */
export async function previewMetrics(buf: Buffer): Promise<{ sharpness: number; brightness: number }> {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } } as const;
  const st = await sharp(data, raw).stats();
  const brightness = st.channels.slice(0, 3).map((c) => c.mean).reduce((x, y) => x + y, 0) / Math.min(3, st.channels.length);
  const w = info.width, h = info.height;
  const centre = await sharp(data, raw).extract({ left: Math.floor(w / 4), top: Math.floor(h / 4), width: Math.max(8, Math.floor(w / 2)), height: Math.max(8, Math.floor(h / 2)) }).stats();
  return { sharpness: centre.sharpness, brightness };
}
/** Sharpest detected face (boxes scaled from the original size to this image); centre when no faces. */
export async function faceSharpness(buf: Buffer, faces: Face[]): Promise<number> {
  if (!faces.length) return centreSharpness(buf);
  const { width = 0, height = 0 } = await sharp(buf).metadata();
  let best = 0;
  for (const f of faces) {
    const sx = width / f.w, sy = height / f.h;
    const left = Math.max(0, Math.floor(f.x1 * sx)), top = Math.max(0, Math.floor(f.y1 * sy));
    const w = Math.min(width - left, Math.ceil((f.x2 - f.x1) * sx)), h = Math.min(height - top, Math.ceil((f.y2 - f.y1) * sy));
    if (w >= 8 && h >= 8) best = Math.max(best, await regionSharpness(buf, left, top, w, h));
  }
  return best || centreSharpness(buf);
}

// Text-bearing junk by kind; the first kind any line matches wins.
export type ReceiptKind = 'otp' | 'ticket' | 'receipt';
const KINDS: [ReceiptKind, RegExp][] = [
  ['otp', /\b(otp|one time password|verification code)\b/i],
  ['ticket', /\b(ticket|boarding pass|pnr|booking)\b/i],
  ['receipt', /\b(invoice|receipt|order id|order no|payment|paid|upi|transaction|txn|paytm|gpay|google pay|phonepe|bhim)\b/i],
];
export const receiptKind = (lines: string[]): ReceiptKind | null => KINDS.find(([, re]) => lines.some((l) => re.test(l)))?.[0] ?? null;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const utcDay = (y: number, m: number, d: number): Date | null => { // null unless it is a real day (31/02 is not)
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t : null;
};
const monthOf = (name: string) => { const n = name.toLowerCase(); return MONTHS.findIndex((f) => n === f || n === f.slice(0, 3)) + 1; }; // 0: not a month
/**
 * Every date written in the text, read day-first (Indian order): 12/03/2026, 12-03-26, 12 Mar 2026, 12th March 2026,
 * 12-Mar-2026, 12MAR2026, 12 Mar 26, Mar 12, 2026, 2026-03-12. A year-less "Sat, 14 Mar" is the first 14 March from a
 * month before the photo on (null without the photo's date).
 */
function datesIn(lines: string[], takenAt?: Date): Date[] {
  const out: (Date | null)[] = [];
  const yearless = (m: number, d: number) => {
    if (!takenAt) return null;
    const from = takenAt.getTime() - 30 * 86400_000, y = takenAt.getUTCFullYear();
    const t = utcDay(y, m, d);
    return t && t.getTime() >= from ? t : utcDay(y + 1, m, d);
  };
  for (const l of lines) {
    for (const m of l.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) out.push(utcDay(+m[1], +m[2], +m[3]));
    for (const m of l.matchAll(/(?<![\d-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?![\d-])/g)) {
      out.push(utcDay(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]));
    }
    // 12 Mar 2026, 12th March 2026, 12-Mar-26, 12MAR2026, Sat 14 Mar
    for (const m of l.matchAll(/(?<![\da-z])(\d{1,2})(?:st|nd|rd|th)?[ .-]?([a-z]{3,9})(?![a-z])\.?(?:[ .,-]*(\d{4}|\d{2})(?!\d))?/gi)) {
      const mon = monthOf(m[2]);
      if (mon) out.push(m[3] ? utcDay(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon, +m[1]) : yearless(mon, +m[1]));
    }
    // Mar 12, 2026
    for (const m of l.matchAll(/(?<![a-z])([a-z]{3,9})(?![a-z])\.? ?(\d{1,2})(?:st|nd|rd|th)?,? +(\d{4})(?!\d)/gi)) {
      const mon = monthOf(m[1]);
      if (mon) out.push(utcDay(+m[3], mon, +m[2]));
    }
  }
  return out.filter((d): d is Date => d !== null);
}
/** The latest date written in the text (UTC midnight), or null. With the photo's date: year-less dates count, and dates over a year after it don't. */
export function latestDate(lines: string[], takenAt?: Date): Date | null {
  const notAfter = takenAt && takenAt.getTime() + 365 * 86400_000;
  const ds = datesIn(lines, takenAt).filter((d) => !notAfter || d.getTime() <= notAfter);
  return ds.length ? new Date(Math.max(...ds.map(Number))) : null;
}

export const OTP_DAYS = 1, TICKET_AFTER_DAYS = 7, TICKET_NO_DATE_DAYS = 30, RECEIPT_DAYS = 183;
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);
/** When an OTP, ticket or receipt has done its job: a ticket a week after the latest date on it (dates over a year past the photo are ignored). */
export function receiptDue(lines: string[], takenAt: Date): { kind: ReceiptKind; due: Date } | null {
  const kind = receiptKind(lines);
  if (!kind) return null;
  if (kind === 'otp') return { kind, due: plusDays(takenAt, OTP_DAYS) };
  if (kind === 'receipt') return { kind, due: plusDays(takenAt, RECEIPT_DAYS) };
  const trip = latestDate(lines, takenAt);
  return { kind, due: trip ? plusDays(trip, TICKET_AFTER_DAYS) : plusDays(takenAt, TICKET_NO_DATE_DAYS) };
}

export function olderThanDays(a: Asset, days: number, now = new Date()): boolean {
  const t = a.localDateTime ? Date.parse(a.localDateTime) : NaN;
  return Number.isFinite(t) && now.getTime() - t > days * 86400_000;
}

/** A flat frame (sky, wall, dark pocket shot): its fingerprint is nearly all 0s or all 1s, so anything matches it. */
export function lowDetail(hash: bigint): boolean {
  let bits = 0;
  for (let h = hash; h; h >>= 1n) bits += Number(h & 1n);
  return bits <= 4 || bits >= 60;
}

/**
 * Bursts: photos sorted by time; each joins the group while it is ≤ windowMs after the previous shot
 * and looks like the group's FIRST shot (comparing with the previous one lets a slow pan drift on forever).
 */
export function burstGroups(items: { id: string; t: number; hash: bigint }[], windowMs = 10_000, maxDist = 10): string[][] {
  const sorted = [...items].sort((a, b) => a.t - b.t);
  const groups: string[][] = [];
  let cur: typeof sorted = [];
  for (const it of sorted) {
    const prev = cur[cur.length - 1];
    if (prev && it.t - prev.t <= windowMs && hamming(cur[0].hash, it.hash) <= maxDist) cur.push(it);
    else { if (cur.length >= 2) groups.push(cur.map((x) => x.id)); cur = [it]; }
  }
  if (cur.length >= 2) groups.push(cur.map((x) => x.id));
  return groups;
}

// ---- accidental shots (finger over the lens; floor, ceiling or pocket) ----
// Placeholders until the trial run on the real library.
export const FLAT_MAX = 1.0; // whole-frame sharpness below this: nothing in the picture
export const FINGER_RATIO = 0.2; // a corner this much blurrier than the centre, and skin-coloured: a finger
const skin = ([r, g, b]: number[]) => r > g && g > b && r - b > 40 && r > 80;
/** A finger in a corner or a frame with nothing in it, with the number that decided it; null for a real photo. */
export async function accidentalKind(buf: Buffer): Promise<{ kind: 'finger' | 'flat'; score: number } | null> {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } } as const;
  const whole = await sharp(data, raw).stats();
  if (whole.sharpness < FLAT_MAX) return { kind: 'flat', score: whole.sharpness };
  const w = Math.max(8, Math.floor(info.width / 3)), h = Math.max(8, Math.floor(info.height / 3));
  const region = async (left: number, top: number) => { // crop to a buffer first: stats() ignores extract()
    const r = await sharp(data, raw).extract({ left, top, width: w, height: h }).raw().toBuffer({ resolveWithObject: true });
    return sharp(r.data, { raw: { width: r.info.width, height: r.info.height, channels: r.info.channels } }).stats();
  };
  const centre = (await region(w, h)).sharpness;
  for (const [left, top] of [[0, 0], [info.width - w, 0], [0, info.height - h], [info.width - w, info.height - h]]) {
    const c = await region(left, top);
    if (c.sharpness < centre * FINGER_RATIO && skin(c.channels.slice(0, 3).map((x) => x.mean))) return { kind: 'finger', score: c.sharpness / centre };
  }
  return null;
}
