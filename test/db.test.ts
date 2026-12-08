import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../server/db.ts';
import { loadConfig, readApiKey } from '../server/config.ts';

const s = (assetId: string, batchDate = '2026-11-24', sizeBytes = 1000) => ({
  assetId, reason: 'blurry' as const, detail: 'Looks blurry', score: 1, groupId: null, sizeBytes, batchDate,
});

test('config defaults', () => {
  assert.deepEqual(loadConfig({}), {
    immichUrl: 'http://immich-server:2283/api', apiKeyFile: '/run/secrets/immich_api_key',
    dbPath: '/data/declutter.db', accountsDb: '/data/accounts.db', port: 4747, dailyCap: 30, tz: 'UTC',
    jellyfinUrl: 'http://host.docker.internal:8096', jellyfinKey: '', immichRoot: '/data/', hostMediaRoot: '', shareHookSecret: '',
  });
  assert.equal(loadConfig({ JELLYFIN_API_KEY: ' k \n' }).jellyfinKey, 'k', 'key trimmed');
});

test('addSuggestions ignores assets already known', () => {
  const st = openStore(':memory:');
  assert.equal(st.addSuggestions([s('a')]), 1);
  assert.equal(st.addSuggestions([s('a')]), 0);
  assert.equal(st.isKnown('a'), true);
  assert.equal(st.isKnown('zzz'), false);
});

test('nextPending returns oldest batch first and only pending', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('new', '2026-11-25'), s('old', '2026-11-20'), s('kept'), s('gone')]);
  st.record('kept', 'keep');
  st.markGone('gone');
  assert.deepEqual(st.nextPending(10).map((x) => x.assetId), ['old', 'new']);
});

test('record is idempotent and tracks freed bytes', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a', '2026-11-24', 4096)]);
  assert.equal(st.record('a', 'delete'), true);
  assert.equal(st.record('a', 'delete'), false);
  assert.deepEqual(st.stats(), { pending: 0, cards: 0, deleted: 1, kept: 0, later: 0, freedBytes: 4096 });
  st.undoLast();
  assert.equal(st.stats().freedBytes, 0);
});

test('undoLast reverses actions newest first, then returns null', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a'), s('b')]);
  st.record('a', 'keep');
  st.record('b', 'delete');
  assert.deepEqual(st.lastAction(), { assetId: 'b', action: 'delete' });
  assert.deepEqual(st.undoLast(), { assetId: 'b', action: 'delete' });
  assert.equal(st.nextPending(10).some((x) => x.assetId === 'b'), true);
  assert.deepEqual(st.undoLast(), { assetId: 'a', action: 'keep' });
  assert.equal(st.undoLast(), null);
  assert.equal(st.stats().pending, 2);
});

test('undo works after reopening the database file', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'declutter-')), 'd.db');
  const st1 = openStore(file);
  st1.addSuggestions([s('a')]);
  st1.record('a', 'delete');
  const st2 = openStore(file);
  assert.deepEqual(st2.undoLast(), { assetId: 'a', action: 'delete' });
  assert.equal(st2.stats().pending, 1);
});

test('scanned assets are remembered without becoming suggestions', () => {
  const st = openStore(':memory:');
  assert.equal(st.isScanned('a'), false);
  st.commitRun([], ['a', 'b']);
  assert.equal(st.isScanned('a'), true);
  assert.equal(st.isKnown('a'), false);
  assert.equal(st.stats().pending, 0);
});

test('commitRun adds suggestions and marks them scanned atomically', () => {
  const st = openStore(':memory:');
  assert.equal(st.commitRun([s('x')], ['x', 'y']), 1);
  assert.equal(st.isKnown('x'), true);
  assert.equal(st.isScanned('y'), true);
});

test('suggestions keep asset type and date; statusOf reports state', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('v'), assetType: 'VIDEO', takenAt: '2019-03-12T10:00:00' }]);
  const [p] = st.nextPending(1);
  assert.equal(p.assetType, 'VIDEO');
  assert.equal(p.takenAt, '2019-03-12T10:00:00');
  assert.equal(st.statusOf('v'), 'pending');
  st.record('v', 'keep');
  assert.equal(st.statusOf('v'), 'kept');
  assert.equal(st.statusOf('nope'), null);
});

test('api key can come from IMMICH_API_KEY instead of a file', () => {
  assert.equal(readApiKey({ IMMICH_API_KEY: ' abc \n' }, '/nonexistent'), 'abc');
  assert.throws(() => readApiKey({}, '/nonexistent'));
});

