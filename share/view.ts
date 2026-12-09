// What a public share page shows, and its HTML. Pure functions; share/main.ts does the fetching and serving.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Cloudflare keeps share.js/.css for 4 hours whatever we say, so pages ask for this release's copy by its content
const V = createHash('sha256').update(readFileSync(new URL('static/share.css', import.meta.url)))
  .update(readFileSync(new URL('static/share.js', import.meta.url))).digest('hex').slice(0, 8);

/** The parts of Immich's `GET /shared-links/me` this page uses. */
export type SharedLink = {
  key: string; type: 'ALBUM' | 'INDIVIDUAL'; description: string | null; slug: string | null; password: string | null;
  allowDownload: boolean; allowUpload: boolean; expiresAt: string | null;
  assets: { id: string; type: string; width?: number | null; height?: number | null; duration?: number | string | null;
    fileCreatedAt: string; localDateTime?: string; isTrashed?: boolean; livePhotoVideoId?: string | null }[];
  album?: { albumName: string; albumThumbnailAssetId: string | null };
};
/** One `GET /timeline/bucket` reply: columns, one entry per asset. fileCreatedAt has no zone and is UTC. */
export type BucketAssets = { id: string[]; isImage: boolean[]; ratio: number[]; duration: (number | null)[];
  fileCreatedAt: string[]; localOffsetHours?: number[]; isTrashed: boolean[]; livePhotoVideoId?: (string | null)[] };

/** motion: a Live Photo's moving part (its own asset id), when it has one. */
export type Item = { id: string; video: boolean; ratio: number; duration: number | null; at: string; motion?: string };
export type ShareView = { title: string; key: string; items: Item[]; cover: string; single: boolean; summary: string;
  dates: string; download: boolean; uploadUrl: string | null; expiresAt: string | null };

export type Route = { kind: 'slug' | 'key' | 'static'; value: string } | { kind: 'still' | 'motion'; key: string; id: string }
  | { kind: 'unlock' } | { kind: 'zip'; key: string } | { kind: 'proxy' };
