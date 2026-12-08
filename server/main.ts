import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { adoptServerMeta, openAccounts, revalidate, type Account } from './accounts.ts';
import { createApp } from './auth.ts';
import { loadConfig, readApiKey } from './config.ts';
import { openStore, type Reason, type Store } from './db.ts';
import { createImmich, createImmichAuth, type Immich } from './immich.ts';
import { createJellyfin } from './jellyfin.ts';
import { addNewPhotos, runFlagging } from './flagger.ts';
import { startEyes } from './eyes.ts';
import { createHandler, type ScanStatus } from './routes.ts';
import { localClock, scheduleTimes, shouldRunAt } from './schedule.ts';
import { makeSender, sendNudge, vapidKeys } from './push.ts';
import { readHook, verifyUpload } from './share-uploads.ts';

const cfg = loadConfig();
const adminKey = readApiKey(process.env, cfg.apiKeyFile);
const adminImmich = createImmich({ baseUrl: cfg.immichUrl, apiKey: adminKey }); // only for Immich's job queues (admin-only)
const accounts = openAccounts(cfg.accountsDb);
const stores = new Map<string, Store>();
const storeAt = (file: string) => stores.get(file) ?? stores.set(file, openStore(file)).get(file)!;
adoptServerMeta(accounts, storeAt(cfg.dbPath));
// The first Immich admin to sign in gets the data so far; everyone else a new file of their own.
const dbFileFor = (id: string, isAdmin: boolean) => {
  if (isAdmin && !accounts.all().length) return cfg.dbPath;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`unexpected Immich user id ${id}`); // it becomes a file name
  const dir = join(dirname(cfg.dbPath), 'users');
  mkdirSync(dir, { recursive: true });
  return join(dir, `${id}.db`);
};

const keys = vapidKeys(accounts);
const push = { publicKey: keys.publicKey, send: makeSender(keys) };
const staticDir = fileURLToPath(new URL('../web/dist/', import.meta.url));
const jellyfin = cfg.jellyfinKey
  ? createJellyfin({ baseUrl: cfg.jellyfinUrl, apiKey: cfg.jellyfinKey, immichRoot: cfg.immichRoot, hostRoot: cfg.hostMediaRoot })
  : undefined;

// Each person: their own store and Immich key, their own scan (one at a time each), their own handler.
type Runtime = { store: Store; immich: Immich; key: string; isAdmin: boolean; running: boolean; scan: ScanStatus; handler: ReturnType<typeof createHandler> };
const runtimes = new Map<string, Runtime>();
function runtime(a: Account): Runtime {
  let rt = runtimes.get(a.id);
  if (!rt) runtimes.set(a.id, rt = { store: storeAt(a.dbFile), running: false, scan: { running: null, last: null } } as Runtime);
  if (rt.key !== a.apiKey || rt.isAdmin !== a.isAdmin) { // first use, or a new key / role after signing in again
    const r = rt;
    r.key = a.apiKey; r.isAdmin = a.isAdmin;
    r.immich = { ...createImmich({ baseUrl: cfg.immichUrl, apiKey: a.apiKey, ownerId: a.id }), queuesBusy: adminImmich.queuesBusy };
    r.handler = createHandler({ store: r.store, immich: r.immich, flag: (o) => flag(r, o), staticDir, tz: cfg.tz, push,
      jellyfin, scanStatus: () => r.scan, isAdmin: a.isAdmin, server: accounts });
  }
  return rt;
}
const enabled = () => accounts.all().filter((a) => a.enabled);

async function flag(rt: Runtime, opts: { uncapped?: boolean; dryRun?: boolean; only?: Reason[]; rescore?: boolean }, trigger: 'daily' | 'manual' = 'manual') {
  if (rt.running) return { error: 'A flagging run is already in progress' };
  rt.running = true;
  const { store, immich, scan } = rt;
  const startedAt = new Date().toISOString();
  const log = (r: { found: number; added: number; byReason: Record<string, number>; skippedBusy: boolean }, error: string | null = null) => {
    if (!opts.dryRun) store.logScan({ startedAt, finishedAt: new Date().toISOString(), trigger, only: opts.only ?? null, ...r, error });
  };
  const eyes = startEyes(); // the helper only starts if a burst needs judging
  try {
    const r = await runFlagging({ store, immich, cap: cfg.dailyCap, today: localClock(new Date(), cfg.tz).date, ...opts, eyes,
      onProgress: (p) => { scan.running = p; } });
    console.log(`flagging: busy=${r.skippedBusy} candidates=${r.candidates.length} added=${r.added}`, opts);
    scan.last = { added: r.added, skippedBusy: r.skippedBusy, finishedAt: new Date().toISOString() };
    log(r);
    return r;
  } catch (e) {
    scan.last = { added: 0, skippedBusy: false, finishedAt: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) };
    log({ found: 0, added: 0, byReason: {}, skippedBusy: false }, scan.last.error!);
    throw e;
  } finally {
    eyes.stop();
    rt.running = false;
    scan.running = null;
  }
}

