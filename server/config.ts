import { readFileSync } from 'node:fs';

export type Config = {
  immichUrl: string;
  apiKeyFile: string;
  dbPath: string;
  accountsDb: string; // who may sign in, sessions, server-wide settings
  port: number;
  dailyCap: number;
  tz: string;
  // Light video (720p through Jellyfin, which must see the same library): no key → off. Immich's original paths
  // start with immichRoot inside its container; Jellyfin reads the same files under hostMediaRoot.
  jellyfinUrl: string;
  jellyfinKey: string;
  immichRoot: string;
  hostMediaRoot: string;
  shareHookSecret: string; // shared with the upload service on share.smitvalture.in; empty: its hook is off
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    immichUrl: env.IMMICH_URL ?? 'http://immich-server:2283/api',
    apiKeyFile: env.API_KEY_FILE ?? '/run/secrets/immich_api_key',
    dbPath: env.DB_PATH ?? '/data/declutter.db',
    accountsDb: env.ACCOUNTS_DB ?? '/data/accounts.db',
    port: Number(env.PORT ?? 4747),
    dailyCap: Number(env.DAILY_CAP ?? 30),
    tz: env.TZ ?? 'UTC',
    jellyfinUrl: env.JELLYFIN_URL ?? 'http://host.docker.internal:8096',
    jellyfinKey: (env.JELLYFIN_API_KEY ?? '').trim(),
    immichRoot: env.IMMICH_MEDIA_ROOT ?? '/data/',
    hostMediaRoot: env.HOST_MEDIA_ROOT ?? '',
    shareHookSecret: (env.SHARE_HOOK_SECRET ?? '').trim(),
  };
}

/** The Immich key: IMMICH_API_KEY env var (set via compose env_file on the host), else the secret file. */
export function readApiKey(env: Record<string, string | undefined>, file: string): string {
  const key = (env.IMMICH_API_KEY ?? readFileSync(file, 'utf8')).trim();
  if (!key) throw new Error('Immich API key is empty');
  return key;
}
