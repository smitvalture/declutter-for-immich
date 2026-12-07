import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Asset } from '../server/immich.ts';
import { wrappedYear, yearInPhotos, type WrappedPage } from '../server/wrapped.ts';

const TZ = 'Asia/Kolkata';
const a = (id: string, localDateTime: string, o: Partial<Asset> & { model?: string | null; city?: string | null } = {}): Asset => {
  const { model = null, city = null, ...rest } = o;
  return { id, type: 'IMAGE', originalFileName: id, isFavorite: false, isTrashed: false, localDateTime,
    exifInfo: { model, city, fileSizeInByte: 1000 }, ...rest };
};
/** 100 photos on 1–20 May 2026 (5 a day), with no camera model or city. */
const base = (): Asset[] => Array.from({ length: 100 }, (_, i) =>
  a(`b${String(i).padStart(3, '0')}`, `2026-05-${String(1 + Math.floor(i / 5)).padStart(2, '0')}T10:${String(i % 60).padStart(2, '0')}:00.000Z`));
const opts = (o: Partial<Parameters<typeof yearInPhotos>[1]> = {}) =>
  ({ year: 2026, tz: TZ, excluded: () => false, deletions: [], waiting: 0, ...o });
const page = <K extends WrappedPage['kind']>(pages: WrappedPage[], kind: K) =>
  pages.find((p) => p.kind === kind) as Extract<WrappedPage, { kind: K }> | undefined;

test('wrappedYear: 26 Dec to 31 Jan in the server time zone; January looks back at last year', () => {
  assert.equal(wrappedYear(new Date('2026-12-25T23:00:00+05:30'), TZ), null);
  assert.equal(wrappedYear(new Date('2026-12-26T00:00:00+05:30'), TZ), 2026);
  assert.equal(wrappedYear(new Date('2027-01-31T23:00:00+05:30'), TZ), 2026);
  assert.equal(wrappedYear(new Date('2027-02-01T00:00:00+05:30'), TZ), null);
  assert.equal(wrappedYear(new Date('2026-06-01T12:00:00+05:30'), TZ), null);
});

test('yearInPhotos: fewer than 100 items that year gives nothing', () => {
  assert.equal(yearInPhotos(base().slice(1), opts()), null);
  const w = yearInPhotos(base(), opts());
  assert.equal(w?.year, 2026);
  assert.equal(w?.pages[0].kind, 'year');
});

test('yearInPhotos: the year goes by the time on the photo (wall clock), not UTC', () => {
  const w = yearInPhotos([...base(), a('late', '2025-12-31T23:30:00.000Z'), a('early', '2026-01-01T00:10:00.000Z')], opts())!;
  assert.equal(page(w.pages, 'year')?.total, 101);
});

test('yearInPhotos: pages without enough data are skipped; no qualifying photo means no assetId', () => {
  const w = yearInPhotos(base(), opts({ waiting: 3 }))!;
  assert.deepEqual(w.pages.map((p) => p.kind), ['year', 'month', 'day', 'cleanup']);
  assert.ok(w.pages.every((p) => p.assetId === null));
  assert.deepEqual(page(w.pages, 'year'), { kind: 'year', total: 100, videos: 0, bytes: 100_000, assetId: null });
});

test('yearInPhotos: biggest month and busiest day, ties to the earliest', () => {
  const xs = [...Array.from({ length: 60 }, (_, i) => a(`m${i}`, `2026-05-17T09:${String(i).padStart(2, '0')}:00.000Z`)),
    ...Array.from({ length: 40 }, (_, i) => a(`g${i}`, `2026-08-02T09:${String(i).padStart(2, '0')}:00.000Z`)),
    ...Array.from({ length: 40 }, (_, i) => a(`h${i}`, `2026-08-03T09:${String(i).padStart(2, '0')}:00.000Z`))];
  const w = yearInPhotos(xs, opts())!;
  assert.deepEqual(page(w.pages, 'month'), { kind: 'month', month: '2026-08', count: 80, assetId: null });
  assert.deepEqual(page(w.pages, 'day'), { kind: 'day', date: '2026-05-17', count: 60, assetId: null });
  const tie = yearInPhotos(xs.slice(0, 100).concat(Array.from({ length: 60 }, (_, i) => a(`j${i}`, `2026-01-09T09:${String(i).padStart(2, '0')}:00.000Z`))), opts())!;
  assert.equal(page(tie.pages, 'day')?.date, '2026-01-09'); // 60 each: the earlier day
});

