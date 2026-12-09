// Public share pages (<your share domain>/s/...): our gallery, viewer and upload sheet in front of immich-public-proxy.
// No API key: Immich is asked with the visitor's own share slug or key (and, for a password link, the sign-in the
// visitor got with that password). Files, zips and anything else pass through to the old proxy untouched. Run from the declutter image: node share/main.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { stream } from '../server/http.ts';
import { clientAddress, passwordTries } from './limit.ts';
import { fileName, rangeStart, zipFrom, zipNames, zipSize, type Entry } from './zip.ts';
import { renderLocked, renderMissing, renderPage, route, zipCatalog, zipIds, shareView, type BucketAssets, type Route, type SharedLink } from './view.ts';

const IMMICH = (process.env.IMMICH_URL ?? 'http://immich-server:2283').replace(/\/+$/, '') + '/api';
const OLD_PROXY = (process.env.IPP_URL ?? 'http://ipp:3000').replace(/\/+$/, '');
// Where visitors reach these pages (https://share.example.com), for the absolute og:image link previews need.
// Unset: pages still work, but link previews show no picture.
const ORIGIN = (process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
const PORT = Number(process.env.PORT ?? 3000);
// The header the reverse proxy in front puts the visitor's address in (cf-connecting-ip, x-real-ip, x-forwarded-for).
// Unset: the connection's own address, which behind a proxy is the proxy's, so every visitor shares one count.
const IP_HEADER = process.env.SHARE_IP_HEADER?.trim() ?? '';

const files = Object.fromEntries(['share.css', 'share.js'].map((f) => [f, readFileSync(new URL(`static/${f}`, import.meta.url))]));
const TYPES: Record<string, string> = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' };
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60', 'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin', 'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; " +
    "media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
};

async function immich<T>(path: string, token?: string): Promise<{ status: number; body: T }> {
  const r = await fetch(IMMICH + path, { headers: unlocked(token), signal: AbortSignal.timeout(15_000) });
  return { status: r.status, body: await r.json().catch(() => null) as T };
}

/* Password links: Immich's sign-in for a link (a token) is kept in the visitor's own cookie, one per slug or key */
const UNLOCK_HOURS = 1; // as long as the old proxy keeps its own unlock
const unlocked = (token?: string): Record<string, string> => (token ? { cookie: `immich_shared_link_token=${token}` } : {});
const tokenFor = (req: IncomingMessage, value: string) =>
  req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`su_${value}=`))?.slice(value.length + 4) || undefined;
const unlockCookie = (value: string, token: string) =>
  `su_${value}=${token}; Max-Age=${UNLOCK_HOURS * 3600}; Path=/; HttpOnly; Secure; SameSite=Lax`;
// ponytail: in memory, so a restart forgets them; enough to make guessing a link's password slow
const tries = passwordTries();
const readForm = async (req: IncomingMessage) => {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw Object.assign(new Error('form too large'), { status: 413 }); }
  return raw;
};
const tooMany = (res: ServerResponse, wait: number, page?: string) => res.writeHead(429,
  { ...(page ? PAGE_HEADERS : { 'content-type': 'text/plain' }), 'cache-control': 'no-store', 'retry-after': String(wait) })
  .end(page ?? 'Too many tries. Wait a few minutes, then try again.');

/** The page for /s/<slug> or /share/<key>: true when answered, false to leave it to the old proxy. */
async function sharePage(kind: 'slug' | 'key', value: string, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const q = `${kind}=${encodeURIComponent(value)}`, token = tokenFor(req, value);
  const me = await immich<SharedLink & { message?: string; album?: { id: string } }>(`/shared-links/me?${q}`, token);
  if (me.status === 401 && /invalid share/i.test(me.body?.message ?? '')) {
    res.writeHead(404, PAGE_HEADERS).end(renderMissing());
    return true;
  }
  if (me.status === 401) { // a password link, not signed in (or the sign-in ran out)
    res.writeHead(401, { ...PAGE_HEADERS, 'cache-control': 'no-store' }).end(renderLocked(kind, value, false));
    return true;
  }
  if (me.status !== 200 || !me.body) return false; // Immich is down: the old proxy says so
  const buckets = await albumBuckets(me.body, q, token);
  if (!buckets) return false;
  const view = shareView(me.body, buckets);
  if (!view) return false;
  // A password link's page is the visitor's own: never kept by a cache
  res.writeHead(200, token ? { ...PAGE_HEADERS, 'cache-control': 'private, no-store' } : PAGE_HEADERS).end(renderPage(view, ORIGIN));
  return true;
}

