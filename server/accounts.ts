import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import type { Store } from './db.ts';
import { ImmichError } from './immich.ts';

/** A person who signed in with their Immich account. Each has their own Declutter database (`dbFile`). */
export type Account = { id: string; name: string; isAdmin: boolean; enabled: boolean; apiKey: string; dbFile: string };
export type Accounts = ReturnType<typeof openAccounts>;

const SESSION_MS = 365 * 864e5; // matches the cookie
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const row = (r: any): Account | undefined => r && { id: r.immich_id, name: r.name, isAdmin: !!r.is_admin, enabled: !!r.enabled, apiKey: r.api_key, dbFile: r.db_file };

/** Who may use Declutter, their sessions, and server-wide settings (scan/reminder times, push keys). */
export function openAccounts(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS user (immich_id TEXT PRIMARY KEY, name TEXT NOT NULL, is_admin INTEGER NOT NULL,
      enabled INTEGER NOT NULL, api_key TEXT NOT NULL, db_file TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL,
      client TEXT NOT NULL DEFAULT 'web');
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Sessions made before the client column (all from the web app) keep working.
  if (!(db.prepare('PRAGMA table_info(session)').all() as any[]).some((c) => c.name === 'client')) {
    db.exec(`ALTER TABLE session ADD COLUMN client TEXT NOT NULL DEFAULT 'web'`);
  }
  const get = (id: string) => row(db.prepare('SELECT * FROM user WHERE immich_id = ?').get(id));
  return {
    get,
    all: (): Account[] => db.prepare('SELECT * FROM user ORDER BY is_admin DESC, name').all().map((r) => row(r)!),
    /** Records a sign-in: name, admin and key follow Immich; a new person waits for the admin unless they are one. */
    signIn(a: Omit<Account, 'enabled'>): Account {
      // ponytail: the key is stored as is, like the admin key in declutter.env on the same volume.
      db.prepare(`INSERT INTO user (immich_id, name, is_admin, enabled, api_key, db_file) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(immich_id) DO UPDATE SET name = excluded.name, is_admin = excluded.is_admin, api_key = excluded.api_key,
          enabled = MAX(enabled, excluded.is_admin)`)
        .run(a.id, a.name, a.isAdmin ? 1 : 0, a.isAdmin ? 1 : 0, a.apiKey, a.dbFile);
      return get(a.id)!;
    },
    setEnabled(id: string, on: boolean): void {
      db.prepare('UPDATE user SET enabled = ? WHERE immich_id = ?').run(on ? 1 : 0, id);
      if (!on) db.prepare('DELETE FROM session WHERE user_id = ?').run(id);
    },
    /** A new session; `client` records which app signed in (the web app can be retired once nobody uses it). */
    newSession(userId: string, client: 'web' | 'app' = 'web'): string {
      const token = randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO session (token_hash, user_id, created_at, client) VALUES (?, ?, ?, ?)').run(hash(token), userId, new Date().toISOString(), client);
      return token;
    },
    userOf(token: string): Account | undefined {
      const s: any = db.prepare('SELECT user_id FROM session WHERE token_hash = ? AND created_at > ?').get(hash(token), new Date(Date.now() - SESSION_MS).toISOString());
      return s && get(s.user_id);
    },
    setAdmin: (id: string, isAdmin: boolean) => { db.prepare('UPDATE user SET is_admin = ? WHERE immich_id = ?').run(isAdmin ? 1 : 0, id); },
    signOutEverywhere: (id: string) => { db.prepare('DELETE FROM session WHERE user_id = ?').run(id); },
    endSession: (token: string) => { db.prepare('DELETE FROM session WHERE token_hash = ?').run(hash(token)); },
    getMeta: (key: string): string | null => (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as any)?.value ?? null,
    setMeta: (key: string, value: string) => { db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value); },
  };
}

const SERVER_META = ['vapid', 'scan_at', 'remind_at', 'last_scan_date'];

/**
 * The server-wide settings so far lived in the first store (Smit's): copy any not yet in accounts. Push keys must
 * carry over, or every reminder subscription breaks.
 */
export function adoptServerMeta(accounts: Accounts, store: Pick<Store, 'getMeta'>) {
  for (const k of SERVER_META) {
    const v = store.getMeta(k);
    if (v !== null && accounts.getMeta(k) === null) accounts.setMeta(k, v);
  }
}

/**
 * Keeps Declutter in step with Immich (run every 15 minutes): admin rights follow Immich, and a person whose key
 * Immich now rejects (key revoked, account deleted) is signed out everywhere. Immich unreachable: nothing changes.
 */
export async function revalidate(accounts: Accounts, whoami: (apiKey: string) => Promise<{ isAdmin: boolean }>) {
  for (const a of accounts.all()) {
    try {
      const { isAdmin } = await whoami(a.apiKey);
      if (isAdmin !== a.isAdmin) accounts.setAdmin(a.id, isAdmin);
    } catch (e) {
      if (e instanceof ImmichError && (e.status === 401 || e.status === 403)) accounts.signOutEverywhere(a.id);
    }
  }
}
