import type { IncomingMessage, ServerResponse } from 'node:http';
import { durationSeconds } from './detect.ts';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { HttpError, decode, hostAllowed, readJson, send, stream } from './http.ts';
import type { Action, Reason, Store, Suggestion } from './db.ts';
import type { Send } from './push.ts';
import { serveStatic, webPushRoutes } from './web.ts';
import { localClock, scheduleTimes, setScheduleTimes, type Meta } from './schedule.ts';
import { wrappedYear, yearInPhotos, type Wrapped } from './wrapped.ts';
import { ImmichError, type Asset, type Immich, type MediaKind } from './immich.ts';
import { LEARNABLE, SCANNABLE, detailsOf, type ScanProgress } from './flagger.ts';
import { progress } from './progress.ts';
import { clampNegativeTfdt, LIGHT_FILE, type Jellyfin } from './jellyfin.ts';

export type Card = {
  assetId: string; reason: string; detail: string; type: string; date: string;
  group?: string[]; // other copies this card deletes (duplicates)
  keep?: string[]; // copies Immich keeps (duplicates), shown for context
  sizeBytes?: number; camera?: string | null; place?: string | null;
  freesBytes?: number; // space freed if this card is deleted (group = sum)
  best?: string; // burst: the sharpest shot, pre-marked to keep
  albumShots?: string[]; // burst: shots in an Immich album, also pre-marked to keep
  keptShots?: string[]; // burst: shots already kept earlier (so every pending one may go)
  duration?: number | null; // videos, ms
};
type Flag = (opts: { uncapped: boolean; dryRun: boolean; only?: Reason[]; rescore?: boolean }) => Promise<unknown>;

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
// Immich answers 400 ("Not found or no access") or 404 for assets that no longer exist.
const isGone = (e: unknown) => e instanceof ImmichError && (e.status === 400 || e.status === 404);
const STATUS_FOR: Record<Action, string> = { delete: 'deleted', keep: 'kept', later: 'later' };


export type ScanStatus = { running: ScanProgress | null; last: { added: number; skippedBusy: boolean; finishedAt: string; error?: string } | null };

