// A zip of originals, stored as they are (photos and videos are already compressed), so its size is known before the
// first byte and a download can continue from any byte: phones on mobile data drop and retry. Checksums come after
// each file (bit 3), so nothing is read twice; a continued download reuses the checksums the first one worked out.
import { crc32 } from 'node:zlib';

export type Entry = { id: string; name: string; size: number; date: Date };

const FLAGS = 0x0808; // bit 3: checksum after the data; bit 11: names are UTF-8
const nameOf = (e: Entry) => Buffer.from(e.name);

/** Total bytes. ponytail: no zip64, so the caller keeps this under 4 GB and 65,535 files. */
export const zipSize = (entries: Entry[]) =>
  entries.reduce((n, e) => n + 30 + 16 + 46 + 2 * nameOf(e).length + e.size, 22);

function dos(d: Date) {
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const date = ((Math.max(d.getUTCFullYear(), 1980) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

function local(e: Entry) {
  const name = nameOf(e), b = Buffer.alloc(30), { time, date } = dos(e.date);
  b.writeUInt32LE(0x04034b50, 0); b.writeUInt16LE(20, 4); b.writeUInt16LE(FLAGS, 6); b.writeUInt16LE(0, 8);
  b.writeUInt16LE(time, 10); b.writeUInt16LE(date, 12); b.writeUInt32LE(0, 14);
  b.writeUInt32LE(e.size, 18); b.writeUInt32LE(e.size, 22); b.writeUInt16LE(name.length, 26); b.writeUInt16LE(0, 28);
  return Buffer.concat([b, name]);
}

function after(crc: number, size: number) {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(0x08074b50, 0); b.writeUInt32LE(crc, 4); b.writeUInt32LE(size, 8); b.writeUInt32LE(size, 12);
  return b;
}

function central(e: Entry, crc: number, offset: number) {
  const name = nameOf(e), b = Buffer.alloc(46), { time, date } = dos(e.date);
  b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(20, 4); b.writeUInt16LE(20, 6); b.writeUInt16LE(FLAGS, 8);
  b.writeUInt16LE(0, 10); b.writeUInt16LE(time, 12); b.writeUInt16LE(date, 14); b.writeUInt32LE(crc, 16);
  b.writeUInt32LE(e.size, 20); b.writeUInt32LE(e.size, 24); b.writeUInt16LE(name.length, 28);
  b.writeUInt32LE(offset, 42); // extra, comment, disk and attributes stay 0
  return Buffer.concat([b, name]);
}

function end(count: number, size: number, offset: number) {
  const b = Buffer.alloc(22);
  b.writeUInt32LE(0x06054b50, 0); b.writeUInt16LE(count, 8); b.writeUInt16LE(count, 10);
  b.writeUInt32LE(size, 12); b.writeUInt32LE(offset, 16);
  return b;
}

/**
 * The zip's bytes from `from` on. Files wholly before `from` are skipped when their checksum is in `crcs`
 * (keyed `id:size`), else read for it; the file `from` falls in is read whole and sent from that byte.
 */
export async function* zipFrom(entries: Entry[], from: number, open: (e: Entry) => Promise<AsyncIterable<Uint8Array>>,
  crcs: Map<string, number>): AsyncGenerator<Buffer> {
  let pos = 0;
  const cut = (b: Buffer) => { const start = pos; pos += b.length; return pos <= from ? null : b.subarray(Math.max(0, from - start)); };
  const offsets: number[] = [], sums: number[] = [];
  for (const e of entries) {
    offsets.push(pos);
    const head = cut(local(e)); if (head) yield head;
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
    const tail = cut(after(crc, e.size)); if (tail) yield tail;
  }
  const dirAt = pos;
  for (const [i, e] of entries.entries()) { const b = cut(central(e, sums[i], offsets[i])); if (b) yield b; }
  const last = cut(end(entries.length, pos - dirAt, dirAt)); if (last) yield last;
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