// Accounts rechecked with Immich, then new photos: at start and every 15 minutes for each person (never two checks at once), apart from the daily scan.
let checkingNew = false;
const checkNew = async () => {
  if (checkingNew) return;
  checkingNew = true;
  try {
    await revalidate(accounts, (apiKey) => createImmich({ baseUrl: cfg.immichUrl, apiKey }).me()).catch((e) => console.error('revalidate failed:', e));
    for (const a of enabled()) {
      const { store, immich } = runtime(a);
      await addNewPhotos({ store, immich, tz: cfg.tz })
        .then((n) => { if (n) console.log(`new photos (${a.name}): added ${n}`); })
        .catch((e) => console.error(`new-photo check failed (${a.name}):`, e instanceof Error ? e.message : e));
    }
  } catch (e) { // e.g. runtime() opening a database: logged, not an unhandled rejection
    console.error('new-photo check failed:', e instanceof Error ? e.message : e);
  } finally {
    checkingNew = false; // otherwise one throw would stop every later check until a restart
  }
};
checkNew();
setInterval(checkNew, 15 * 60_000);

// The daily scan (everyone, one after another) and each person's reminder, at the admin's times. Last-run dates
// are kept (server-wide for the scan, per person for the reminder), so a restart can't run either twice in a day.
setInterval(() => {
  const clock = localClock(new Date(), cfg.tz);
  const { scanAt, remindAt } = scheduleTimes(accounts);
  if (shouldRunAt(clock, scanAt, accounts.getMeta('last_scan_date'))) {
    accounts.setMeta('last_scan_date', clock.date);
    (async () => {
      for (const a of enabled()) await flag(runtime(a), {}, 'daily').catch((e) => console.error(`daily flagging failed (${a.name}):`, e instanceof Error ? e.message : e));
    })();
  }
  for (const a of enabled()) {
    const { store } = runtime(a);
    if (shouldRunAt(clock, remindAt, store.getMeta('last_nudge_date'))) {
      sendNudge({ store, send: push.send, today: clock.date })
        .then((r) => console.log(`nudge (${a.name}):`, r))
        .catch((e) => console.error(`nudge failed (${a.name}):`, e instanceof Error ? e.message : e));
    }
  }
}, 30_000);

// A file family added through a share: recorded for whoever's library it went into, once Immich confirms it
async function shareUpload(body: unknown) {
  const hook = readHook(body);
  if (!hook) return;
  for (const a of enabled()) {
    const { store, immich } = runtime(a);
    const ok = await verifyUpload(immich, a.id, hook.assetId, new Date())
      .catch((e) => { console.error('share upload check failed:', e instanceof Error ? e.message : e); return null; });
    if (ok) { store.addShareUpload({ assetId: hook.assetId, albumName: hook.albumName, ...ok, at: new Date().toISOString() }); return; }
  }
}

const auth = createImmichAuth({ baseUrl: cfg.immichUrl });
createServer(createApp({
  accounts, auth, dbFileFor, staticDir, onShareUpload: shareUpload, shareHookSecret: cfg.shareHookSecret,
  keyWorks: (apiKey) => createImmich({ baseUrl: cfg.immichUrl, apiKey }).me().then(() => true, () => false),
  handlerFor: (a) => runtime(a).handler,
  people: () => accounts.all().map((a) => {
    const { freedBytes, deleted, cards } = runtime(a).store.stats();
    return { id: a.id, name: a.name, enabled: a.enabled, isAdmin: a.isAdmin, freedBytes, deleted, cards };
  }),
})).listen(cfg.port, () => console.log(`declutter on :${cfg.port}`));
