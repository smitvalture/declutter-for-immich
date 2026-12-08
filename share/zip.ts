// A zip of originals, stored as they are (photos and videos are already compressed), so its size is known before the
// first byte and a download can continue from any byte: phones on mobile data drop and retry. Checksums come after
// each file (bit 3), so nothing is read twice; a continued download reuses the checksums the first one worked out.
// A plain zip holds 65,535 files and 4 GB; past either, the same layout in zip64 (only then: plain zips open anywhere).
import { crc32 } from 'node:zlib';

export type Entry = { id: string; name: string; size: number; date: Date };

const FLAGS = 0x0808; // bit 3: checksum after the data; bit 11: names are UTF-8
const MAX16 = 0xffff, MAX32 = 0xffffffff; // in a zip64, these say "the real value is in the zip64 field"
const nameOf = (e: Entry) => Buffer.from(e.name);
const plainSize = (entries: Entry[]) => entries.reduce((n, e) => n + 30 + 16 + 46 + 2 * nameOf(e).length + e.size, 22);

/** Zip64 when a plain zip can't say it: 65,535 files or more, or 4 GB or more anywhere in it. */
export const isZip64 = (entries: Entry[]) => entries.length >= MAX16 || plainSize(entries) >= MAX32;

/** Total bytes. */
export const zipSize = (entries: Entry[]) => !isZip64(entries) ? plainSize(entries)
  : entries.reduce((n, e) => n + 30 + 20 + 24 + 46 + 28 + 2 * nameOf(e).length + e.size, 56 + 20 + 22);

function dos(d: Date) {
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const date = ((Math.max(d.getUTCFullYear(), 1980) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

/** A zip64 extra field: its 8-byte values in order. */
function wide(...values: number[]) {
  const b = Buffer.alloc(4 + 8 * values.length);
  b.writeUInt16LE(0x0001, 0); b.writeUInt16LE(8 * values.length, 2);
  values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + 8 * i));
  return b;
}

function local(e: Entry, z64: boolean) {
  const name = nameOf(e), b = Buffer.alloc(30), { time, date } = dos(e.date), size = z64 ? MAX32 : e.size;
  const extra = z64 ? wide(e.size, e.size) : Buffer.alloc(0);
  b.writeUInt32LE(0x04034b50, 0); b.writeUInt16LE(z64 ? 45 : 20, 4); b.writeUInt16LE(FLAGS, 6); b.writeUInt16LE(0, 8);
  b.writeUInt16LE(time, 10); b.writeUInt16LE(date, 12); b.writeUInt32LE(0, 14);
  b.writeUInt32LE(size, 18); b.writeUInt32LE(size, 22); b.writeUInt16LE(name.length, 26); b.writeUInt16LE(extra.length, 28);
  return Buffer.concat([b, name, extra]);
}

function after(crc: number, size: number, z64: boolean) {
  const b = Buffer.alloc(z64 ? 24 : 16);
  b.writeUInt32LE(0x08074b50, 0); b.writeUInt32LE(crc, 4);
  if (z64) { b.writeBigUInt64LE(BigInt(size), 8); b.writeBigUInt64LE(BigInt(size), 16); }
  else { b.writeUInt32LE(size, 8); b.writeUInt32LE(size, 12); }
  return b;
}

function central(e: Entry, crc: number, offset: number, z64: boolean) {
  const name = nameOf(e), b = Buffer.alloc(46), { time, date } = dos(e.date), size = z64 ? MAX32 : e.size;
  const extra = z64 ? wide(e.size, e.size, offset) : Buffer.alloc(0);
  b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(z64 ? 45 : 20, 4); b.writeUInt16LE(z64 ? 45 : 20, 6); b.writeUInt16LE(FLAGS, 8);
  b.writeUInt16LE(0, 10); b.writeUInt16LE(time, 12); b.writeUInt16LE(date, 14); b.writeUInt32LE(crc, 16);
  b.writeUInt32LE(size, 20); b.writeUInt32LE(size, 24); b.writeUInt16LE(name.length, 28); b.writeUInt16LE(extra.length, 30);
  b.writeUInt32LE(z64 ? MAX32 : offset, 42); // comment, disk and attributes stay 0
  return Buffer.concat([b, name, extra]);
}

function end(count: number, size: number, offset: number, z64: boolean) {
  const b = Buffer.alloc(22);
  b.writeUInt32LE(0x06054b50, 0); b.writeUInt16LE(z64 ? MAX16 : count, 8); b.writeUInt16LE(z64 ? MAX16 : count, 10);
  b.writeUInt32LE(z64 ? MAX32 : size, 12); b.writeUInt32LE(z64 ? MAX32 : offset, 16);
  if (!z64) return b;
  const rec = Buffer.alloc(56), loc = Buffer.alloc(20); // the zip64 end record, then where it is
  rec.writeUInt32LE(0x06064b50, 0); rec.writeBigUInt64LE(44n, 4); rec.writeUInt16LE(45, 12); rec.writeUInt16LE(45, 14);
  rec.writeBigUInt64LE(BigInt(count), 24); rec.writeBigUInt64LE(BigInt(count), 32);
  rec.writeBigUInt64LE(BigInt(size), 40); rec.writeBigUInt64LE(BigInt(offset), 48);
  loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(offset + size), 8); loc.writeUInt32LE(1, 16);
  return Buffer.concat([rec, loc, b]);
}

