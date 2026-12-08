// Public share pages (share.smitvalture.in/s/...): our gallery, viewer and upload sheet in front of immich-public-proxy.
// No API key: Immich is asked with the visitor's own share slug or key (and, for a password link, the sign-in the
// visitor got with that password). Files, zips and anything else pass through to the old proxy untouched. Run from the declutter image: node share/main.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { stream } from '../server/http.ts';
import { rangeStart, zipFrom, zipNames, zipSize, type Entry } from './zip.ts';
import { renderLocked, renderMissing, renderPage, route, zipIds, shareView, type BucketAssets, type Route, type SharedLink } from './view.ts';

const IMMICH = (process.env.IMMICH_URL ?? 'http://immich-server:2283').replace(/\/+$/, '') + '/api';
const OLD_PROXY = (process.env.IPP_URL ?? 'http://ipp:3000').replace(/\/+$/, '');
const ORIGIN = (process.env.PUBLIC_BASE_URL ?? 'https://share.smitvalture.in').replace(/\/+$/, '');
const PORT = Number(process.env.PORT ?? 3000);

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
  const buckets: BucketAssets[] = [];
  if (me.body.type === 'ALBUM' && me.body.album) {
    const album = `albumId=${me.body.album.id}&${q}`;
    const list = await immich<{ timeBucket: string }[]>(`/timeline/buckets?${album}`, token);
    if (list.status !== 200 || !Array.isArray(list.body)) return false;
    const months = await Promise.all(list.body.map((b) => immich<BucketAssets>(`/timeline/bucket?${album}&timeBucket=${encodeURIComponent(b.timeBucket)}`, token)));
    if (months.some((r) => r.status !== 200)) return false;
    buckets.push(...months.map((r) => r.body));
  }
  const view = shareView(me.body, buckets);
  if (!view) return false;
  // A password link's page is the visitor's own: never kept by a cache
  res.writeHead(200, token ? { ...PAGE_HEADERS, 'cache-control': 'private, no-store' } : PAGE_HEADERS).end(renderPage(view, ORIGIN));
  return true;
}

/** The password form: sign in with Immich, unlock the old proxy too (it serves the files), then back to the page. */
async function unlock(req: IncomingMessage, res: ServerResponse) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw new Error('form too large'); }
  const form = new URLSearchParams(raw), kind = form.get('kind'), value = form.get('value') ?? '', password = form.get('password') ?? '';
  if ((kind !== 'slug' && kind !== 'key') || !/^[A-Za-z0-9_-]{1,200}$/.test(value)) {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad request');
    return;
  }
  const q = `${kind}=${encodeURIComponent(value)}`;
  const login = await fetch(`${IMMICH}/shared-links/login?${q}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }), signal: AbortSignal.timeout(15_000) });
  const token = login.headers.getSetCookie().map((c) => c.match(/^immich_shared_link_token=([^;]+)/)?.[1]).find(Boolean);
  const me = token ? await immich<SharedLink>(`/shared-links/me?${q}`, token) : null;
  if (!token || me?.status !== 200 || !me.body?.key) {
    res.writeHead(401, { ...PAGE_HEADERS, 'cache-control': 'no-store' }).end(renderLocked(kind, value, true));
    return;
  }
  const key = me.body.key;
  // The old proxy keeps its own unlock in its own cookie; the visitor's cookies go along so earlier unlocks stay
  const old = await fetch(`${OLD_PROXY}/share/unlock`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', ...(req.headers.cookie && { cookie: req.headers.cookie }) }, body: JSON.stringify({ key, password }) });
  const page = kind === 'slug' ? `/s/${value}` : `/share/${value}`;
  res.writeHead(303, { location: page, 'cache-control': 'no-store',
    'set-cookie': [...new Set([value, key])].map((v) => unlockCookie(v, token)).concat(old.headers.getSetCookie()) }).end();
}

/** Checksums worked out for zips already sent, so a download that continues needn't read its earlier files again. */
const zipCrcs = new Map<string, number>(); // ponytail: in memory; after a restart a continued download re-reads them

/**
 * The chosen photos as one zip, for a plain link (a phone's download manager fetches the address again, without any
 * form). Built here, not by the old proxy, so it has a size (a progress bar) and can continue after a dropped
 * connection. Immich, asked with the visitor's key, checks each photo is in the share and downloads are allowed.
 */
async function zip(key: string, req: IncomingMessage, res: ServerResponse) {
  const raw = new URL(req.url!, 'http://x').searchParams.get('ids');
  const token = tokenFor(req, key), q = `key=${encodeURIComponent(key)}`;
  const me = await immich<SharedLink & { album?: { albumName: string; id: string } }>(`/shared-links/me?${q}`, token);
  // No ?ids=: Download all, everything the page shows
  const ids = raw === null ? await allIds(me.body, q, token) : zipIds(raw);
  if (!ids?.length) { res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad request'); return; }
  const found: { name: string; date: string; size: number }[] = [];
  for (let i = 0; i < ids.length; i += 20) { // 20 at a time: a choice can be 500 photos
    found.push(...await Promise.all(ids.slice(i, i + 20).map(async (id) => {
      const [a, head] = await Promise.all([
        immich<{ originalFileName: string; localDateTime: string }>(`/assets/${id}?${q}`, token),
        fetch(`${IMMICH}/assets/${id}/original?${q}`, { method: 'HEAD', headers: unlocked(token), signal: AbortSignal.timeout(15_000) })]);
      const size = Number(head.headers.get('content-length'));
      if (a.status !== 200 || !head.ok || !Number.isSafeInteger(size)) throw Object.assign(new Error('not downloadable'), { status: head.ok ? a.status : head.status });
      return { name: a.body.originalFileName, date: a.body.localDateTime, size };
    })));
  }
  const names = zipNames(found.map((f) => f.name));
  const entries: Entry[] = found.map((f, i) => ({ id: ids[i], name: names[i], size: f.size, date: new Date(f.date) }));
  const total = zipSize(entries);
  if (total >= 2 ** 32 - 1) { await oldZip(key, ids, req, res); return; } // too big for a plain zip: no progress bar, but it works
  const etag = `"z${createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0, 24)}"`;
  const from = rangeStart(req.headers.range, req.headers['if-range'] as string | undefined, etag, total);
  if (from === null) { res.writeHead(416, { 'content-range': `bytes */${total}` }).end(); return; }
  const title = (me.body?.description || me.body?.album?.albumName || 'Photos').replace(/[\\/:*?"<>|\p{Cc}]/gu, '').trim() || 'Photos';
  res.writeHead(from ? 206 : 200, {
    'content-type': 'application/zip', 'content-length': String(total - from), 'accept-ranges': 'bytes', etag,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(title)}.zip`, 'cache-control': 'private, no-cache',
    ...(from && { 'content-range': `bytes ${from}-${total - 1}/${total}` }),
  });
  if (req.method === 'HEAD') { res.end(); return; }
  if (zipCrcs.size > 50_000) zipCrcs.clear();
  const open = async (e: Entry) => {
    const r = await fetch(`${IMMICH}/assets/${e.id}/original?${q}`, { headers: unlocked(token) });
    if (!r.ok || !r.body) throw new Error(`original ${r.status}`);
    return r.body as unknown as AsyncIterable<Uint8Array>;
  };
  // A failure part way cuts the download short; the phone can continue it from where it stopped
  stream(Readable.from(zipFrom(entries, from, open, zipCrcs)), res);
}

