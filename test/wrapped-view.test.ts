import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtBytes } from '../shared/queue.ts';
import { pageText } from '../shared/wrappedView.ts';

test('pageText: the year in numbers', () => {
  assert.deepEqual(pageText({ kind: 'year', total: 2071, videos: 391, bytes: 46.7e9, assetId: null }, 2026),
    { big: '2,071', label: 'photos and videos in 2026', lines: [`391 videos · ${fmtBytes(46.7e9)}`] });
});

test('pageText: biggest month and busiest day, in English whatever the phone language', () => {
  assert.deepEqual(pageText({ kind: 'month', month: '2026-05', count: 596, assetId: null }, 2026),
    { big: 'May', label: 'your biggest month · 596 photos and videos', lines: [] });
  assert.deepEqual(pageText({ kind: 'day', date: '2026-05-17', count: 60, assetId: null }, 2026),
    { big: 'Sun 17 May', label: 'your busiest day · 60 photos and videos', lines: [] });
});

test('pageText: places and cameras', () => {
  assert.deepEqual(pageText({ kind: 'places', places: 26, located: 685, assetId: null,
    top: [{ name: 'Surat', count: 290 }, { name: 'Ichchhapor', count: 204 }, { name: 'Gent', count: 67 }] }, 2026),
  { big: '26 places', label: 'where you went', lines: ['Surat · 290', 'Ichchhapor · 204', 'Gent · 67', 'from the 685 photos with a location'] });
  assert.deepEqual(pageText({ kind: 'cameras', assetId: null, top: [{ name: 'Galaxy S25 Ultra', share: 0.55 }, { name: 'Canon EOS R', share: 0.19 }] }, 2026),
    { big: 'Galaxy S25 Ultra', label: 'your most-used camera', lines: ['Galaxy S25 Ultra · 55%', 'Canon EOS R · 19%'] });
});

test('pageText: longest video as m:ss or h:mm:ss', () => {
  assert.deepEqual(pageText({ kind: 'video', seconds: 252.4, date: '2026-08-02', assetId: 'v' }, 2026),
    { big: '4:12', label: 'your longest video · Sun 2 Aug', lines: [] });
  assert.equal(pageText({ kind: 'video', seconds: 3723, date: '2026-08-02', assetId: 'v' }, 2026).big, '1:02:03');
});

test('pageText: cleanup, with or without cards waiting, or only waiting', () => {
  const c = (freedBytes: number, deleted: number, waiting: number) => pageText({ kind: 'cleanup', freedBytes, deleted, waiting, assetId: null }, 2026);
  assert.deepEqual(c(2e9, 82, 12), { big: fmtBytes(2e9), label: 'freed with Declutter in 2026', lines: ['82 deleted · 12 cards still waiting'] });
  assert.deepEqual(c(2e9, 82, 0).lines, ['82 deleted']);
  assert.deepEqual(c(0, 0, 12), { big: '12 cards', label: 'waiting for you in Declutter', lines: [] });
});