test('stats count cards (a duplicate group is one card) (minor 7)', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('a'), groupId: 'g' }, { ...s('b'), groupId: 'g' }, s('c')]);
  assert.equal(st.stats().pending, 3);
  assert.equal(st.stats().cards, 2);
});

test('lastDecided returns the latest undoable decision with its whole group (minor 6)', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('a'), groupId: 'g' }, { ...s('b'), groupId: 'g' }, s('c')]);
  st.record('c', 'keep');
  st.record('a', 'delete');
  st.record('b', 'delete');
  assert.deepEqual(st.lastDecided(), { action: 'delete', assetIds: ['a', 'b'], suggestion: st.lastDecided()!.suggestion });
  assert.equal(st.lastDecided()!.suggestion.assetId, 'a');
  st.undoAssets(['a', 'b']);
  assert.deepEqual(st.lastDecided()!.assetIds, ['c']);
});

// ---- v2 project A ----
const H = 3600_000;

test('later hides a card for 72 hours, then it is pending again', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a'), s('b')]);
  const t0 = new Date('2026-11-24T10:00:00Z');
  assert.equal(st.record('a', 'later', t0), true);
  assert.deepEqual(st.nextPending(10, { now: new Date(t0.getTime() + 71 * H) }).map((x) => x.assetId), ['b']);
  assert.equal(st.stats(new Date(t0.getTime() + 71 * H)).later, 1);
  assert.deepEqual(st.nextPending(10, { now: new Date(t0.getTime() + 73 * H) }).map((x) => x.assetId), ['a', 'b']);
  assert.equal(st.statusOf('a'), 'pending');
});

test('undo of later puts the card straight back', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a')]);
  st.record('a', 'later');
  st.undoAssets(['a']);
  assert.equal(st.statusOf('a'), 'pending');
  assert.deepEqual(st.nextPending(10).map((x) => x.assetId), ['a']);
});

test('categories count cards per reason (group = 1), skipping empty ones', () => {
  const st = openStore(':memory:');
  st.addSuggestions([
    { ...s('d1'), reason: 'duplicate', groupId: 'g' }, { ...s('d2'), reason: 'duplicate', groupId: 'g' },
    s('b1'), s('b2'), { ...s('x'), reason: 'screenshot' },
  ]);
  st.record('x', 'keep');
  assert.deepEqual(st.categories(), [{ reason: 'blurry', cards: 2 }, { reason: 'duplicate', cards: 1 }]);
});

test('nextPending can filter by reason', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('b'), { ...s('w'), reason: 'whatsapp' }]);
  assert.deepEqual(st.nextPending(10, { reason: 'whatsapp' }).map((x) => x.assetId), ['w']);
});

test('recordBatch deletes and keeps in one go, ignoring non-pending', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a'), s('b'), s('c')]);
  st.record('c', 'keep');
  assert.deepEqual(st.recordBatch(['a', 'c'], ['b']).sort(), ['a', 'b']);
  assert.equal(st.statusOf('a'), 'deleted');
  assert.equal(st.statusOf('b'), 'kept');
  assert.equal(st.statusOf('c'), 'kept');
});

test('recentDeleted lists deletions newest first, max 50', () => {
  const st = openStore(':memory:');
  st.addSuggestions(Array.from({ length: 55 }, (_, i) => s(`a${i}`)));
  for (let i = 0; i < 55; i++) st.record(`a${i}`, 'delete');
  const r = st.recentDeleted();
  assert.equal(r.length, 50);
  assert.equal(r[0].assetId, 'a54');
  assert.equal(r[0].reason, 'blurry');
  assert.equal(r[0].sizeBytes, 1000);
});

test('setDetails stores camera and place', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('a'), camera: 'samsung SM-S938B', place: null }]);
  assert.equal(st.nextPending(1)[0].camera, 'samsung SM-S938B');
  st.setDetails('a', { camera: 'Pixel 9', place: 'Pune, India' });
  const [p] = st.nextPending(1);
  assert.deepEqual([p.camera, p.place], ['Pixel 9', 'Pune, India']);
});

