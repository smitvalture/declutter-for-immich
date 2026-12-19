import { randomUUID } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { UploadGroup } from '../shared/share-uploads.ts';

export type Reason = 'duplicate' | 'screenshot' | 'whatsapp' | 'meme' | 'blurry' | 'short_video' | 'dark_video'
  | 'burst' | 'big_video' | 'old_receipt' | 'new' | 'social' | 'collage' | 'dark_photo' | 'document' | 'accidental';
export type Pass = 'burst' | 'big_video' | 'old_receipt' | 'apps' | 'dark_photo' | 'document' | 'accidental'; // apps: app saves + collages
export type Status = 'pending' | 'deleted' | 'kept' | 'gone' | 'later' | 'purged'; // purged: deleted, then emptied from the bin
export type Action = 'delete' | 'keep' | 'later';
const LATER_MS = 72 * 3600_000; // "decide later" hides a card for 3 days

export type Suggestion = {
  assetId: string;
  reason: Reason;
  detail: string;
  score: number;
  groupId: string | null;
  sizeBytes: number;
  batchDate: string;
  assetType: string; // 'IMAGE' | 'VIDEO'
  takenAt: string; // Immich localDateTime, '' if unknown
  keepIds: string[]; // duplicates: the copies Immich keeps (shown on the card)
  status: Status;
  laterUntil: string | null;
  camera: string | null;
  place: string | null;
  best: boolean; // burst: the sharpest shot, pre-marked to keep
  duration: number | null; // videos, ms
  inAlbum: boolean; // burst: this shot is in an Immich album, so it starts as keep
};
export type NewSuggestion = Omit<Suggestion, 'status' | 'assetType' | 'takenAt' | 'keepIds' | 'laterUntil' | 'camera' | 'place' | 'best' | 'duration' | 'inAlbum'> &
  { assetType?: string; takenAt?: string; keepIds?: string[]; camera?: string | null; place?: string | null; best?: boolean; duration?: number | null; inAlbum?: boolean };
export type LoggedAction = { assetId: string; action: Action };
/** One scan, for the history on the Progress page. */
export type ScanLog = { startedAt: string; finishedAt: string; trigger: 'daily' | 'manual'; only: string[] | null; found: number; added: number;
  byReason: Record<string, number>; skippedBusy: boolean; error: string | null };
const SCAN_LOG_KEEP = 50;
export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };

export type Store = ReturnType<typeof openStore>;

