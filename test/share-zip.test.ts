import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rangeStart, zipFrom, zipNames, zipSize, type Entry } from '../share/zip.ts';

const files: Record<string, Buffer> = {
  a: Buffer.from('first photo '.repeat(5000)),
  b: Buffer.alloc(0),
  c: Buffer.from('a vidéo, in pieces'.repeat(777)),
};
const entries: Entry[] = [
  { id: 'a', name: 'IMG_1.JPG', size: files.a.length, date: new Date('2026-12-06T18:30:12Z') },
  { id: 'b', name: 'empty.txt', size: 0, date: new Date('2026-12-06T18:30:12Z') },
  { id: 'c', name: 'Mom’s clip.MOV', size: files.c.length, date: new Date('2026-12-07T09:01:02Z') },
];
// the file arrives in uneven chunks, as over a network
const open = async (e: Entry) => (async function* () { const f = files[e.id]; for (let i = 0; i < f.length; i += 4093) yield f.subarray(i, i + 4093); })();
const all = async (from: number, crcs = new Map<string, number>(), o = open) => {
  const out: Buffer[] = []; for await (const b of zipFrom(entries, from, o, crcs)) out.push(b); return Buffer.concat(out);
};

test('zipFrom: a valid zip of the originals, exactly zipSize bytes long', async () => {
  const zip = await all(0);
  assert.equal(zip.length, zipSize(entries));
  const dir = mkdtempSync(join(tmpdir(), 'zip-')), path = join(dir, 'x.zip');
  writeFileSync(path, zip);
  execFileSync('unzip', ['-tq', path]); // throws if any checksum or header is wrong
  // what each name holds, read by another zip reader (Python's), names as UTF-8
  const read = (name: string) => execFileSync('python3', ['-I', '-c',
    'import sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))', path, name]);
  assert.deepEqual(read('Mom’s clip.MOV'), files.c);
  assert.deepEqual(read('IMG_1.JPG'), files.a);
});

test('zipFrom: continuing from any byte gives the rest of the same zip, remembered checksums or not', async () => {
  const full = await all(0), warm = new Map<string, number>();
  await all(0, warm);
  for (const k of [1, 29, 30 + 9, 1000, files.a.length + 60, full.length - 100, full.length - 22, full.length - 1, full.length]) {
    assert.deepEqual(await all(k), full.subarray(k), `cold from ${k}`);
    assert.deepEqual(await all(k, warm), full.subarray(k), `warm from ${k}`);
  }
});

test('zipFrom: a file that is not the size Immich said stops the zip instead of sending a broken one', async () => {
  const short = async (e: Entry) => (async function* () { yield files[e.id].subarray(1); })();
  await assert.rejects(all(0, new Map(), short), /size/);
});

test('zipNames: no folders, no two the same', () => {
  assert.deepEqual(zipNames(['IMG_1.JPG', 'IMG_1.JPG', 'a/b\\c.jpg', 'IMG_1.JPG', '']),
    ['IMG_1.JPG', 'IMG_1 (2).JPG', 'a_b_c.jpg', 'IMG_1 (3).JPG', 'file']);
});

test('rangeStart: continue from byte N only for the same zip; anything else starts over', () => {
  const tag = '"z1"';
  assert.equal(rangeStart(undefined, undefined, tag, 100), 0);
  assert.equal(rangeStart('bytes=40-', undefined, tag, 100), 40);
  assert.equal(rangeStart('bytes=40-', tag, tag, 100), 40, 'If-Range: the same zip');
  assert.equal(rangeStart('bytes=40-', '"z2"', tag, 100), 0, 'If-Range: a different zip, so all of it');
  assert.equal(rangeStart('bytes=40-60', undefined, tag, 100), 0, 'a closed range: all of it, which HTTP allows');
  assert.equal(rangeStart('bytes=0-', undefined, tag, 100), 0);
  assert.equal(rangeStart('bytes=100-', undefined, tag, 100), null, 'past the end');
  assert.equal(rangeStart('bytes=x-', undefined, tag, 100), 0);
});