const STATIC = new Set(['share.css', 'share.js']);
/** Which requests get the new pages; anything else (files, zips, old links) goes to the old proxy. */
export function route(path: string): Route {
  let m = path.match(/^\/s\/([A-Za-z0-9_-]+)\/?$/);
  if (m) return { kind: 'slug', value: m[1] };
  m = path.match(/^\/share\/([A-Za-z0-9_-]+)\/?$/);
  if (m && m[1] !== 'static') return { kind: 'key', value: m[1] };
  // still: a frame at preview size (the old proxy's /preview of a video is the whole video). motion: a Live Photo's video.
  m = path.match(/^\/share-web\/(still|motion)\/([A-Za-z0-9_-]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/);
  if (m) return { kind: m[1] as 'still' | 'motion', key: m[2], id: m[3] };
  if (path === '/share-web/unlock') return { kind: 'unlock' };
  // The chosen photos as one zip, from a plain link (?ids=a,b,c): a phone's download manager fetches links again
  m = path.match(/^\/share-web\/zip\/([A-Za-z0-9_-]+)$/);
  if (m) return { kind: 'zip', key: m[1] };
  m = path.match(/^\/share-web\/([a-z.]+)$/);
  if (m && STATIC.has(m[1])) return { kind: 'static', value: m[1] };
  return { kind: 'proxy' };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The asset ids in a zip link's ?ids=, each once; null for anything malformed, empty, or over 500 (the link's length). */
export function zipIds(ids: string | null): string[] | null {
  const list = [...new Set((ids ?? '').split(','))];
  return ids && list.length <= 500 && list.every((id) => UUID.test(id)) ? list : null;
}

/** Milliseconds from a number, or from an older Immich's "0:00:26.017". */
const ms = (d: number | string | null | undefined) => {
  if (typeof d === 'number') return d;
  const m = typeof d === 'string' ? d.match(/^(\d+):(\d+):([\d.]+)$/) : null;
  return m ? Math.round(((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000) : null;
};
const utc = (s: string) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "6 Dec 2026", "6 – 9 Dec 2026", "28 Nov – 2 Dec 2026", in the server's time zone. */
function dateSpan(items: Item[]) {
  const t = items.map((i) => utc(i.at).getTime()).filter(Number.isFinite);
  if (!t.length) return '';
  const part = (d: number) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    .formatToParts(d).map((p) => [p.type, p.value]));
  const [a, b] = [part(Math.min(...t)), part(Math.max(...t))];
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} – ${b.day} ${b.month} ${b.year}`;
  if (a.month !== b.month) return `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
  return a.day === b.day ? `${a.day} ${a.month} ${a.year}` : `${a.day} – ${b.day} ${b.month} ${b.year}`;
}

const withMotion = (it: Item, motion: string | null | undefined): Item => (motion ? { ...it, motion } : it);

/** The page for a share (a password one once it's unlocked), or null for one with nothing in it. */
export function shareView(link: SharedLink, buckets: BucketAssets[] = []): ShareView | null {
  const items: Item[] = link.type === 'ALBUM'
    ? buckets.flatMap((b) => b.id.map((id, i) => b.isTrashed[i] ? null : withMotion({ id, video: !b.isImage[i], ratio: b.ratio[i] || 1,
      duration: b.duration[i] ?? null, at: b.fileCreatedAt[i] }, b.livePhotoVideoId?.[i]))).filter((i): i is Item => !!i)
    : link.assets.filter((a) => !a.isTrashed).map((a) => withMotion({ id: a.id, video: a.type === 'VIDEO',
      ratio: a.width && a.height ? +(a.width / a.height).toFixed(4) : 1, duration: a.type === 'VIDEO' ? ms(a.duration) : null,
      at: a.fileCreatedAt }, a.livePhotoVideoId));
  if (!items.length) return null;
  const videos = items.filter((i) => i.video).length, photos = items.length - videos;
  const thumb = link.album?.albumThumbnailAssetId;
  return {
    title: link.description?.trim() || link.album?.albumName || 'Shared photos', key: link.key, items,
    cover: items.some((i) => i.id === thumb) ? thumb! : items[0].id, single: items.length === 1,
    summary: [photos && plural(photos, 'photo'), videos && plural(videos, 'video')].filter(Boolean).join(' · '),
    dates: dateSpan(items), download: link.allowDownload, expiresAt: link.expiresAt,
    uploadUrl: !link.allowUpload ? null : link.slug ? `/upload/s/${link.slug}/upload` : `/upload/share/${link.key}/upload`,
  };
}

/**
 * What Download all and a choice can zip: each photo's id and when it was taken, as the clock where it was taken read
 * (a zip's file times have no zone), in the page's order. From the listing the page is made of, so no per-photo asking.
 */
export function zipCatalog(link: SharedLink, buckets: BucketAssets[] = []): Map<string, Date> | null {
  const taken = new Map<string, Date>();
  if (link.type === 'ALBUM') {
    for (const b of buckets) b.id.forEach((id, i) => taken.set(id,
      new Date(utc(b.fileCreatedAt[i]).getTime() + (b.localOffsetHours?.[i] ?? 0) * 3_600_000)));
  } else for (const a of link.assets) taken.set(a.id, utc(a.localDateTime ?? a.fileCreatedAt));
  const items = shareView(link, buckets)?.items;
  return items ? new Map(items.map((i) => [i.id, taken.get(i.id)!])) : null;
}

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ENT[c]);
/** JSON for a <script type="application/json">: no character in it can end the element. */
const inert = (v: unknown) => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const head = (title: string, extra = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0d0c0b"><meta name="robots" content="noindex">
<title>${esc(title)}</title>${extra}
<link rel="icon" href="/share/static/favicon.ico">
<link rel="stylesheet" href="/share-web/share.css?v=${V}">
</head>`;

export function renderPage(v: ShareView, origin: string) {
  // og:image must be absolute, so without a public origin there's no preview picture (and a plain card)
  const cover = origin ? [['og:image', `${origin}/share-web/still/${v.key}/${v.cover}`]] : [];
  const meta = [['og:title', v.title], ['og:description', v.summary], ...cover, ['og:type', 'website']]
    .map(([p, c]) => `\n<meta property="${p}" content="${esc(c)}">`).join('') +
    `\n<meta name="twitter:card" content="${origin ? 'summary_large_image' : 'summary'}">`;
  return `${head(v.title, meta)}
<body class="${v.single ? 'single' : 'album'}">
<header class="bar" id="bar">
  <span class="bar-title">${esc(v.title)}</span>
  <span class="bar-actions" id="bar-actions"></span>
</header>
<section class="hero" id="hero">
  <img class="hero-bg" src="/share-web/still/${esc(v.key)}/${esc(v.cover)}" alt="">
  <div class="hero-text">
    <p class="eyebrow">${esc([v.dates, v.summary].filter(Boolean).join(' · '))}</p>
    <h1>${esc(v.title)}</h1>
    <div class="actions" id="actions"></div>
  </div>
</section>
<main id="main"></main>
<footer class="foot">Shared from Immich</footer>
<noscript><p class="foot">Turn on JavaScript to see the photos.</p></noscript>
<script type="application/json" id="share-data">${inert(v)}</script>
<script type="module" src="/share-web/share.js?v=${V}"></script>
</body></html>`;
}

/** A password link: the form posts to share/main.ts, which signs the visitor in and sends them back here. No script needed. */
/** `waitMinutes`: too many tries at this link (or from this visitor); the form stays, for after the wait. */
export const renderLocked = (kind: 'slug' | 'key', value: string, wrong: boolean, waitMinutes = 0) => `${head('Enter the password')}
<body class="missing"><main class="empty">
  <h1>This link has a password</h1>
  <p>${waitMinutes ? `Too many tries. Wait ${waitMinutes === 1 ? 'a minute' : `${waitMinutes} minutes`}, then try again.`
    : wrong ? 'That password didn’t work. Try again.' : 'Ask the person who shared it if you don’t have it.'}</p>
  <form method="post" action="/share-web/unlock" class="unlock">
    <input type="hidden" name="kind" value="${kind}"><input type="hidden" name="value" value="${esc(value)}">
    <input type="password" name="password" autocomplete="current-password" aria-label="Password" placeholder="Password" required autofocus>
    <button class="btn btn-primary" type="submit">Open</button>
  </form>
</main></body></html>`;

export const renderMissing = () => `${head('Link not found')}
<body class="missing"><main class="empty">
  <h1>This link has expired or doesn’t exist</h1>
  <p>Ask the person who shared it to send a new one.</p>
</main></body></html>`;