test('an existing v1 database gains the new columns without losing data', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'declutter-')), 'v1.db');
  const { DatabaseSync } = require('node:sqlite');
  const v1 = new DatabaseSync(file);
  v1.exec(`CREATE TABLE suggestion (asset_id TEXT PRIMARY KEY, reason TEXT NOT NULL, detail TEXT NOT NULL, score REAL NOT NULL,
    group_id TEXT, size_bytes INTEGER NOT NULL DEFAULT 0, batch_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    added_seq INTEGER NOT NULL, asset_type TEXT NOT NULL DEFAULT 'IMAGE', taken_at TEXT NOT NULL DEFAULT '', keep_ids TEXT NOT NULL DEFAULT '[]');
    INSERT INTO suggestion (asset_id, reason, detail, score, batch_date, added_seq) VALUES ('old', 'blurry', 'Looks blurry', 1, '2026-11-24', 1);`);
  v1.close();
  const st = openStore(file);
  const [p] = st.nextPending(1);
  assert.equal(p.assetId, 'old');
  assert.equal(p.camera, null);
  st.record('old', 'later');
  assert.equal(st.statusOf('old'), 'later');
});

// ---- v2 project B ----
test('best flag and duration round-trip', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('a'), groupId: 'burst:a', best: true }, { ...s('b'), groupId: 'burst:a' }]);
  const [a, b] = st.nextPending(10);
  assert.deepEqual([a.best, b.best], [true, false]);
  st.setDuration('a', 61000);
  assert.equal(st.nextPending(1)[0].duration, 61000);
});

test('pass scan records are independent of the v1 scan record', () => {
  const st = openStore(':memory:');
  st.commitRun([], ['x'], [{ assetId: 'y', pass: 'burst' }]);
  assert.equal(st.isScanned('x'), true);
  assert.equal(st.isScannedFor('x', 'burst'), false);
  assert.equal(st.isScannedFor('y', 'burst'), true);
  assert.equal(st.isScannedFor('y', 'big_video'), false);
});

test('thresholds can be set and cleared', () => {
  const st = openStore(':memory:');
  assert.deepEqual(st.thresholds(), {});
  st.setThreshold('blurry', 1.2);
  assert.deepEqual(st.thresholds(), { blurry: 1.2 });
  st.clearThreshold('blurry');
  assert.deepEqual(st.thresholds(), {});
});

test('decisionsFor gives each asset its latest live decision with its score', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('a'), score: 0.5 }, { ...s('b'), score: 1.5 }, { ...s('c'), score: 2 }, { ...s('w'), reason: 'whatsapp' }]);
  st.record('a', 'delete');
  st.record('b', 'keep');
  st.record('c', 'delete');
  st.undoAssets(['c']);
  st.record('c', 'later');
  st.record('w', 'delete');
  assert.deepEqual(st.decisionsFor('blurry'), [{ score: 0.5, action: 'delete' }, { score: 1.5, action: 'keep' }]);
});

test('relabel only changes pending suggestions', () => {
  const st = openStore(':memory:');
  st.addSuggestions([{ ...s('p'), reason: 'screenshot' }, { ...s('k'), reason: 'screenshot' }]);
  st.record('k', 'keep');
  st.relabel('p', 'old_receipt', 'Old receipt');
  st.relabel('k', 'old_receipt', 'Old receipt');
  assert.deepEqual(st.nextPending(10).map((x) => x.reason), ['old_receipt']);
  assert.equal(st.categories()[0].reason, 'old_receipt');
});

// ---- v2 project C ----
test('deletions: live deletes only; vanished-before-deciding items never count', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a', 'd', 10), s('b', 'd', 20), s('c', 'd', 30)]);
  st.record('a', 'delete', new Date('2026-11-20T10:00:00Z'));
  st.record('b', 'delete');
  st.undoAssets(['b']); // undone: not freed
  st.markGone('c'); // vanished from Immich before any decision
  assert.deepEqual(st.deletions(), [{ at: '2026-11-20T10:00:00.000Z', sizeBytes: 10 }]);
});

test('reasonCounts skips items that vanished from Immich', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a'), s('b'), { ...s('c'), reason: 'screenshot' as any }]);
  st.markGone('b');
  assert.deepEqual(st.reasonCounts(), [{ reason: 'blurry', suggestions: 1 }, { reason: 'screenshot', suggestions: 1 }]);
});