/** Every photo and video the share's page shows, in its order. */
async function allIds(link: (SharedLink & { album?: { id: string } }) | null, q: string, token?: string) {
  if (!link) return null;
  const buckets: BucketAssets[] = [];
  if (link.type === 'ALBUM' && link.album) {
    const album = `albumId=${link.album.id}&${q}`;
    const list = await immich<{ timeBucket: string }[]>(`/timeline/buckets?${album}`, token);
    if (!Array.isArray(list.body)) return null;
    const months = await Promise.all(list.body.map((b) => immich<BucketAssets>(`/timeline/bucket?${album}&timeBucket=${encodeURIComponent(b.timeBucket)}`, token)));
    if (months.some((m) => m.status !== 200)) return null;
    buckets.push(...months.map((m) => m.body));
  }
  return shareView(link, buckets)?.items.map((i) => i.id) ?? null;
}

/** The old proxy's zip, for a choice too big for ours: it checks every id is in the share. */
async function oldZip(key: string, ids: string[], req: IncomingMessage, res: ServerResponse) {
  const r = await fetch(`${OLD_PROXY}/share/${key}/download`, { method: 'POST', body: new URLSearchParams({ assets: JSON.stringify(ids) }),
    headers: { 'accept-encoding': 'identity', ...(req.headers.cookie && { cookie: req.headers.cookie }) } }); // the cookie: a password link's unlock
  const out: Record<string, string> = { 'cache-control': 'no-store' };
  for (const h of ['content-type', 'content-disposition', 'content-length']) { const v = r.headers.get(h); if (v) out[h] = v; }
  res.writeHead(r.status, out);
  if (r.body && req.method !== 'HEAD') stream(Readable.fromWeb(r.body as any), res); else { r.body?.cancel(); res.end(); }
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
    if (to.kind === 'zip' && (req.method === 'GET' || req.method === 'HEAD')) { await zip(to.key, req, res); return; }
    if ((to.kind === 'slug' || to.kind === 'key') && (req.method === 'GET' || req.method === 'HEAD') && await sharePage(to.kind, to.value, req, res)) return;
    await passThrough(req, res);
  } catch (e) {
    // The kind of request only: addresses carry share keys, which are as good as the link itself
    const status = (e as { status?: number }).status;
    if (status && status >= 400 && status < 500 && !res.headersSent) { res.writeHead(status === 401 || status === 403 ? 403 : 400, { 'content-type': 'text/plain' }).end('Not available'); return; }
    console.error('share:', req.method, to.kind, (e as Error).message);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end('The photos are unavailable right now. Try again in a minute.');
    else res.destroy();
  }
}).listen(PORT, () => console.log(`share pages on :${PORT}, old proxy ${OLD_PROXY}`));