/** The password form: sign in with Immich, unlock the old proxy too (it serves the files), then back to the page. */
async function unlock(req: IncomingMessage, res: ServerResponse) {
  const form = new URLSearchParams(await readForm(req)), kind = form.get('kind'), value = form.get('value') ?? '', password = form.get('password') ?? '';
  if ((kind !== 'slug' && kind !== 'key') || !/^[A-Za-z0-9_-]{1,200}$/.test(value)) {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad request');
    return;
  }
  const address = clientAddress(req, IP_HEADER), link = `${kind}:${value}`;
  const wait = tries.begin(address, link);
  if (wait) { tooMany(res, wait, renderLocked(kind, value, true, Math.ceil(wait / 60))); return; }
  const q = `${kind}=${encodeURIComponent(value)}`;
  let token: string | undefined, me: { status: number; body: SharedLink } | null = null;
  try {
    const login = await fetch(`${IMMICH}/shared-links/login?${q}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }), signal: AbortSignal.timeout(15_000) });
    if (login.status >= 500) throw new Error(`login ${login.status}`);
    token = login.headers.getSetCookie().map((c) => c.match(/^immich_shared_link_token=([^;]+)/)?.[1]).find(Boolean);
    me = token ? await immich<SharedLink>(`/shared-links/me?${q}`, token) : null;
    if (me && me.status >= 500) throw new Error(`me ${me.status}`);
  } catch (e) { tries.failed(address, link); throw e; } // Immich down: not a guess
  if (!token || me?.status !== 200 || !me.body?.key) {
    res.writeHead(401, { ...PAGE_HEADERS, 'cache-control': 'no-store' }).end(renderLocked(kind, value, true));
    return;
  }
  tries.right(address, link);
  const key = me.body.key;
  // The old proxy keeps its own unlock in its own cookie; the visitor's cookies go along so earlier unlocks stay
  const old = await fetch(`${OLD_PROXY}/share/unlock`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', ...(req.headers.cookie && { cookie: req.headers.cookie }) }, body: JSON.stringify({ key, password }) });
  const page = kind === 'slug' ? `/s/${value}` : `/share/${value}`;
  res.writeHead(303, { location: page, 'cache-control': 'no-store',
    'set-cookie': [...new Set([value, key])].map((v) => unlockCookie(v, token)).concat(old.headers.getSetCookie()) }).end();
}

/** An album share's listing, month by month (none for a share of chosen photos); null if Immich didn't give it. */
async function albumBuckets(link: SharedLink & { album?: { id: string } }, q: string, token?: string) {
  if (link.type !== 'ALBUM' || !link.album) return [];
  const album = `albumId=${link.album.id}&${q}`;
  const list = await immich<{ timeBucket: string }[]>(`/timeline/buckets?${album}`, token);
  if (list.status !== 200 || !Array.isArray(list.body)) return null;
  const months = await Promise.all(list.body.map((b) => immich<BucketAssets>(`/timeline/bucket?${album}&timeBucket=${encodeURIComponent(b.timeBucket)}`, token)));
  return months.some((m) => m.status !== 200 || !m.body) ? null : months.map((m) => m.body);
}

/** Checksums worked out for zips already sent, so a download that continues needn't read its earlier files again. */
const zipCrcs = new Map<string, number>(); // ponytail: in memory; after a restart a continued download re-reads them

/**
 * What a zip holds, kept so a download that continues (a phone retries every few seconds on a bad line) starts at once
 * instead of asking Immich about every file again. Only reused for a continuation, or for the GET right after a HEAD;
 * a new download always looks again, so it has what the share has now.
 */
type Manifest = { entries: Entry[]; etag: string; at: number };
const manifests = new Map<string, Manifest>(); // oldest first
const RESUME_MS = 12 * 3_600_000, FRESH_MS = 2 * 60_000, MANIFESTS = 200;

/** The files for Download all (ids null) or a choice: their names, sizes and dates, one HEAD per file. */
async function manifest(link: SharedLink & { album?: { id: string } }, raw: string | null, q: string, token?: string): Promise<Manifest | null> {
  const buckets = await albumBuckets(link, q, token), catalog = buckets && zipCatalog(link, buckets);
  if (!catalog) return null;
  const ids = raw === null ? [...catalog.keys()] : zipIds(raw);
  if (!ids?.length || !ids.every((id) => catalog.has(id))) return null; // only what the page shows
  const found: { name: string; size: number }[] = [];
  for (let i = 0; i < ids.length; i += 20) { // 20 at a time: an album can be thousands
    found.push(...await Promise.all(ids.slice(i, i + 20).map(async (id) => {
      // The original's own headers carry its size and name, so the asset itself needn't be asked for too
      const head = await fetch(`${IMMICH}/assets/${id}/original?${q}`, { method: 'HEAD', headers: unlocked(token), signal: AbortSignal.timeout(15_000) });
      const size = Number(head.headers.get('content-length'));
      if (!head.ok || !Number.isSafeInteger(size)) throw Object.assign(new Error('not downloadable'), { status: head.status });
      return { name: fileName(head.headers.get('content-disposition'), id), size };
    })));
  }
  const names = zipNames(found.map((f) => f.name));
  const entries: Entry[] = found.map((f, i) => ({ id: ids[i], name: names[i], size: f.size, date: catalog.get(ids[i])! }));
  const etag = `"z${createHash('sha256').update('2').update(JSON.stringify(entries)).digest('hex').slice(0, 24)}"`;
  return { entries, etag, at: Date.now() };
}

/**
 * The chosen photos as one zip, for a plain link (a phone's download manager fetches the address again, without any
 * form). Built here, not by the old proxy, so it has a size (a progress bar) and can continue after a dropped
 * connection. Immich, asked with the visitor's key, checks each photo is in the share and downloads are allowed.
 */
async function zip(key: string, req: IncomingMessage, res: ServerResponse) {
  const raw = new URL(req.url!, 'http://x').searchParams.get('ids'); // none: Download all, everything the page shows
  const token = tokenFor(req, key), q = `key=${encodeURIComponent(key)}`;
  // Asked every time, cached zip or not: a link taken down or run out stops its downloads too
  const me = await immich<SharedLink & { album?: { albumName: string; id: string } }>(`/shared-links/me?${q}`, token);
  if (me.status !== 200 || !me.body) throw Object.assign(new Error(`shared link ${me.status}`), { status: me.status >= 400 && me.status < 500 ? 403 : 502 });
  const at = createHash('sha256').update(`${key}\n${token ?? ''}\n${raw ?? '*'}`).digest('hex');
  let m = manifests.get(at);
  if (!m || Date.now() - m.at >= (req.headers.range ? RESUME_MS : FRESH_MS)) {
    const fresh = await manifest(me.body, raw, q, token);
    if (!fresh) { res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad request'); return; }
    m = fresh;
  }
  manifests.delete(at); manifests.set(at, m); // to the back: kept while it's being used
  if (manifests.size > MANIFESTS) manifests.delete(manifests.keys().next().value!);
  const { entries, etag } = m, total = zipSize(entries);
  const from = rangeStart(req.headers.range, req.headers['if-range'] as string | undefined, etag, total);
  if (from === null) { res.writeHead(416, { 'content-range': `bytes */${total}` }).end(); return; }
  const title = (me.body.description || me.body.album?.albumName || 'Photos').replace(/[\\/:*?"<>|\p{Cc}]/gu, '').trim() || 'Photos';
  res.writeHead(from ? 206 : 200, {
    'content-type': 'application/zip', 'content-length': String(total - from), 'accept-ranges': 'bytes', etag,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(title)}.zip`, 'cache-control': 'private, no-cache',
    ...(from && { 'content-range': `bytes ${from}-${total - 1}/${total}` }),
  });
  if (req.method === 'HEAD') { res.end(); return; }
  if (zipCrcs.size > 200_000) zipCrcs.clear();
  const open = async (e: Entry) => {
    const r = await fetch(`${IMMICH}/assets/${e.id}/original?${q}`, { headers: unlocked(token) });
    if (!r.ok || !r.body) throw new Error(`original ${r.status}`);
    return r.body as unknown as AsyncIterable<Uint8Array>;
  };
  // A failure part way cuts the download short; the phone can continue it from where it stopped
  stream(Readable.from(zipFrom(entries, from, open, zipCrcs)), res);
}