test('resetting a threshold forgets the decisions made before it', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('a'), s('b')]);
  st.setThreshold('blurry', 1.2);
  st.record('a', 'keep', new Date('2026-11-20T10:00:00Z'));
  st.resetThreshold('blurry', new Date('2026-11-21T10:00:00Z'));
  assert.equal(st.thresholds().blurry, undefined);
  assert.deepEqual(st.decisionsFor('blurry'), []);
  st.record('b', 'delete', new Date('2026-11-22T10:00:00Z'));
  assert.deepEqual(st.decisionsFor('blurry'), [{ score: 1, action: 'delete' }]);
});

test('newCardsAfter counts pending cards added later, a burst once', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('old', 'd', 5)]);
  const seq = st.maxSeq();
  st.addSuggestions([
    { ...s('b1', 'd', 100), reason: 'burst' as any, groupId: 'burst:b1' }, { ...s('b2', 'd', 200), reason: 'burst' as any, groupId: 'burst:b1' },
    s('x', 'd', 50), s('y', 'd', 70),
  ]);
  st.record('y', 'keep');
  assert.deepEqual(st.newCardsAfter(seq), { cards: 2, bytes: 350 });
  assert.deepEqual(st.newCardsAfter(st.maxSeq()), { cards: 0, bytes: 0 });
});

test('meta and push subscriptions round-trip', () => {
  const st = openStore(':memory:');
  assert.equal(st.getMeta('k'), null);
  st.setMeta('k', 'v1'); st.setMeta('k', 'v2');
  assert.equal(st.getMeta('k'), 'v2');
  const sub = (auth: string) => ({ endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth } });
  st.addSub(sub('1')); st.addSub(sub('2')); // the same browser subscribing again replaces it
  assert.deepEqual(st.subs(), [sub('2')]);
  st.removeSub('https://push.example/abc');
  assert.deepEqual(st.subs(), []);
});

test('B2: learning can start from a given card number (a detector changed its scale); history keeps everything', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('old')]);            // flagged with the old scale
  st.addSuggestions([s('new')]);            // flagged with the new one
  st.record('old', 'keep', new Date('2026-11-24T05:00:00Z'));
  st.record('new', 'delete', new Date('2026-11-24T06:00:00Z'));
  st.learnFrom('blurry', st.maxSeq());       // only cards numbered from the newest on
  assert.deepEqual(st.decisionsFor('blurry'), [{ score: 1, action: 'delete' }]);
  assert.equal(st.decisionsFor('blurry', { all: true }).length, 2);
});

test('New cards come first in the queue, before older clutter', () => {
  const st = openStore(':memory:');
  st.addSuggestions([s('old', '2026-11-20'), { ...s('fresh', '2026-11-26'), reason: 'new' as const }]);
  assert.deepEqual(st.nextPending(10).map((x) => x.assetId), ['fresh', 'old']);
});

test('scan history: newest first, every detail kept, at most 50', () => {
  const st = openStore(':memory:');
  const e = (i: number) => ({ startedAt: `2026-11-28T03:${String(i % 60).padStart(2, '0')}:00.000Z`, finishedAt: '2026-11-28T03:59:00.000Z', trigger: 'manual' as const,
    only: i === 51 ? ['collage'] : null, found: 40, added: 13, byReason: { collage: 13 }, skippedBusy: false, error: null });
  for (let i = 0; i < 52; i++) st.logScan(e(i));
  const got = st.scans(100);
  assert.equal(got.length, 50);
  assert.deepEqual(got[0], { ...e(51), only: ['collage'] });
  assert.equal(got[1].only, null);
});

test('shot scores remember the closed-eyes count, keeping hash and sharpness', () => {
  const st = openStore(':memory:');
  st.saveShotScore('a', { hash: 7n, best: 4.5 });
  st.saveShotScore('a', { closed: 2 });
  assert.deepEqual(st.shotScore('a'), { hash: 7n, best: 4.5, closed: 2 });
  st.saveShotScore('a', { best: 5 });
  assert.equal(st.shotScore('a')?.closed, 2);
});

test('an old shot_score table gains closed, and its whole-frame sharpness is cleared once', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'declutter-')), 'old.db');
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE shot_score (asset_id TEXT PRIMARY KEY, hash TEXT, best REAL); INSERT INTO shot_score VALUES ('a', '5', 3.2)");
  old.close();
  const st = openStore(file);
  assert.deepEqual(st.shotScore('a'), { hash: 5n, best: null, closed: null });
  st.saveShotScore('a', { best: 1.5 });
  assert.equal(openStore(file).shotScore('a')?.best, 1.5, 'reopening keeps the new score');
});
