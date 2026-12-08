import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Account, Accounts } from './accounts.ts';
import { ImmichError, type ImmichAuth } from './immich.ts';
import { HttpError, hostAllowed, readJson, send } from './http.ts';
import { cookieToken, serveStatic, sessionCookie } from './web.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
export type Person = { id: string; name: string; enabled: boolean; isAdmin: boolean; freedBytes: number; deleted: number; cards: number };

const YEAR = 365 * 24 * 3600;
const MAX_FAILS = 5, FAIL_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_BYTES = 4096;
const bearerToken = (req: IncomingMessage) => req.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1];
const meOf = (a: Account) => ({ name: a.name, isAdmin: a.isAdmin, enabled: a.enabled });

/**
 * Sign-in in front of the app: each person signs in with their Immich account and gets their own Declutter
 * (`handlerFor`: their store and their Immich key). The app's own files load without signing in.
 */
export function createApp({ accounts, auth, keyWorks, dbFileFor, handlerFor, people, staticDir, onShareUpload, shareHookSecret = '' }: {
  accounts: Accounts;
  auth: Pick<ImmichAuth, 'login' | 'createKey' | 'logout'>;
  keyWorks: (apiKey: string) => Promise<boolean>; // a saved key Immich still accepts is reused
  dbFileFor: (immichId: string, isAdmin: boolean) => string; // a new person's own database file
  handlerFor: (a: Account) => Handler;
  people: () => Person[];
  staticDir: string;
  // The upload service's message for a file family added through a share. It calls from the docker network
  // (Host: declutter:4747), so this one path skips the host check; it must carry the secret both share
  // (SHARE_HOOK_SECRET), and the photo it names is still checked with Immich. No secret set: the hook is off.
  onShareUpload?: (body: unknown) => Promise<unknown>;
  shareHookSecret?: string;
}): Handler {
  // ponytail: in memory, so a restart forgets failures; enough to stop guessing over the tailnet. Uncapped: it only
  // grows with wrong passwords from inside the tailnet, and clearing it would let a flood reset a real account's count.
  const fails = new Map<string, { n: number; since: number }>();
  const want = Buffer.from(`Bearer ${shareHookSecret}`);
  const hookAllowed = (header = '') => {
    const got = Buffer.from(header); // compared as bytes: a header with other characters can't trip the length check
    return shareHookSecret.length >= 16 && got.length === want.length && timingSafeEqual(got, want);
  };

  async function login(req: IncomingMessage, res: ServerResponse) {
    const { email, password, client } = await readJson(req, LOGIN_MAX_BYTES); // before sign-in: kept small
    const app = client === 'app'; // the native app keeps a token; the web app gets the cookie
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) throw new HttpError(400, 'Email and password required');
    // Counted per account, not per address: behind tailscale serve every request comes from the same proxy, and
    // X-Forwarded-For is whatever the client says.
    const account = email.trim().toLowerCase();
    const f = fails.get(account);
    if (f && Date.now() - f.since > FAIL_WINDOW_MS) fails.delete(account);
    const g = fails.get(account) ?? { n: 0, since: Date.now() };
    if (g.n >= MAX_FAILS) throw new HttpError(429, 'Too many tries. Wait 15 minutes, then try again.');
    fails.set(account, { n: g.n + 1, since: g.since }); // counted before asking Immich, so tries sent together count too
    let s;
    try { s = await auth.login(email.trim(), password); } catch (e) {
      if (e instanceof ImmichError && (e.status === 400 || e.status === 401)) throw new HttpError(401, 'Wrong email or password');
      const now = fails.get(account); // not a wrong password (Immich down): don't count it
      if (now) fails.set(account, { ...now, n: now.n - 1 });
      throw e;
    }
    let a: Account;
    try {
      const known = accounts.get(s.id);
      const apiKey = known && (await keyWorks(known.apiKey)) ? known.apiKey : await auth.createKey(s.token);
      a = accounts.signIn({ id: s.id, name: s.name, isAdmin: s.isAdmin, apiKey, dbFile: known?.dbFile ?? dbFileFor(s.id, s.isAdmin) });
    } finally {
      auth.logout(s.token).catch(() => {}); // the key is all Declutter keeps; the Immich session ends here
    }
    fails.delete(account);
    const token = accounts.newSession(a.id, app ? 'app' : 'web');
    if (app) return send(res, 200, { ...meOf(a), token });
    res.setHeader('set-cookie', sessionCookie(token, YEAR));
    return send(res, 200, meOf(a));
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const p = new URL(req.url ?? '/', 'http://local').pathname;
    if (req.method === 'POST' && p === '/api/hooks/share-upload' && onShareUpload) {
      if (!hookAllowed(req.headers.authorization)) return send(res, 401, { error: 'Not allowed' }); // before reading the body
      await onShareUpload(await readJson(req));
      return send(res, 200, {}); // the same answer either way: the caller learns nothing
    }
    if (!hostAllowed(req.headers.host)) return send(res, 403, { error: 'Forbidden host' });
    if (req.method === 'GET' && !p.startsWith('/api/') && !p.startsWith('/media/')) return serveStatic(staticDir, res, p);
    if (req.method === 'POST' && p === '/api/login') return login(req, res);
    const token = bearerToken(req) ?? cookieToken(req); // the app's header first, else the web app's cookie
    const me = token ? accounts.userOf(token) : undefined;
    if (req.method === 'POST' && p === '/api/logout') {
      await readJson(req); // JSON only: no cross-site form posts
      if (token) accounts.endSession(token);
      res.setHeader('set-cookie', sessionCookie('', 0));
      return send(res, 200, {});
    }
    if (!me) return send(res, 401, { error: 'Sign in first' });
    if (req.method === 'GET' && p === '/api/me') return send(res, 200, meOf(me));
    if (!me.enabled) return send(res, 403, { error: 'Waiting for the admin to turn on Declutter for you' });

    if (p.startsWith('/api/admin/')) {
      if (!me.isAdmin) throw new HttpError(403, 'Only the admin can do that');
      if (req.method === 'GET' && p === '/api/admin/people') return send(res, 200, { items: people() });
      const m = p.match(/^\/api\/admin\/people\/([^/]+)$/);
      if (req.method === 'POST' && m) {
        const { enabled } = await readJson(req);
        if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
        if (!accounts.get(m[1])) throw new HttpError(404, 'No such person');
        if (m[1] === me.id && !enabled) throw new HttpError(400, 'You can’t turn yourself off');
        accounts.setEnabled(m[1], enabled);
        return send(res, 200, { items: people() });
      }
      return send(res, 404, { error: 'Not found' });
    }
    return handlerFor(me)(req, res);
  }

  return (req, res) => {
    route(req, res).catch((e) => {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof ImmichError) { console.error(e.message); return send(res, 502, { error: 'Immich unavailable' }); }
      console.error('Unhandled', e);
      if (!res.headersSent) send(res, 500, { error: 'Server error' });
    });
  };
}
