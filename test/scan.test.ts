import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanShare, checklist, SCAN_GROUPS, onlyFor, scanRow } from '../shared/scan.ts';

test('the bar fills step by step, and within a step by how far through it is', () => {
  assert.equal(scanShare({ step: 1, steps: 4, label: '', done: 0, total: 0 }), 0);
  assert.equal(scanShare({ step: 3, steps: 4, label: '', done: 50, total: 100 }), 0.625);
  assert.equal(scanShare({ step: 4, steps: 4, label: '', done: 100, total: 100 }), 1);
});

test('the checklist: steps before the current one are done, the current one is running, the rest are waiting', () => {
  const p = { step: 2, steps: 3, label: 'B', done: 5, total: 10, labels: ['A', 'B', 'C'] };
  assert.deepEqual(checklist(p), [{ label: 'A', state: 'done' }, { label: 'B', state: 'now' }, { label: 'C', state: 'todo' }]);
  assert.deepEqual(checklist({ ...p, labels: undefined }), [{ label: 'B', state: 'now' }], 'an older server: just the current step');
});

test('the scan chooser: every group names the categories it scans; all ticked means a full scan', () => {
  assert.ok(SCAN_GROUPS.every((g) => g.label && g.reasons.length));
  const all = SCAN_GROUPS.map((g) => g.key);
  assert.equal(onlyFor(all), undefined, 'everything ticked: the normal full scan');
  assert.deepEqual(onlyFor(['saves', 'dark']), ['social', 'blurry', 'dark_photo', 'dark_video', 'accidental']);
});

test('a scan history row: when, which scan, what it covered, how long, and the outcome', () => {
  const title = (r: string) => ({ collage: 'Collage or frame', burst: 'Burst', screenshot: 'Screenshot' } as Record<string, string>)[r] ?? r;
  const base = { startedAt: '2026-11-28T04:12:00.000Z', finishedAt: '2026-11-28T04:12:18.000Z', trigger: 'manual' as const, only: ['collage'],
    found: 13, added: 13, byReason: { collage: 13 }, skippedBusy: false, error: null };
  const now = new Date('2026-11-28T06:00:00.000Z');
  assert.deepEqual(scanRow(base, title, now), { when: 'Today, 9:42 AM', what: 'Scan now · Collage or frame', outcome: '13 added', detail: '18 s · found 13 · Collage or frame 13' });
  const daily = { ...base, trigger: 'daily' as const, only: null, startedAt: '2026-11-27T22:30:00.000Z', finishedAt: '2026-11-27T22:49:30.000Z', found: 6012, added: 30, byReason: { burst: 20, screenshot: 10 } };
  assert.deepEqual(scanRow(daily, title, now), { when: 'Today, 4:00 AM', what: 'Daily scan · everything', outcome: '30 added', detail: '20 min · found 6,012 · Burst 20, Screenshot 10' });
  assert.equal(scanRow({ ...base, startedAt: '2026-11-26T10:00:00.000Z', finishedAt: '2026-11-26T10:00:05.000Z' }, title, now).when, '26 Nov, 3:30 PM');
  assert.equal(scanRow({ ...base, skippedBusy: true, added: 0, found: 0, byReason: {} }, title, now).outcome, 'Skipped: Immich was busy');
  assert.equal(scanRow({ ...base, error: 'Immich /search failed with HTTP 502', added: 0, found: 0, byReason: {} }, title, now).outcome, 'Stopped by an error');
  assert.equal(scanRow({ ...base, added: 0, found: 0, byReason: {} }, title, now).outcome, 'Nothing new');
});
