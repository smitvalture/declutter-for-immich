// Talking to the Declutter server: plain TypeScript (no React Native imports), so the root test runner covers it.
import { createDemoFetch, DEMO_SERVER } from './demo-core.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const TIMEOUT_MS = 10_000; // React Native's own requests never give up (a sleeping server hangs for minutes)

/** fetch that gives up after `ms`: aborts the request and rejects, even if the fetch ignores the abort. */
export function fetchWithin(fetch: typeof globalThis.fetch, url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { ctrl.abort(); reject(new Error('timeout')); }, ms); });
  return Promise.race([fetch(url, { ...init, signal: ctrl.signal }), late]).finally(() => clearTimeout(timer));
}

const ADDRESS_HELP = 'Enter your Declutter address, like https://name.ts.net:8443';

/** The server address as typed, cleaned up (https by default, no path), or why it can't be used. */
export function normalizeServer(input: string): { url: string } | { error: string } {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return { error: ADDRESS_HELP };
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return { error: ADDRESS_HELP }; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname || !u.hostname.includes('.') && u.hostname !== 'localhost') return { error: ADDRESS_HELP };
  return { url: `${u.protocol}//${u.host}` };
}

/** Requests to one server with one sign-in token. A 401 means the session ended: signs out once. */
export function createApi({ server, token, fetch = server === DEMO_SERVER ? createDemoFetch() : globalThis.fetch, onSignedOut, timeoutMs = TIMEOUT_MS }: {
  server: string; token: string; fetch?: typeof globalThis.fetch; onSignedOut: () => void; timeoutMs?: number;
}) { // the demo address answers from the sample library inside the app
  let signedOut = false;
  async function raw(path: string, init: RequestInit = {}, ms = timeoutMs): Promise<Response> {
    let res: Response;
    try {
      res = await fetchWithin(fetch, `${server}${path}`, { ...init, headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) } }, ms);
    } catch {
      throw new ApiError(0, 'Can’t reach Declutter. Check that your VPN or Tailscale is on.');
    }
    if (res.status === 401) {
      if (!signedOut) { signedOut = true; onSignedOut(); }
      throw new ApiError(401, 'Signed out');
    }
    return res;
  }
  async function json<T>(path: string, init?: RequestInit, ms?: number): Promise<T> {
    const res = await raw(path, init, ms);
    const body = await res.json().catch(() => ({}));
    if (res.status === 502) throw new ApiError(502, 'Can’t reach Immich right now. Try again in a moment.');
    if (!res.ok) throw new ApiError(res.status, body.error ?? `Something went wrong (error ${res.status}).`);
    return body as T;
  }
  return {
    raw,
    /** `timeoutMs` for the few requests that answer late on purpose (year in photos is worked out when first asked; */
    /** Scan now answers when the scan ends). */
    get: <T>(path: string, opts: { timeoutMs?: number } = {}) => json<T>(path, undefined, opts.timeoutMs),
    post: <T>(path: string, body: object = {}, opts: { timeoutMs?: number } = {}) =>
      json<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, opts.timeoutMs),
  };
}
export type Api = ReturnType<typeof createApi>;

/** Is a Declutter server answering at this address? (`/api/me` answers 401 with `{error}`, or 200, there.) */
export async function checkServer(url: string, fetch: typeof globalThis.fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS): Promise<'ok' | 'not-declutter' | 'unreachable'> {
  let res: Response;
  try { res = await fetchWithin(fetch, `${url}/api/me`, { headers: { accept: 'application/json' } }, timeoutMs); } catch { return 'unreachable'; }
  const body = await res.json().catch(() => null);
  if (res.status === 200 && body && typeof body.name === 'string') return 'ok';
  if (res.status === 401 && body && typeof body.error === 'string') return 'ok';
  return 'not-declutter';
}