// Every spelling the old proxy's router would take for it (it ignores case, a trailing slash and %-escapes)
const isOldUnlock = (url: string) => {
  let p = url.split('?')[0];
  try { p = decodeURIComponent(p); } catch { /* left as it is */ }
  return p.toLowerCase().replace(/\/{2,}/g, '/').replace(/\/$/, '') === '/share/unlock';
};
/**
 * The old proxy's own unlock (its password page posts here). It only keeps the password for later requests to check,
 * so each one is counted as a try, right or wrong: without this it would be a way round the limit above.
 */
async function oldUnlock(req: IncomingMessage, res: ServerResponse) {
  const raw = await readForm(req), json = /^application\/json\b/i.test(req.headers['content-type'] ?? '');
  let key: unknown;
  try { key = json ? JSON.parse(raw)?.key : new URLSearchParams(raw).get('key'); } catch { /* the old proxy answers it */ }
  const wait = tries.begin(clientAddress(req, IP_HEADER), `key:${typeof key === 'string' ? key : ''}`);
  if (wait) { tooMany(res, wait); return; }
  const r = await fetch(`${OLD_PROXY}/share/unlock`, { method: 'POST', redirect: 'manual', body: raw, signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': req.headers['content-type'] ?? 'text/plain', ...(req.headers.cookie && { cookie: req.headers.cookie }) } });
  res.writeHead(r.status, { 'cache-control': 'no-store', 'set-cookie': r.headers.getSetCookie() }).end(await r.text());
}

const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'accept-encoding', 'content-length']);
/** Hand the request to the old proxy as it is: range requests, zips and headers stream straight through. */
async function passThrough(req: IncomingMessage, res: ServerResponse) {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => !HOP.has(k) && typeof v === 'string')) as Record<string, string>;
  const hasBody = !['GET', 'HEAD'].includes(req.method ?? 'GET');
  // identity: fetch would otherwise unzip a compressed reply and leave a wrong content-length on it
  const r = await fetch(OLD_PROXY + req.url, { method: req.method, headers: { ...headers, 'accept-encoding': 'identity' },
    body: hasBody ? Readable.toWeb(req) as ReadableStream : undefined, duplex: 'half', redirect: 'manual' } as RequestInit);
  const out: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => { if (k !== 'transfer-encoding' && k !== 'connection' && k !== 'set-cookie') out[k] = v; });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) out['set-cookie'] = cookies;
  res.writeHead(r.status, out);
  if (r.body && req.method !== 'HEAD') stream(Readable.fromWeb(r.body as any), res); else res.end();
}