test('yearInPhotos: places from the photos with a city; under 20 of them, no page', () => {
  const city = (n: number, name: string) => Array.from({ length: n }, (_, i) => a(`${name}${i}`, '2026-03-01T10:00:00.000Z', { city: name }));
  const w = yearInPhotos([...base().slice(0, 70), ...city(25, 'Surat'), ...city(10, 'Gent'), ...city(3, 'Mumbai')], opts())!;
  assert.deepEqual(page(w.pages, 'places'), { kind: 'places', places: 3, located: 38, assetId: null,
    top: [{ name: 'Surat', count: 25 }, { name: 'Gent', count: 10 }, { name: 'Mumbai', count: 3 }] });
  const few = yearInPhotos([...base(), ...city(19, 'Surat')], opts())!;
  assert.equal(page(few.pages, 'places'), undefined);
});

test('yearInPhotos: cameras as a share of the photos with a model', () => {
  const cam = (n: number, model: string) => Array.from({ length: n }, (_, i) => a(`${model}${i}`, '2026-04-01T10:00:00.000Z', { model }));
  const w = yearInPhotos([...cam(60, 'Galaxy S25 Ultra'), ...cam(30, 'Canon EOS R'), ...base().slice(0, 10)], opts())!;
  const c = page(w.pages, 'cameras')!;
  assert.deepEqual(c.top, [{ name: 'Galaxy S25 Ultra', share: 60 / 90 }, { name: 'Canon EOS R', share: 30 / 90 }]);
  assert.ok(c.assetId?.startsWith('Galaxy S25 Ultra'));
  assert.equal(page(yearInPhotos([...base(), ...cam(19, 'X')], opts())!.pages, 'cameras'), undefined);
});

test('yearInPhotos: the page photo is the middle camera photo by time, skipping excluded ones', () => {
  const day = Array.from({ length: 5 }, (_, i) => a(`d${i}`, `2026-05-03T0${i}:00:00.000Z`, { model: 'Cam' }));
  const xs = [...base(), ...day];
  const w = yearInPhotos(xs, opts())!;
  assert.equal(page(w.pages, 'day')?.date, '2026-05-03');
  assert.equal(page(w.pages, 'day')?.assetId, 'd2');
  assert.equal(page(w.pages, 'year')?.assetId, 'd2');
  const skip = yearInPhotos(xs, opts({ excluded: (id) => id === 'd2' }))!;
  assert.equal(page(skip.pages, 'day')?.assetId, 'd3'); // d0 d1 d3 d4: the middle is index 2
});

test('yearInPhotos: longest video that is not a card; none (or no length) means no page', () => {
  const v = (id: string, ms: number | null) => a(id, '2026-08-02T10:00:00.000Z', { type: 'VIDEO', duration: ms });
  const xs = [...base(), v('v5', 5000), v('v90', 90_000), v('v30', 30_000)];
  assert.deepEqual(page(yearInPhotos(xs, opts())!.pages, 'video'), { kind: 'video', seconds: 90, date: '2026-08-02', assetId: 'v90' });
  assert.equal(page(yearInPhotos(xs, opts({ excluded: (id) => id === 'v90' }))!.pages, 'video')?.assetId, 'v30');
  assert.equal(page(yearInPhotos(xs, opts({ excluded: (id) => id.startsWith('v') }))!.pages, 'video'), undefined);
  assert.equal(page(yearInPhotos([...base(), v('n', null), v('z', 0)], opts())!.pages, 'video'), undefined);
  assert.equal(page(yearInPhotos(xs, opts())!.pages, 'year')?.videos, 3);
});

test('yearInPhotos: cleanup counts deletions in that year, in the server time zone', () => {
  const deletions = [{ at: '2026-03-01T10:00:00Z', sizeBytes: 2e9 }, { at: '2025-12-31T20:00:00Z', sizeBytes: 1e9 },
    { at: '2025-06-01T10:00:00Z', sizeBytes: 5e9 }];
  assert.deepEqual(page(yearInPhotos(base(), opts({ deletions, waiting: 4 }))!.pages, 'cleanup'),
    { kind: 'cleanup', freedBytes: 3e9, deleted: 2, waiting: 4, assetId: null });
  assert.equal(page(yearInPhotos(base(), opts())!.pages, 'cleanup'), undefined);
});
