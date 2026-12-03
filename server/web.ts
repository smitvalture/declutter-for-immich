// Everything only the web app (PWA) needs: its sign-in cookie, its files, and web push. Retiring the web app
// means deleting this file (and server/push.ts) and their wiring — see docs/2026-11-28-declutter-native-design.md.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import type { PushSub, Store } from './db.ts';
import { HttpError, decode, readJson, send, stream } from './http.ts';
import { message, sendNudge, type Send } from './push.ts';
import { fmtTime, localClock, scheduleTimes, type Meta } from './schedule.ts';

export const COOKIE = 'dc_session';
export const sessionCookie = (token: string, maxAge: number) => `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
export const cookieToken = (req: IncomingMessage) => req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

/** The app's files; any other path gets index.html (the app routes itself). */
export function serveStatic(staticDir: string, res: ServerResponse, pathname: string) {
  const safe = normalize(decode(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(staticDir, safe);
  if (!file.startsWith(staticDir) || !statSync(file, { throwIfNoEntry: false })?.isFile()) file = join(staticDir, 'index.html');
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return send(res, 404, { error: 'Not found' });
  const immutable = file.startsWith(join(staticDir, 'assets'));
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  stream(createReadStream(file), res);
}

// The browsers' push services (Chrome/Android, Firefox, Safari, Edge). The server never posts anywhere else.
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
const CHROME_PUSH = /^jmt\d+\.google\.com$/; // Chrome's current push hosts, e.g. jmt17.google.com
const MAX_SUBS = 10;

/** A browser push subscription, checked: https, on a known push service, with its keys. */
function pushSub(x: any): PushSub | null {
  if (typeof x?.endpoint !== 'string' || typeof x.keys?.p256dh !== 'string' || typeof x.keys?.auth !== 'string') return null;
  let url: URL;
  try { url = new URL(x.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || !(CHROME_PUSH.test(url.hostname) || PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`)))) return null;
  return { endpoint: x.endpoint, keys: { p256dh: x.keys.p256dh, auth: x.keys.auth } };
}

/** The web push routes (/api/push/key, subscribe, send, unsubscribe): true when it answered the request. */
export function webPushRoutes({ store, push, server, tz }: { store: Store; push: { publicKey: string; send: Send }; server: Meta; tz: string }) {
  return async (req: IncomingMessage, res: ServerResponse, p: string): Promise<boolean> => {
    if (req.method === 'GET' && p === '/api/push/key') { send(res, 200, { publicKey: push.publicKey }); return true; }
    if (req.method === 'POST' && p === '/api/push/subscribe') {
      const sub = pushSub((await readJson(req)).subscription);
      if (!sub) throw new HttpError(400, 'subscription from a browser push service required');
      const known = store.subs();
      const again = known.some((k) => k.endpoint === sub.endpoint); // the app re-sends its subscription each time it opens
      if (known.length >= MAX_SUBS && !again) throw new HttpError(409, 'Too many devices have reminders on');
      store.addSub(sub);
      // Only new cards from now on — also when reminders come back on after a break with no device subscribed.
      if (store.getMeta('last_nudge_seq') === null || !known.length) store.setMeta('last_nudge_seq', String(store.maxSeq()));
      // The confirmation's outcome isn't reported back; a dead subscription is dropped by the next nudge.
      if (!again) await push.send(sub, message(`Daily reminder is on. You’ll hear from me at ${fmtTime(scheduleTimes(server).remindAt)} when there’s something new.`)).catch(() => {});
      send(res, 200, {});
      return true;
    }
    if (req.method === 'POST' && p === '/api/push/send') {
      await readJson(req); // JSON content-type only: no cross-site form posts
      send(res, 200, await sendNudge({ store, send: push.send, today: localClock(new Date(), tz).date, manual: true }));
      return true;
    }
    if (req.method === 'POST' && p === '/api/push/unsubscribe') {
      const { endpoint } = await readJson(req);
      if (typeof endpoint !== 'string') throw new HttpError(400, 'endpoint required');
      store.removeSub(endpoint);
      send(res, 200, {});
      return true;
    }
    return false;
  };
}
