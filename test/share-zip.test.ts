import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileName, isZip64, rangeStart, zipFrom, zipNames, zipSize, type Entry } from '../share/zip.ts';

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

const unzipTest = (zip: Buffer) => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-')), path = join(dir, 'x.zip');
  writeFileSync(path, zip);
  execFileSync('unzip', ['-tq', path]);
  return path;
};

test('zip64: past 65,535 files the zip still opens with every file in it, and continues from any byte', async () => {
  const many: Entry[] = Array.from({ length: 70_000 }, (_, i) => ({ id: `f${i}`, name: `IMG_${i}.JPG`, size: i % 7, date: new Date('2026-12-06T18:30:12Z') }));
  assert.ok(isZip64(many) && !isZip64(entries));
  const open = async (e: Entry) => (async function* () { yield Buffer.alloc(e.size, e.id); })();
  const from = async (k: number, crcs = new Map<string, number>()) => {
    const out: Buffer[] = []; for await (const b of zipFrom(many, k, open, crcs)) out.push(b); return Buffer.concat(out);
  };
  const zip = await from(0);
  assert.equal(zip.length, zipSize(many));
  const path = unzipTest(zip);
  const read = execFileSync('python3', ['-I', '-c',
    'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(len(z.infolist()), z.read("IMG_69999.JPG").decode())', path]);
  assert.equal(read.toString().trim(), '70000 f69999');
  for (const k of [1_000_000, zip.length - 98, zip.length - 1]) assert.deepEqual(await from(k), zip.subarray(k), `from ${k}`);
});

test('zip64: only when a plain zip cannot hold it (4 GB, or 65,535 files)', () => {
  const sized = (size: number): Entry[] => [{ id: 'v', name: 'long.MOV', size, date: new Date() }];
  assert.ok(isZip64(sized(2 ** 32)));
  assert.ok(!isZip64(sized(2 ** 32 - 200)));
  assert.equal(zipSize(sized(2 ** 32)), 2 ** 32 + 30 + 20 + 24 + 46 + 28 + 2 * 8 + 56 + 20 + 22);
});

test('fileName: the name Immich gives an original, else the fallback', () => {
  assert.equal(fileName(`inline; filename*=UTF-8''Mom%E2%80%99s%20clip.MOV`, 'x'), 'Mom’s clip.MOV');
  assert.equal(fileName('attachment; filename="IMG_1.JPG"', 'x'), 'IMG_1.JPG');
  assert.equal(fileName(null, 'abc'), 'abc');
  assert.equal(fileName(`inline; filename*=UTF-8''%E0%A4`, 'abc'), 'abc');
});