createServer(async (req, res) => {
  // Parsed once, before anything can fail: only an origin-form path ("/...") is ever passed on or logged
  let to: Route;
  try {
    if (!req.url?.startsWith('/')) throw new Error('not a path');
    to = route(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad request');
    return;
  }
  try {
    if (to.kind === 'static') {
      res.writeHead(200, { 'content-type': TYPES[to.value.split('.').pop()!], 'cache-control': 'public, max-age=300' }).end(files[to.value]);
      return;
    }
    if (to.kind === 'still' || to.kind === 'motion') {
      // Immich checks the asset is in this share; the key (and any password sign-in) is the visitor's own
      const token = tokenFor(req, to.key), key = encodeURIComponent(to.key);
      const path = to.kind === 'still' ? `/assets/${to.id}/thumbnail?size=preview&key=${key}` : `/assets/${to.id}/video/playback?key=${key}`;
      const range = to.kind === 'motion' && req.headers.range;
      const r = await fetch(IMMICH + path, { headers: { ...unlocked(token), ...(range && { range }) }, signal: AbortSignal.timeout(30_000) });
      const out: Record<string, string> = { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream',
        'cache-control': !r.ok ? 'no-store' : token ? 'private, max-age=3600' : 'public, max-age=86400' };
      for (const h of ['content-length', 'content-range', 'accept-ranges']) { const v = r.headers.get(h); if (v) out[h] = v; }
      res.writeHead(r.status, out);
      if (r.body && req.method !== 'HEAD') stream(Readable.fromWeb(r.body as any), res); else res.end();
      return;
    }
    if (to.kind === 'unlock' && req.method === 'POST') { await unlock(req, res); return; }
    if (req.method === 'POST' && isOldUnlock(req.url!)) { await oldUnlock(req, res); return; }
    if (to.kind === 'zip' && (req.method === 'GET' || req.method === 'HEAD')) { await zip(to.key, req, res); return; }
    if ((to.kind === 'slug' || to.kind === 'key') && (req.method === 'GET' || req.method === 'HEAD') && await sharePage(to.kind, to.value, req, res)) return;
    await passThrough(req, res);
  } catch (e) {
    // The kind of request only: addresses carry share keys, which are as good as the link itself
    const status = (e as { status?: number }).status;
    if (status && status >= 400 && status < 500 && !res.headersSent) { res.writeHead(status === 401 || status === 403 ? 403 : status === 413 ? 413 : 400, { 'content-type': 'text/plain' }).end('Not available'); return; }
    console.error('share:', req.method, to.kind, (e as Error).message);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end('The photos are unavailable right now. Try again in a minute.');
    else res.destroy();
  }
}).listen(PORT, () => {
  console.log(`share pages on :${PORT}, old proxy ${OLD_PROXY}`);
  if (!ORIGIN) console.warn('PUBLIC_BASE_URL is not set: link previews will have no picture');
});