export function createHandler({ store, immich, flag, staticDir, tz = 'Asia/Kolkata', push, jellyfin, scanStatus, isAdmin = true, server = store, now = () => new Date() }: {
  store: Store; immich: Immich; flag: Flag; staticDir: string; tz?: string; push?: { publicKey: string; send: Send };
  isAdmin?: boolean; // only the admin sets the scan/reminder times and turns people on and off
  server?: Meta; // where the server-wide times live (accounts), else this person's store
  scanStatus?: () => ScanStatus; // the running scan's progress (polled by Scan now), or how the last one ended
  jellyfin?: Pick<Jellyfin, 'itemFor' | 'hls'>; // light video (live 720p); off without it
  now?: () => Date; // tests set the date (year in photos only shows 26 Dec–31 Jan)
}) {
  const pushRoutes = push ? webPushRoutes({ store, push, server, tz }) : null;
  // ponytail: per-process memo; a photo trashed in Immich within 5 min of its last check still shows until then.
  const aliveAt = new Map<string, number>();
  /** Pending rows still in Immich. Ones trashed or purged there since they were suggested are marked gone; Immich down keeps them. */
  async function inImmich(rows: Suggestion[], fetched: Map<string, Asset>): Promise<Suggestion[]> {
    const now = Date.now();
    const ok = await Promise.all(rows.map(async (r) => {
      if (now - (aliveAt.get(r.assetId) ?? -Infinity) < 5 * 60_000) return true;
      try {
        const a = await immich.asset(r.assetId);
        fetched.set(r.assetId, a);
        if (!a.isTrashed) { aliveAt.set(r.assetId, now); return true; }
      } catch (e) { if (!isGone(e)) return true; }
      store.markGone(r.assetId);
      return false;
    }));
    return rows.filter((_, i) => ok[i]);
  }
  // One card per duplicate group: the first pending member stands for the rest.
  async function queue(limit: number, reason?: string): Promise<Card[]> {
    let pending = store.nextPending(1000, { reason });
    // Big videos are a size review: biggest first.
    if (reason === 'big_video') pending = [...pending].sort((a, b) => b.sizeBytes - a.sizeBytes);
    const shownGroups = new Set<string>();
    const cards: Card[] = [];
    for (const first of pending) {
      if (cards.length >= limit) break;
      if (first.groupId) {
        if (shownGroups.has(first.groupId)) continue;
        shownGroups.add(first.groupId);
      }
      const fetched = new Map<string, Asset>();
      // Whole group, even past the window (B7), minus shots deleted in Immich itself (a burst can lose its first shot).
      const members = await inImmich(first.groupId ? store.pendingInGroup(first.groupId) : [first], fetched);
      if (!members.length) continue;
      const p = members.find((o) => o.assetId === first.assetId) ?? members[0];
      let { camera, place, duration } = p;
      const needsDetails = camera === null && place === null, needsDuration = p.assetType === 'VIDEO' && duration === null;
      if (needsDetails || needsDuration) {
        // Older suggestions: look details (and a video's length) up once; '' records "looked up, nothing found".
        try {
          const a = fetched.get(p.assetId) ?? await immich.asset(p.assetId);
          if (needsDetails) {
            const d = detailsOf(a);
            store.setDetails(p.assetId, { camera: d.camera ?? '', place: d.place ?? '' });
            ({ camera, place } = d);
          }
          const ms = Math.round(durationSeconds((a as any).duration) * 1000);
          if (needsDuration && ms > 0) { store.setDuration(p.assetId, ms); duration = ms; }
        } catch {}
      }
      cards.push({
        assetId: p.assetId, reason: p.reason, detail: p.detail, type: p.assetType, date: p.takenAt,
        ...(p.groupId && { group: members.filter((o) => o.assetId !== p.assetId).map((o) => o.assetId) }),
        ...(p.keepIds.length && { keep: p.keepIds }),
        sizeBytes: p.sizeBytes, camera: camera || null, place: place || null, freesBytes: members.reduce((n, o) => n + o.sizeBytes, 0),
        ...(members.some((o) => o.best) && { best: members.find((o) => o.best)!.assetId }),
        // Album shots start kept, unless every shot is in one (a photographer's whole set): that says nothing about which to keep.
        ...(members.some((o) => o.inAlbum) && !(members.length > 1 && members.every((o) => o.inAlbum)) && { albumShots: members.filter((o) => o.inAlbum).map((o) => o.assetId) }),
        ...(p.reason === 'burst' && p.groupId && (() => { const k = store.keptIn(p.groupId!); return k.length ? { keptShots: k } : {}; })()),
        ...(duration !== null && { duration }),
      });
    }
    return cards;
  }

  async function media(res: ServerResponse, req: IncomingMessage, id: string, kind: MediaKind) {
    // Only proxy assets this app suggested (or the kept copy of a duplicate group it suggested);
    // the admin key must not expose the rest of the library.
    const suggested = store.statusOf(id) !== null;
    if (!suggested && !store.isKeeper(id) && !onWrappedPage(id)) return send(res, 404, { error: 'Not found' });
    try {
      const up = await immich.media(id, kind, req.headers.range);
      const headers: Record<string, string> = { 'cache-control': 'private, max-age=3600' };
      for (const h of PASS_HEADERS) { const v = up.headers.get(h); if (v) headers[h] = v; }
      res.writeHead(up.status, headers);
      if (up.body) stream(Readable.fromWeb(up.body as any), res); else res.end();
    } catch (e) {
      if (!isGone(e)) throw e;
      if (store.statusOf(id) === 'pending') store.markGone(id); // a deleted row stays deleted (counts as cleared)
      return send(res, 404, { error: 'Not found' });
    }
  }

  // Light video: Jellyfin's live 720p stream of a suggested video, key added here. Any failure is a 404/502 and the
  // player falls back to the original.
  const lightItems = new Map<string, string>(); // assetId → Jellyfin item
  async function light(res: ServerResponse, req: IncomingMessage, id: string, file: string, query: URLSearchParams) {
    if (!jellyfin || !LIGHT_FILE.test(file)) return send(res, 404, { error: 'Not found' });
    if (store.statusOf(id) === null && !store.isKeeper(id)) return send(res, 404, { error: 'Not found' });
    let item = lightItems.get(id);
    if (!item) {
      const path = (await immich.asset(id).catch(() => null))?.originalPath;
      item = (path && await jellyfin.itemFor(path).catch(() => null)) || undefined;
      if (!item) return send(res, 404, { error: 'No light version' });
      lightItems.set(id, item);
    }
    const left = new AbortController(); // the browser gave up (hls.js moved on, card swiped): stop asking Jellyfin
    res.on('close', () => left.abort());
    const up = await jellyfin.hls(item, file, query, req.headers.range, left.signal).catch(() => null);
    if (!up || (!up.ok && up.status !== 206)) {
      if (up?.status === 404) lightItems.delete(id); // renumbered by a rescan: look it up again next time
      await up?.body?.cancel().catch(() => {});
      return send(res, 502, { error: 'Light version unavailable' });
    }
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    for (const h of PASS_HEADERS) { const v = up.headers.get(h); if (v) headers[h] = v; }
    if (file === 'master.m3u8') {
      // Until Jellyfin has measured a video it offers a live, unseekable stream: the original is better then.
      const slow = setTimeout(() => left.abort(), 15_000); // a playlist is tiny: a stalled body is a failure
      const text = await up.text().catch(() => null).finally(() => clearTimeout(slow));
      if (text === null) return send(res, 502, { error: 'Light version unavailable' });
      if (!/^main\.m3u8/m.test(text)) return send(res, 404, { error: 'Light version not ready yet' });
      delete headers['content-length'];
      res.writeHead(up.status, headers);
      return res.end(text);
    }
    if (up.status === 200 && file.endsWith('.mp4')) { // a whole segment: fix what Android's player can't read
      const bytes = await up.arrayBuffer().catch(() => null); // the viewer moved on mid-segment: nothing to send
      if (!bytes) { if (!res.headersSent) res.writeHead(502); return res.end(); }
      const body = clampNegativeTfdt(Buffer.from(bytes));
      res.writeHead(200, { ...headers, 'content-length': String(body.length) });
      return res.end(body);
    }
    res.writeHead(up.status, headers);
    if (up.body) stream(Readable.fromWeb(up.body as any), res); else res.end();
  }


  async function decide(res: ServerResponse, assetId: string, action: Action) {
    const status = store.statusOf(assetId);
    if (status !== 'pending') return send(res, 409, { error: 'Not pending', status });
    if (action === 'delete') {
      // Favourited since it was flagged? Never delete it; treat it as kept.
      if ((await immich.asset(assetId)).isFavorite) {
        store.record(assetId, 'keep');
        return send(res, 409, { error: 'Now a favourite', status: 'favorite' });
      }
      try {
        await immich.trash([assetId]); // trash first: if Immich fails, nothing is recorded
      } catch (e) {
        if (!isGone(e)) throw e;
        store.markGone(assetId);
        return send(res, 410, { error: 'Gone from Immich', status: 'gone' });
      }
    }
    if (!store.record(assetId, action)) {
      // Another request decided it while we were trashing: never leave a trashed asset recorded as something else.
      if (action === 'delete') await immich.restore([assetId]);
      return send(res, 409, { error: 'Not pending', status: store.statusOf(assetId) });
    }
    return send(res, 200, { ok: true, status: STATUS_FOR[action] });
  }

  async function decideBatch(res: ServerResponse, deleteIds: string[], keepIds: string[]) {
    const deleted: string[] = [], gone: string[] = [], favs: string[] = [], batch = randomUUID();
    for (const id of deleteIds) {
      const status = store.statusOf(id), keeper = status === null && store.isKeeper(id); // a duplicate's kept copy may go too
      if (status !== 'pending' && !keeper) continue;
      try {
        const a = await immich.asset(id);
        if (a.isFavorite) { if (!keeper) favs.push(id); continue; } // never trash a favourite
        if (keeper) store.adoptKeeper(id, { sizeBytes: a.exifInfo?.fileSizeInByte ?? 0, assetType: a.type === 'VIDEO' ? 'VIDEO' : 'IMAGE', takenAt: a.localDateTime ?? '' });
        await immich.trash([id]);
      } catch (e) {
        if (!isGone(e)) throw e; // Immich down: everything trashed so far is already recorded below
        store.markGone(id); gone.push(id); continue;
      }
      // Record right away, so an Immich failure later in the batch can't leave a trashed photo "pending".
      if (store.record(id, 'delete', undefined, batch)) deleted.push(id); else await immich.restore([id]);
    }
    const kept = store.recordBatch([], [...favs, ...keepIds], batch);
    return send(res, 200, { deleted, kept, gone });
  }

  async function recent(res: ServerResponse) {
    const items = [];
    for (const r of store.recentDeleted(50)) {
      let inTrash = false, inLibrary = false; // neither: purged from Immich, still listed
      try { inTrash = (await immich.asset(r.assetId)).isTrashed; inLibrary = !inTrash; } catch (e) { if (!isGone(e)) throw e; }
      items.push({ ...r, inTrash, inLibrary }); // inLibrary: restored in Immich itself since
    }
    return send(res, 200, { items });
  }

  async function undo(res: ServerResponse, assetIds: string[]) {
    const actions = store.undoableFor(assetIds);
    if (!actions) return send(res, 409, { error: 'Nothing to undo for these assets' });
    const gone: string[] = [];
    for (const a of actions) {
      if (a.action !== 'delete') continue;
      try {
        await immich.restore([a.assetId]); // restore first: if Immich fails, the undo is not consumed
      } catch (e) {
        if (!isGone(e)) throw e; // purged from Immich's trash: consume it rather than block undo forever
        gone.push(a.assetId);
      }
    }
    store.undoAssets(assetIds.filter((id) => !gone.includes(id)), gone);
    return send(res, gone.length ? 410 : 200, { undone: actions, ...(gone.length && { gone }) });
  }

  /** Empty bin: these deleted rows, gone for good. Only what Declutter trashed and Immich still has in its trash. */
  async function purge(res: ServerResponse, assetIds: string[]) {
    const inTrash: string[] = [];
    for (const id of assetIds) {
      if (store.statusOf(id) !== 'deleted') continue; // not Declutter's to purge, or restored/purged already
      // Restored in Immich since (not trashed) or purged there already (gone): skip it.
      try { if ((await immich.asset(id)).isTrashed) inTrash.push(id); } catch (e) { if (!isGone(e)) throw e; }
    }
    // Record first: a Restore arriving now finds nothing to undo instead of racing the purge.
    // ponytail: a Restore already past its check while this runs can still lose; one person, one confirm dialog.
    const purged = store.markPurged(inTrash);
    if (purged.length) {
      try { await immich.purge(purged); } catch (e) { store.unmarkPurged(purged); throw e; } // Immich refused: still restorable
    }
    return send(res, 200, { purged, skipped: assetIds.filter((id) => !purged.includes(id)) });
  }

  // Year in photos, worked out from this person's library when asked and kept for the hour. Its page photos may pass
  // the media route; nothing else from the library does. ponytail: per-process memo, rebuilt after a restart.
  // One search per year at a time: calls that arrive while it runs share it; a failed one is forgotten.
  const HOUR = 60 * 60_000;
  const wrappedMemo = new Map<number, { at: number; pending: Promise<Wrapped | null>; wrapped?: Wrapped | null }>();
  const fresh = (m: { at: number }) => now().getTime() - m.at < HOUR;
  const onWrappedPage = (id: string) => [...wrappedMemo.values()].some((m) => fresh(m) && m.wrapped?.pages.some((p) => p.assetId === id));
  async function buildWrapped(year: number): Promise<Wrapped | null> {
    const assets: Asset[] = []; // a day either side; yearInPhotos keeps the year by the photo's own clock
    for await (const a of immich.searchMetadata({ takenAfter: `${year - 1}-12-31T00:00:00.000Z`, takenBefore: `${year + 1}-01-02T00:00:00.000Z` })) assets.push(a);
    const excluded = (id: string) => ['pending', 'later', 'deleted', 'purged'].includes(store.statusOf(id) ?? '');
    return yearInPhotos(assets, { year, tz, excluded, deletions: store.deletions(), waiting: store.stats().cards });
  }
  function wrapped(preview: boolean): Promise<Wrapped | null> {
    const year = wrappedYear(now(), tz) ?? (preview ? Number(localClock(now(), tz).date.slice(0, 4)) : null);
    if (year === null) return Promise.resolve(null);
    const memo = wrappedMemo.get(year);
    if (memo && fresh(memo)) return memo.pending;
    const entry: { at: number; pending: Promise<Wrapped | null>; wrapped?: Wrapped | null } = { at: now().getTime(), pending: buildWrapped(year) };
    wrappedMemo.set(year, entry);
    entry.pending.then((w) => { entry.wrapped = w; }, () => { if (wrappedMemo.get(year) === entry) wrappedMemo.delete(year); });
    return entry.pending;
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    if (!hostAllowed(req.headers.host)) return send(res, 403, { error: 'Forbidden host' });
    const url = new URL(req.url ?? '/', 'http://local');
    const p = url.pathname;
    const m = p.match(/^\/media\/([^/]+)\/(preview|thumb|full|video)$/);
    if (req.method === 'GET' && m) return media(res, req, decode(m[1]), m[2] as MediaKind);
    const l = p.match(/^\/media\/([^/]+)\/light\/(.+)$/);
    if (req.method === 'GET' && l) return light(res, req, decode(l[1]), decode(l[2]), url.searchParams);

    if (req.method === 'GET' && p === '/api/queue') {
      return send(res, 200, { items: await queue(Math.min(Number(url.searchParams.get('limit') ?? 10) || 10, 100), url.searchParams.get('reason') ?? undefined) });
    }
    if (req.method === 'GET' && p === '/api/categories') return send(res, 200, { items: store.categories() });
    if (req.method === 'GET' && p === '/api/recent') return recent(res);
    if (req.method === 'GET' && p === '/api/stats') return send(res, 200, store.stats());
    if (req.method === 'GET' && p === '/api/share-uploads') {
      const after = Number(url.searchParams.get('after') ?? 0);
      if (!Number.isInteger(after) || after < 0) throw new HttpError(400, 'after must be a whole number');
      return send(res, 200, store.shareUploadsAfter(after));
    }
    if (req.method === 'GET' && p === '/api/new-since') {
      // The app's reminder: what was added since the last one it announced (the same count web push uses).
      const seq = url.searchParams.get('seq') ?? '';
      if (!/^\d+$/.test(seq)) throw new HttpError(400, 'seq must be a whole number, 0 or more');
      return send(res, 200, { ...store.newCardsAfter(Number(seq)), upTo: store.maxSeq() });
    }
    if (!isAdmin && req.method === 'POST' && p === '/api/settings') throw new HttpError(403, 'Only the admin can do that');
    // features: what this server has set up, so the apps show the Light/Original choice only where it works.
    const features = { lightVideo: !!jellyfin };
    if (req.method === 'GET' && p === '/api/settings') return send(res, 200, { ...scheduleTimes(server), features });
    if (req.method === 'POST' && p === '/api/settings') {
      try { return send(res, 200, { ...setScheduleTimes(server, await readJson(req)), features }); }
      catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Times must be HH:MM (24-hour)'); }
    }
    if (req.method === 'GET' && p === '/api/wrapped') {
      try {
        const w = await wrapped(url.searchParams.get('preview') === '1');
        return send(res, 200, w ? { available: true, ...w } : { available: false });
      } catch (e) { // Immich down or slow: no banner, and the next call tries again
        console.error('wrapped failed:', e instanceof Error ? e.message : e);
        return send(res, 200, { available: false });
      }
    }
    if (req.method === 'GET' && p === '/api/progress') return send(res, 200, progress(store, new Date(), tz));
    if (pushRoutes && await pushRoutes(req, res, p)) return;
    if (req.method === 'POST' && p === '/api/thresholds/reset') {
      const { reason } = await readJson(req);
      const l = typeof reason === 'string' && Object.hasOwn(LEARNABLE, reason) ? LEARNABLE[reason] : undefined;
      if (!l) throw new HttpError(400, 'reason must be one that learns (blurry, dark_video, dark_photo, big_video, burst)');
      store.resetThreshold(reason);
      return send(res, 200, { threshold: l.def });
    }
    if (req.method === 'GET' && p === '/api/last') {
      // The newest undoable decision, as a card, so Undo still works after the app is reloaded.
      const l = store.lastDecided();
      if (!l) return send(res, 200, { last: null });
      const x = l.suggestion;
      const card: Card = { assetId: x.assetId, reason: x.reason, detail: x.detail, type: x.assetType, date: x.takenAt,
        ...(l.assetIds.length > 1 && { group: l.assetIds.filter((id) => id !== x.assetId) }),
        ...(x.keepIds.length && { keep: x.keepIds }) };
      return send(res, 200, { last: card });
    }

    if (req.method === 'POST' && p === '/api/decide') {
      const { assetId, action } = await readJson(req);
      if (typeof assetId !== 'string' || !['delete', 'keep', 'later'].includes(action)) throw new HttpError(400, 'assetId and action (delete|keep|later) required');
      return decide(res, assetId, action);
    }
    if (req.method === 'POST' && p === '/api/decide-batch') {
      const { deleteIds, keepIds } = await readJson(req);
      const ok = (x: unknown) => Array.isArray(x) && x.every((v) => typeof v === 'string');
      if (!ok(deleteIds) || !ok(keepIds)) throw new HttpError(400, 'deleteIds and keepIds required');
      return decideBatch(res, deleteIds, keepIds);
    }
    if (req.method === 'POST' && p === '/api/undo') {
      const { assetIds } = await readJson(req);
      if (!Array.isArray(assetIds) || !assetIds.length || !assetIds.every((x) => typeof x === 'string')) throw new HttpError(400, 'assetIds required');
      return undo(res, assetIds);
    }
    if (req.method === 'POST' && p === '/api/deleted/purge') {
      const { assetIds } = await readJson(req);
      if (!Array.isArray(assetIds) || !assetIds.length || !assetIds.every((x) => typeof x === 'string')) throw new HttpError(400, 'assetIds required');
      return purge(res, assetIds);
    }
    if (req.method === 'GET' && p === '/api/scans') return send(res, 200, { items: store.scans(20) });
    if (req.method === 'GET' && p === '/api/scan') return send(res, 200, scanStatus?.() ?? { running: null, last: null });
    if (req.method === 'POST' && p === '/api/flag-now') {
      const { only, rescore } = await readJson(req); // enforces JSON content-type: no cross-site form posts
      // Scan now's chooser: some categories only (each a known one), or everything.
      if (only !== undefined && !(Array.isArray(only) && only.length && only.every((r) => SCANNABLE.has(r)))) {
        throw new HttpError(400, 'only must list categories to scan');
      }
      if (rescore !== undefined && typeof rescore !== 'boolean') throw new HttpError(400, 'rescore must be true or false');
      const r: any = await flag({ uncapped: url.searchParams.get('uncapped') === '1', dryRun: url.searchParams.get('dry') === '1', ...(only && { only }), ...(rescore && { rescore }) });
      if (r?.error) return send(res, 409, r); // a scan is already running
      return send(res, 200, { skippedBusy: r.skippedBusy, added: r.added }); // counts only: the candidate list runs to megabytes
    }
    if (req.method === 'GET' && !p.startsWith('/api/')) return serveStatic(staticDir, res, p);
    return send(res, 404, { error: 'Not found' });
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    route(req, res).catch((e) => {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof ImmichError) { console.error(e.message); return send(res, 502, { error: 'Immich unavailable' }); }
      console.error('Unhandled', e);
      if (!res.headersSent) send(res, 500, { error: 'Server error' });
    });
  };
}
