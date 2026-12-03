import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, createApi, fetchWithin, TIMEOUT_MS, type Api } from './api-core';
import { DEMO_SERVER } from './demo-core';

export type Me = { name: string; isAdmin: boolean; enabled: boolean };
type Session = {
  ready: boolean; // stored sign-in has been read
  server: string | null; token: string | null; me: Me | null; api: Api | null;
  offline: boolean; // signed in, but the server can't be reached right now
  signIn(server: string, email: string, password: string): Promise<void>;
  tryDemo(): Promise<void>; // sample photos, no server (also how Google Play's reviewers get in)
  signOut(): Promise<void>;
  refreshMe(): Promise<void>;
};

const TOKEN = 'declutter.token', SERVER = 'declutter.server';
// Readable after the first unlock, so Phase 3's background reminder check works while the phone is locked.
const KEYCHAIN = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }; // never in backups or on another phone
const SessionContext = createContext<Session | null>(null);

/** The stored sign-in, outside React (the background reminder check runs without the app's screens). */
export async function readStoredSession(): Promise<{ server: string; token: string } | null> {
  const server = await SecureStore.getItemAsync(SERVER, KEYCHAIN), token = await SecureStore.getItemAsync(TOKEN, KEYCHAIN);
  return server && token ? { server, token } : null;
}

/** Who is signed in, to which Declutter server; the token lives in the phone's secure storage. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [server, setServer] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [offline, setOffline] = useState(false);

  // Signed out: the app forgets at once; deleting the stored token is best-effort (it can't keep you signed in).
  const forget = useCallback(async () => {
    setToken(null); setMe(null); setOffline(false);
    await SecureStore.deleteItemAsync(TOKEN, KEYCHAIN).catch(() => {});
  }, []);
  const api = useMemo(() => (server && token ? createApi({ server, token, onSignedOut: () => { forget(); } }) : null), [server, token, forget]);

  const refreshMe = useCallback(async () => {
    if (!api) return;
    try { setMe(await api.get<Me>('/api/me')); setOffline(false); } catch (e) {
      if (e instanceof ApiError && e.status === 401) return; // signed out: the api already forgot the token
      setOffline(true);
    }
  }, [api]);

  useEffect(() => {
    (async () => {
      try {
        setServer(await SecureStore.getItemAsync(SERVER, KEYCHAIN));
        setToken(await SecureStore.getItemAsync(TOKEN, KEYCHAIN));
      } catch { /* unreadable storage: start signed out rather than stuck on the splash */ } finally {
        setReady(true);
      }
    })();
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- refreshMe sets state only after its request answers
  useEffect(() => { if (api && !me) refreshMe(); }, [api, me, refreshMe]);

  const signIn = useCallback(async (address: string, email: string, password: string) => {
    let res: Response;
    try {
      res = await fetchWithin(fetch, `${address}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password, client: 'app' }) }, TIMEOUT_MS);
    } catch {
      throw new ApiError(0, 'Can’t reach that address. Is your VPN or Tailscale on?');
    }
    const body = await res.json().catch(() => ({}));
    if (res.status === 502) throw new ApiError(502, 'Can’t reach Immich right now. Try again in a moment.');
    if (!res.ok || typeof body.token !== 'string') throw new ApiError(res.status, body.error ?? `Couldn’t sign in (error ${res.status}).`);
    await SecureStore.setItemAsync(SERVER, address, KEYCHAIN);
    await SecureStore.setItemAsync(TOKEN, body.token, KEYCHAIN);
    setServer(address); setToken(body.token); setOffline(false); setMe({ name: body.name, isAdmin: body.isAdmin, enabled: body.enabled });
  }, []);

  const tryDemo = useCallback(async () => {
    await SecureStore.setItemAsync(SERVER, DEMO_SERVER, KEYCHAIN);
    await SecureStore.setItemAsync(TOKEN, 'demo', KEYCHAIN);
    setServer(DEMO_SERVER); setToken('demo'); setOffline(false); setMe(null); // refreshMe asks the demo who's signed in
  }, []);

  // Forget first, then tell the server without waiting: Sign out never hangs on an unreachable server.
  // Leaving the demo also forgets its address, so the sign-in form starts empty.
  const signOut = useCallback(async () => {
    const current = api;
    await forget();
    if (server === DEMO_SERVER) { setServer(null); await SecureStore.deleteItemAsync(SERVER, KEYCHAIN).catch(() => {}); }
    current?.post('/api/logout').catch(() => {});
  }, [api, forget, server]);

  const value = useMemo(() => ({ ready, server, token, me, api, offline, signIn, tryDemo, signOut, refreshMe }), [ready, server, token, me, api, offline, signIn, tryDemo, signOut, refreshMe]);
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
