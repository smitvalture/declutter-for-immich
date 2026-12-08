// Public share pages (share.smitvalture.in/s/...): our gallery, viewer and upload sheet in front of immich-public-proxy.
// No API key: Immich is asked with the visitor's own share slug or key. Files, zips, password shares and anything
// else pass through to the old proxy untouched. Run from the declutter image: node share/main.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { stream } from '../server/http.ts';
import { renderMissing, renderPage, route, shareView, type BucketAssets, type Route, type SharedLink } from './view.ts';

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

async function immich<T>(path: string): Promise<{ status: number; body: T }> {
  const r = await fetch(IMMICH + path, { signal: AbortSignal.timeout(15_000) });
  return { status: r.status, body: await r.json().catch(() => null) as T };
}

/** The page for /s/<slug> or /share/<key>: true when answered, false to leave it to the old proxy. */
async function sharePage(kind: 'slug' | 'key', value: string, res: ServerResponse): Promise<boolean> {
  const q = `${kind}=${encodeURIComponent(value)}`;
  const me = await immich<SharedLink & { message?: string; album?: { id: string } }>(`/shared-links/me?${q}`);
  if (me.status === 401 && /invalid share/i.test(me.body?.message ?? '')) {
    res.writeHead(404, PAGE_HEADERS).end(renderMissing());
    return true;
  }
  if (me.status !== 200 || !me.body) return false; // a password, or Immich is down: the old proxy has pages for both
  const buckets: BucketAssets[] = [];
  if (me.body.type === 'ALBUM' && me.body.album) {
    const album = `albumId=${me.body.album.id}&${q}`;
    const list = await immich<{ timeBucket: string }[]>(`/timeline/buckets?${album}`);
    if (list.status !== 200 || !Array.isArray(list.body)) return false;
    for (const b of list.body) {
      const r = await immich<BucketAssets>(`/timeline/bucket?${album}&timeBucket=${encodeURIComponent(b.timeBucket)}`);
      if (r.status !== 200) return false;
      buckets.push(r.body);
    }
  }
  const view = shareView(me.body, buckets);
  if (!view) return false;
  res.writeHead(200, PAGE_HEADERS).end(renderPage(view, ORIGIN));
  return true;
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
    if (to.kind === 'still') {
      // Immich checks the asset is in this share; the key is the visitor's own, from the address
      const r = await fetch(`${IMMICH}/assets/${to.id}/thumbnail?size=preview&key=${encodeURIComponent(to.key)}`, { signal: AbortSignal.timeout(30_000) });
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream',
        'cache-control': r.ok ? 'public, max-age=86400' : 'no-store' });
      if (r.body) stream(Readable.fromWeb(r.body as any), res); else res.end();
      return;
    }
    if ((to.kind === 'slug' || to.kind === 'key') && (req.method === 'GET' || req.method === 'HEAD') && await sharePage(to.kind, to.value, res)) return;
    await passThrough(req, res);
  } catch (e) {
    // The kind of request only: addresses carry share keys, which are as good as the link itself
    console.error('share:', req.method, to.kind, (e as Error).message);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end('The photos are unavailable right now. Try again in a minute.');
    else res.destroy();
  }
}).listen(PORT, () => console.log(`share pages on :${PORT}, old proxy ${OLD_PROXY}`));