/**
 * The zip's bytes from `from` on. Files wholly before `from` are skipped when their checksum is in `crcs`
 * (keyed `id:size`), else read for it; the file `from` falls in is read whole and sent from that byte.
 */
export async function* zipFrom(entries: Entry[], from: number, open: (e: Entry) => Promise<AsyncIterable<Uint8Array>>,
  crcs: Map<string, number>): AsyncGenerator<Buffer> {
  let pos = 0;
  const z64 = isZip64(entries);
  const cut = (b: Buffer) => { const start = pos; pos += b.length; return pos <= from ? null : b.subarray(Math.max(0, from - start)); };
  const offsets: number[] = [], sums: number[] = [];
  for (const e of entries) {
    offsets.push(pos);
    const head = cut(local(e, z64)); if (head) yield head;
    const key = `${e.id}:${e.size}`;
    let crc = crcs.get(key);
    if (crc !== undefined && pos + e.size <= from) pos += e.size;
    else {
      let n = 0; crc = 0;
      for await (const chunk of await open(e)) {
        const b = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        n += b.length;
        if (n > e.size) throw new Error(`${e.name}: more than its size`);
        crc = crc32(b, crc);
        const out = cut(b); if (out?.length) yield out;
      }
      if (n !== e.size) throw new Error(`${e.name}: ${n} bytes, not its size ${e.size}`);
      crcs.set(key, crc);
    }
    sums.push(crc);
    const tail = cut(after(crc, e.size, z64)); if (tail) yield tail;
  }
  const dirAt = pos;
  for (const [i, e] of entries.entries()) { const b = cut(central(e, sums[i], offsets[i], z64)); if (b) yield b; }
  const last = cut(end(entries.length, pos - dirAt, dirAt, z64)); if (last) yield last;
}

/** File names inside the zip: no folders, and none the same (phones' file systems ignore case). */
export function zipNames(names: string[]) {
  const seen = new Set<string>();
  return names.map((raw) => {
    const name = raw.replace(/[/\\]/g, '_').replace(/\p{Cc}/gu, '') || 'file';
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let out = name;
    for (let n = 2; seen.has(out.toLowerCase()); n++) out = `${stem} (${n})${ext}`;
    seen.add(out.toLowerCase());
    return out;
  });
}

/** Where a download starts: byte N for "bytes=N-" on this same zip (If-Range), else 0 (all of it); null if N is past the end. */
export function rangeStart(range: string | undefined, ifRange: string | undefined, etag: string, total: number) {
  const n = /^bytes=(\d+)-$/.exec(range ?? '')?.[1];
  if (n === undefined || (ifRange && ifRange !== etag)) return 0;
  return Number(n) < total ? Number(n) : null;
}

/** A file's name from Immich's Content-Disposition (`filename*=UTF-8''…`, or a plain `filename="…"`), else `fallback`. */
export function fileName(disposition: string | null, fallback: string) {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '')?.[1];
  if (star) try { return decodeURIComponent(star.trim()); } catch { /* not percent-encoding: try the plain one */ }
  return /filename="?([^";]+)"?/i.exec(disposition ?? '')?.[1]?.trim() || fallback;
}