const STATUS_FOR: Record<Action, Status> = { delete: 'deleted', keep: 'kept', later: 'later' };

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  // Prepared statements are cached by their SQL: the hot paths (scans, the queue) run the same few thousands of times (B11).
  const prepared = new Map<string, StatementSync>();
  const sql = (text: string): StatementSync => {
    let st = prepared.get(text);
    if (!st) { st = db.prepare(text); prepared.set(text, st); }
    return st;
  };
  db.exec(`
    CREATE TABLE IF NOT EXISTS suggestion (
      asset_id TEXT PRIMARY KEY, reason TEXT NOT NULL, detail TEXT NOT NULL, score REAL NOT NULL,
      group_id TEXT, size_bytes INTEGER NOT NULL DEFAULT 0, batch_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', added_seq INTEGER NOT NULL,
      asset_type TEXT NOT NULL DEFAULT 'IMAGE', taken_at TEXT NOT NULL DEFAULT '',
      keep_ids TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS scanned (asset_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS scanned_pass (asset_id TEXT NOT NULL, pass TEXT NOT NULL, PRIMARY KEY (asset_id, pass));
    CREATE TABLE IF NOT EXISTS threshold (reason TEXT PRIMARY KEY, value REAL NOT NULL, learned_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS threshold_reset (reason TEXT PRIMARY KEY, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS scan_log (id INTEGER PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shot_score (asset_id TEXT PRIMARY KEY, hash TEXT, best REAL, closed INTEGER);
    CREATE TABLE IF NOT EXISTS push_sub (endpoint TEXT PRIMARY KEY, json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS share_upload (
      seq INTEGER PRIMARY KEY, asset_id TEXT NOT NULL UNIQUE, album_name TEXT NOT NULL, uploader TEXT NOT NULL,
      video INTEGER NOT NULL, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS action_log (
      id INTEGER PRIMARY KEY, asset_id TEXT NOT NULL, action TEXT NOT NULL,
      at TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0
    );`);
  // v2 columns, added in place so an existing (live) database keeps its data.
  const cols = new Set(sql('PRAGMA table_info(suggestion)').all().map((c: any) => c.name));
  for (const [name, type] of [['later_until', 'TEXT'], ['camera', 'TEXT'], ['place', 'TEXT'], ['best', 'INTEGER NOT NULL DEFAULT 0'], ['duration', 'INTEGER'], ['in_album', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!cols.has(name)) db.exec(`ALTER TABLE suggestion ADD COLUMN ${name} ${type}`);
  }
  // Decisions made together (a burst, a grid page) share a batch id, so undo after a reload covers all of them.
  if (!sql('PRAGMA table_info(action_log)').all().some((c: any) => c.name === 'batch_id')) db.exec('ALTER TABLE action_log ADD COLUMN batch_id TEXT');
  // Burst sharpness used to measure the whole frame; clear it once so it's recomputed on the face scale.
  if (!sql('PRAGMA table_info(shot_score)').all().some((c: any) => c.name === 'closed')) db.exec('ALTER TABLE shot_score ADD COLUMN closed INTEGER; UPDATE shot_score SET best = NULL');
  /** Later cards whose 3 days have passed become pending again. */
  const wake = (now = new Date()) => sql(`UPDATE suggestion SET status = 'pending', later_until = NULL
    WHERE status = 'later' AND later_until <= ?`).run(now.toISOString());

  const row = (r: any): Suggestion => ({
    assetId: r.asset_id, reason: r.reason, detail: r.detail, score: r.score, groupId: r.group_id,
    sizeBytes: r.size_bytes, batchDate: r.batch_date, assetType: r.asset_type, takenAt: r.taken_at, keepIds: JSON.parse(r.keep_ids), status: r.status,
    laterUntil: r.later_until ?? null, camera: r.camera ?? null, place: r.place ?? null,
    best: r.best === 1, duration: r.duration ?? null, inAlbum: r.in_album === 1,
  });
  const lastLog = sql('SELECT id, asset_id, action FROM action_log WHERE undone = 0 ORDER BY id DESC LIMIT 1');

  const insSuggestion = sql(`INSERT OR IGNORE INTO suggestion
    (asset_id, reason, detail, score, group_id, size_bytes, batch_date, asset_type, taken_at, keep_ids, camera, place, best, duration, in_album, added_seq)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(added_seq), 0) + 1 FROM suggestion))`);
  const insScanned = sql('INSERT OR IGNORE INTO scanned (asset_id) VALUES (?)');

  function inTransaction<T>(fn: () => T): T {
    db.exec('BEGIN');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  const insertAll = (items: NewSuggestion[]) => items.reduce((n, s) =>
    n + Number(insSuggestion.run(s.assetId, s.reason, s.detail, s.score, s.groupId, s.sizeBytes, s.batchDate, s.assetType ?? 'IMAGE', s.takenAt ?? '', JSON.stringify(s.keepIds ?? []), s.camera ?? null, s.place ?? null, s.best ? 1 : 0, s.duration ?? null, s.inAlbum ? 1 : 0).changes), 0);
  const insPass = sql('INSERT OR IGNORE INTO scanned_pass (asset_id, pass) VALUES (?, ?)');
  const record = (assetId: string, action: Action, now = new Date(), batch: string | null = null): boolean => {
    const res = sql(`UPDATE suggestion SET status = ?, later_until = ? WHERE asset_id = ? AND status = 'pending'`)
      .run(STATUS_FOR[action], action === 'later' ? new Date(now.getTime() + LATER_MS).toISOString() : null, assetId);
    if (Number(res.changes) === 0) return false;
    sql('INSERT INTO action_log (asset_id, action, at, batch_id) VALUES (?, ?, ?, ?)').run(assetId, action, now.toISOString(), batch);
    return true;
  };

  return {
    addSuggestions: (items: NewSuggestion[]): number => inTransaction(() => insertAll(items)),
    /** Write one flagging run: new suggestions plus every asset it evaluated, all or nothing. */
    // picks: [burst group, its new best shot] for bursts already waiting.
    commitRun: (items: NewSuggestion[], scannedIds: string[], passScans: { assetId: string; pass: Pass }[] = [], picks: [string, string][] = []): number => inTransaction(() => {
      for (const id of scannedIds) insScanned.run(id);
      for (const p of passScans) insPass.run(p.assetId, p.pass);
      for (const [groupId, assetId] of picks) sql(`UPDATE suggestion SET best = (asset_id = ?) WHERE group_id = ? AND reason = 'burst' AND status = 'pending'`).run(assetId, groupId);
      return insertAll(items);
    }),
    /** Burst shots still waiting for a decision, by group, in the order they were taken. */
    pendingBursts(): Map<string, string[]> {
      const m = new Map<string, string[]>();
      for (const r of sql(`SELECT group_id, asset_id FROM suggestion WHERE reason = 'burst' AND status = 'pending' AND group_id IS NOT NULL
        ORDER BY taken_at, asset_id`).all() as any[]) m.set(r.group_id, [...(m.get(r.group_id) ?? []), r.asset_id]);
      return m;
    },
    /** v2 passes keep their own record, so assets v1 already scanned are still checked once by each new pass. */
    isScannedFor(assetId: string, pass: Pass): boolean {
      return sql('SELECT 1 FROM scanned_pass WHERE asset_id = ? AND pass = ?').get(assetId, pass) !== undefined;
    },
    /** Burst scores already worked out (fingerprint, sharpest-shot score), so a scan needn't ask Immich again. */
    shotScore(assetId: string): { hash: bigint | null; best: number | null; closed: number | null } | undefined {
      const r: any = sql('SELECT hash, best, closed FROM shot_score WHERE asset_id = ?').get(assetId);
      return r && { hash: r.hash === null ? null : BigInt(r.hash), best: r.best, closed: r.closed };
    },
    saveShotScore(assetId: string, s: { hash?: bigint; best?: number; closed?: number }): void {
      sql(`INSERT INTO shot_score (asset_id, hash, best, closed) VALUES (?, ?, ?, ?)
        ON CONFLICT(asset_id) DO UPDATE SET hash = COALESCE(excluded.hash, hash), best = COALESCE(excluded.best, best), closed = COALESCE(excluded.closed, closed)`)
        .run(assetId, s.hash === undefined ? null : s.hash.toString(), s.best ?? null, s.closed ?? null);
    },
    thresholds(): Record<string, number> {
      return Object.fromEntries(sql('SELECT reason, value FROM threshold').all().map((r: any) => [r.reason, r.value]));
    },
    setThreshold(reason: string, value: number): void {
      sql(`INSERT INTO threshold (reason, value, learned_at) VALUES (?, ?, ?)
        ON CONFLICT(reason) DO UPDATE SET value = excluded.value, learned_at = excluded.learned_at`).run(reason, value, new Date().toISOString());
    },
    clearThreshold(reason: string): void {
      sql('DELETE FROM threshold WHERE reason = ?').run(reason);
    },
    /** Back to the default cut-off; swipes made before now no longer count for learning. */
    resetThreshold(reason: string, now = new Date()): void {
      inTransaction(() => {
        sql('DELETE FROM threshold WHERE reason = ?').run(reason);
        sql(`INSERT INTO threshold_reset (reason, at) VALUES (?, ?) ON CONFLICT(reason) DO UPDATE SET at = excluded.at`).run(reason, now.toISOString());
      });
    },
    /** Every live deletion with when it happened (progress chart). */
    deletions(): { at: string; sizeBytes: number }[] {
      return sql(`SELECT l.at, s.size_bytes FROM suggestion s
        JOIN action_log l ON l.id = (SELECT MAX(id) FROM action_log WHERE asset_id = s.asset_id)
        WHERE s.status IN ('deleted', 'purged') ORDER BY l.id`).all().map((r: any) => ({ at: r.at, sizeBytes: r.size_bytes }));
    },
    reasonCounts(): { reason: string; suggestions: number }[] {
      return sql(`SELECT reason, COUNT(*) AS n FROM suggestion WHERE status != 'gone' GROUP BY reason ORDER BY n DESC, reason`).all()
        .map((r: any) => ({ reason: r.reason, suggestions: r.n }));
    },
    maxSeq(): number {
      return (sql('SELECT COALESCE(MAX(added_seq), 0) AS m FROM suggestion').get() as any).m;
    },
    /** Pending cards added after `seq` (a group counts once), and their size. */
    newCardsAfter(seq: number): { cards: number; bytes: number } {
      const r: any = sql(`SELECT COUNT(DISTINCT COALESCE(group_id, 'asset:' || asset_id)) AS cards, COALESCE(SUM(size_bytes), 0) AS bytes
        FROM suggestion WHERE status = 'pending' AND added_seq > ?`).get(seq);
      return { cards: r.cards, bytes: r.bytes };
    },
    /** A photo family added through a share (checked with Immich first); false if it was already here. */
    addShareUpload(u: { assetId: string; albumName: string; uploader: string; video: boolean; at: string }): boolean {
      return sql('INSERT OR IGNORE INTO share_upload (asset_id, album_name, uploader, video, at) VALUES (?, ?, ?, ?, ?)')
        .run(u.assetId, u.albumName, u.uploader, u.video ? 1 : 0, u.at).changes > 0;
    },
    /** Uploads after `seq`, one group per album and sender, and the last one's seq (the app's mark for next time). */
    shareUploadsAfter(seq: number): { groups: UploadGroup[]; upTo: number } {
      const upTo = (sql('SELECT COALESCE(MAX(seq), 0) AS m FROM share_upload').get() as any).m;
      const groups = sql(`SELECT album_name, uploader, SUM(1 - video) AS photos, SUM(video) AS videos FROM share_upload
        WHERE seq > ? AND seq <= ? GROUP BY album_name, uploader ORDER BY MIN(seq)`).all(seq, upTo)
        .map((r: any) => ({ albumName: r.album_name, uploader: r.uploader, photos: r.photos, videos: r.videos }));
      return { groups, upTo };
    },
    getMeta(key: string): string | null {
      const r: any = sql('SELECT value FROM meta WHERE key = ?').get(key);
      return r ? r.value : null;
    },
    setMeta(key: string, value: string): void {
      sql('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    },
    addSub(sub: PushSub): void {
      sql(`INSERT INTO push_sub (endpoint, json, created_at) VALUES (?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET json = excluded.json`).run(sub.endpoint, JSON.stringify(sub), new Date().toISOString());
    },
    removeSub(endpoint: string): void {
      sql('DELETE FROM push_sub WHERE endpoint = ?').run(endpoint);
    },
    subs(): PushSub[] {
      return sql('SELECT json FROM push_sub ORDER BY created_at').all().map((r: any) => JSON.parse(r.json));
    },
    /**
     * Live keep/delete decisions for a reason, with the score it was flagged at (for learning).
     * One per card: a group (burst) counts as "delete" if any of its shots went, since keeping the best is accepting it.
     * Learning counts only decisions after the reason's last Reset; `{ all: true }` counts every one (history).
     */
    decisionsFor(reason: string, { all = false } = {}): { score: number; action: 'delete' | 'keep' }[] {
      const cards = new Map<string, { score: number; action: 'delete' | 'keep' }>();
      for (const r of sql(`SELECT s.asset_id, s.group_id, s.score, l.action FROM suggestion s
        JOIN action_log l ON l.id = (SELECT MAX(id) FROM action_log WHERE asset_id = s.asset_id)
        WHERE s.reason = ? AND l.undone = 0 AND l.action IN ('delete', 'keep')
          AND (? OR (l.at > COALESCE((SELECT at FROM threshold_reset WHERE reason = s.reason), '')
                     AND s.added_seq >= COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'learn_from_seq:' || s.reason), 0)))
          ORDER BY l.id`).all(reason, all ? 1 : 0) as any[]) {
        const key = r.group_id ?? `asset:${r.asset_id}`, c = cards.get(key);
        if (!c) cards.set(key, { score: r.score, action: r.action });
        else if (r.action === 'delete') c.action = 'delete';
      }
      return [...cards.values()];
    },
    /** Members of a group already kept (a burst whose shot was restored later still has a shot that stays). */
    keptIn(groupId: string): string[] {
      return (sql(`SELECT asset_id FROM suggestion WHERE group_id = ? AND status = 'kept' ORDER BY added_seq`).all(groupId) as any[]).map((r) => r.asset_id);
    },
    /** Learning for `reason` uses only cards numbered `seq` or later (its detector changed scale); history keeps all. */
    learnFrom(reason: string, seq: number): void {
      sql(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(`learn_from_seq:${reason}`, String(seq));
    },
    /** Change a waiting (pending or snoozed) suggestion's reason (optionally only if it currently has reason `from`). */
    relabel(assetId: string, reason: Reason, detail: string, from?: Reason): void {
      sql(`UPDATE suggestion SET reason = ?, detail = ? WHERE asset_id = ? AND status IN ('pending', 'later') AND (? IS NULL OR reason = ?)`)
        .run(reason, detail, assetId, from ?? null, from ?? null);
    },
    setDuration(assetId: string, ms: number): void {
      sql('UPDATE suggestion SET duration = ? WHERE asset_id = ?').run(ms, assetId);
    },
    statusOf(assetId: string): Status | null {
      const r: any = sql('SELECT status FROM suggestion WHERE asset_id = ?').get(assetId);
      return r ? r.status : null;
    },
    isScanned(assetId: string): boolean {
      return sql('SELECT 1 FROM scanned WHERE asset_id = ?').get(assetId) !== undefined;
    },
    isKnown(assetId: string): boolean {
      return sql('SELECT 1 FROM suggestion WHERE asset_id = ?').get(assetId) !== undefined;
    },
    nextPending(limit: number, opts: { reason?: string; now?: Date } = {}): Suggestion[] {
      wake(opts.now);
      return sql(`SELECT * FROM suggestion WHERE status = 'pending' AND (? IS NULL OR reason = ?)
        ORDER BY reason = 'new' DESC, batch_date, added_seq LIMIT ?`) /* new photos first: they'd wait behind all clutter */.all(opts.reason ?? null, opts.reason ?? null, limit).map(row);
    },
    /** Every pending member of a group, wherever it falls in the queue (B7). */
    pendingInGroup(groupId: string): Suggestion[] {
      return sql(`SELECT * FROM suggestion WHERE group_id = ? AND status = 'pending' ORDER BY batch_date, added_seq`).all(groupId).map(row);
    },
    record,
    /** Several decisions in one transaction, one batch for undo. Returns the ids actually recorded (pending ones). */
    recordBatch: (deleteIds: string[], keepIds: string[], batch: string = randomUUID()): string[] => inTransaction(() => [
      ...deleteIds.filter((id) => record(id, 'delete', undefined, batch)),
      ...keepIds.filter((id) => record(id, 'keep', undefined, batch)),
    ]),
    /** Pending cards per reason (a group counts once), most first. */
    categories(now?: Date): { reason: string; cards: number }[] {
      wake(now);
      return sql(`SELECT reason, COUNT(DISTINCT COALESCE(group_id, 'asset:' || asset_id)) AS cards
        FROM suggestion WHERE status = 'pending' GROUP BY reason ORDER BY cards DESC, reason`).all()
        .map((r: any) => ({ reason: r.reason, cards: r.cards }));
    },
    recentDeleted(limit = 50): { assetId: string; reason: string; at: string; sizeBytes: number }[] {
      return sql(`SELECT s.asset_id, s.reason, s.size_bytes, l.at FROM suggestion s
        JOIN action_log l ON l.id = (SELECT MAX(id) FROM action_log WHERE asset_id = s.asset_id)
        WHERE s.status = 'deleted' ORDER BY l.id DESC LIMIT ?`).all(limit)
        .map((r: any) => ({ assetId: r.asset_id, reason: r.reason, at: r.at, sizeBytes: r.size_bytes }));
    },
    setDetails(assetId: string, d: { camera: string | null; place: string | null }): void {
      sql('UPDATE suggestion SET camera = ?, place = ? WHERE asset_id = ?').run(d.camera, d.place, assetId);
    },
    lastAction(): LoggedAction | null {
      const r: any = lastLog.get();
      return r ? { assetId: r.asset_id, action: r.action } : null;
    },
    undoLast(): LoggedAction | null {
      const r: any = lastLog.get();
      if (!r) return null;
      sql('UPDATE action_log SET undone = 1 WHERE id = ?').run(r.id);
      sql(`UPDATE suggestion SET status = 'pending' WHERE asset_id = ?`).run(r.asset_id);
      return { assetId: r.asset_id, action: r.action };
    },
    /** Each id's own latest action, if it has not been undone yet; null if any id has none. */
    undoableFor(ids: string[]): LoggedAction[] | null {
      const q = sql(`SELECT action, undone FROM action_log WHERE asset_id = ? AND NOT EXISTS
        (SELECT 1 FROM suggestion WHERE asset_id = action_log.asset_id AND status = 'purged') ORDER BY id DESC LIMIT 1`); // purged: gone for good
      const out: LoggedAction[] = [];
      for (const id of ids) {
        const r: any = q.get(id);
        if (!r || r.undone) return null;
        out.push({ assetId: id, action: r.action });
      }
      return out;
    },
    /** Undo each id's latest action. `asGone` ids are consumed but end up 'gone' (e.g. purged from Immich). */
    undoAssets(ids: string[], asGone: string[] = []): void {
      inTransaction(() => {
        for (const id of [...ids, ...asGone]) {
          sql('UPDATE action_log SET undone = 1 WHERE id = (SELECT MAX(id) FROM action_log WHERE asset_id = ?)').run(id);
          sql('UPDATE suggestion SET status = ?, later_until = NULL WHERE asset_id = ?').run(asGone.includes(id) ? 'gone' : 'pending', id);
        }
      });
    },
    /** The newest decision that can still be undone, with the rest of its batch or group (for undo after a reload). */
    lastDecided(): { action: Action; assetIds: string[]; suggestion: Suggestion } | null {
      const live = `l.undone = 0 AND l.id = (SELECT MAX(id) FROM action_log WHERE asset_id = l.asset_id)
        AND NOT EXISTS (SELECT 1 FROM suggestion WHERE asset_id = l.asset_id AND status = 'purged')`;
      const last: any = sql(`SELECT l.asset_id, l.action, l.batch_id FROM action_log l WHERE ${live} ORDER BY l.id DESC LIMIT 1`).get();
      if (!last) return null;
      if (last.batch_id) {
        const ids = sql(`SELECT l.asset_id FROM action_log l WHERE l.batch_id = ? AND ${live} ORDER BY l.id`)
          .all(last.batch_id).map((x: any) => x.asset_id as string);
        return { action: last.action, assetIds: ids, suggestion: row(sql('SELECT * FROM suggestion WHERE asset_id = ?').get(ids[0])) };
      }
      const sug = row(sql('SELECT * FROM suggestion WHERE asset_id = ?').get(last.asset_id));
      if (!sug.groupId) return { action: last.action, assetIds: [sug.assetId], suggestion: sug };
      const members = sql(`SELECT l.asset_id FROM action_log l JOIN suggestion s ON s.asset_id = l.asset_id
        WHERE s.group_id = ? AND l.action = ? AND s.status != 'purged' AND ${live}
        ORDER BY l.id`).all(sug.groupId, last.action).map((x: any) => x.asset_id as string);
      return { action: last.action, assetIds: members, suggestion: row(sql('SELECT * FROM suggestion WHERE asset_id = ?').get(members[0])) };
    },
    /** Kept copies of duplicate groups this app suggested may be shown too (cards and undo). */
    /** A duplicate's kept copy, about to be deleted from its card: recorded like its group's members from now on. */
    adoptKeeper(assetId: string, a: { sizeBytes: number; assetType: string; takenAt: string }): void {
      const g: any = sql(`SELECT s.* FROM suggestion s, json_each(s.keep_ids) k WHERE k.value = ? LIMIT 1`).get(assetId);
      if (!g) return;
      insertAll([{ assetId, reason: g.reason, detail: g.detail, score: g.score, groupId: g.group_id, batchDate: g.batch_date, ...a }]);
    },
    /** Remember how a scan went (the newest 50 are kept). */
    logScan(e: ScanLog): void {
      sql('INSERT INTO scan_log (json) VALUES (?)').run(JSON.stringify(e));
      sql('DELETE FROM scan_log WHERE id <= (SELECT MAX(id) FROM scan_log) - ?').run(SCAN_LOG_KEEP);
    },
    scans(limit = 20): ScanLog[] {
      return sql('SELECT json FROM scan_log ORDER BY id DESC LIMIT ?').all(limit).map((r: any) => JSON.parse(r.json));
    },
    isKeeper(assetId: string): boolean {
      return sql(`SELECT 1 FROM suggestion, json_each(suggestion.keep_ids) k WHERE k.value = ? LIMIT 1`).get(assetId) !== undefined;
    },
    /** Empty bin, recorded before Immich is asked: deleted rows become purged. Returns the ids that were still deleted. */
    markPurged: (ids: string[]): string[] => inTransaction(() => ids.filter((id) =>
      Number(sql(`UPDATE suggestion SET status = 'purged' WHERE asset_id = ? AND status = 'deleted'`).run(id).changes) > 0)),
    /** Immich refused the purge: they are still in its trash, so restorable again. */
    unmarkPurged: (ids: string[]): void => inTransaction(() => {
      for (const id of ids) sql(`UPDATE suggestion SET status = 'deleted' WHERE asset_id = ? AND status = 'purged'`).run(id);
    }),
    markGone(assetId: string): void {
      sql(`UPDATE suggestion SET status = 'gone' WHERE asset_id = ?`).run(assetId);
    },
    stats(now?: Date): { pending: number; cards: number; deleted: number; kept: number; later: number; freedBytes: number } {
      wake(now);
      const r: any = sql(`SELECT
        COALESCE(SUM(status = 'later'), 0) AS later,
        COALESCE(SUM(status = 'pending'), 0) AS pending,
        COUNT(DISTINCT CASE WHEN status = 'pending' THEN COALESCE(group_id, 'asset:' || asset_id) END) AS cards,
        COALESCE(SUM(status IN ('deleted', 'purged')), 0) AS deleted,
        COALESCE(SUM(status = 'kept'), 0) AS kept,
        COALESCE(SUM(CASE WHEN status IN ('deleted', 'purged') THEN size_bytes END), 0) AS freed FROM suggestion`).get();
      return { pending: r.pending, cards: r.cards, deleted: r.deleted, kept: r.kept, later: r.later, freedBytes: r.freed };
    },
  };
}
