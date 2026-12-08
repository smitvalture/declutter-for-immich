import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openAccounts, type Account } from '../server/accounts.ts';
import { openStore, type Store } from '../server/db.ts';
import { createApp } from '../server/auth.ts';
import { createHandler } from '../server/routes.ts';
import { ImmichError, type Immich } from '../server/immich.ts';

const PEOPLE: Record<string, { password: string; id: string; name: string; isAdmin: boolean }> = {
  'smit@x': { password: 'pw1', id: 'u1', name: 'Ana', isAdmin: true },
  'bea@x': { password: 'pw2', id: 'u2', name: 'Bea', isAdmin: false },
};

async function setup() {
  const accounts = openAccounts(':memory:');
  const stores = new Map<string, Store>();
  const storeOf = (a: Account) => stores.get(a.id) ?? stores.set(a.id, openStore(':memory:')).get(a.id)!;
  const staticDir = mkdtempSync(join(tmpdir(), 'ui-'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html>app');
  const keys: string[] = [], loggedOut: string[] = [];
  let logins = 0;
  const app = createApp({
    accounts, staticDir,
    auth: {
      login: async (email, password) => {
        logins++;
        await new Promise((r) => setTimeout(r, 20)); // Immich takes a moment: tries can overlap
        const p = PEOPLE[email];
        if (!p || p.password !== password) throw new ImmichError(401, '/auth/login');
        return { token: `tok-${p.id}`, id: p.id, name: p.name, isAdmin: p.isAdmin };
      },
      createKey: async (token) => { keys.push(token); return `key-${token}`; },
      logout: async (token) => { loggedOut.push(token); },
    },
    keyWorks: async (key) => key !== 'revoked',
    dbFileFor: (id, isAdmin) => (isAdmin && !accounts.all().length ? '/data/declutter.db' : `/data/users/${id}.db`),
    handlerFor: (a) => createHandler({ store: storeOf(a), immich: {} as Immich, staticDir, isAdmin: a.isAdmin,
      flag: async () => ({ skippedBusy: false, added: 0 }) }),
    people: () => accounts.all().map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, isAdmin: a.isAdmin, ...storeOf(a).stats() })),
  });
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const req = (path: string, o: { cookie?: string; bearer?: string; body?: object; method?: string; ip?: string } = {}) => fetch(base + path, {
    method: o.method ?? (o.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(o.cookie && { cookie: o.cookie }), ...(o.bearer && { authorization: `Bearer ${o.bearer}` }), ...(o.ip && { 'x-forwarded-for': o.ip }) },
    ...(o.body && { body: JSON.stringify(o.body) }),
  });
  const signIn = async (email: string, password: string, ip?: string) => {
    const r = await req('/api/login', { body: { email, password }, ip });
    return { r, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  return { logins: () => logins, base, accounts, stores, storeOf, req, signIn, keys, loggedOut, close: () => { server.closeAllConnections(); server.close(); } };
}

test('nothing under /api or /media without signing in; the app itself loads', async () => {
  const t = await setup();
  assert.equal((await t.req('/api/queue')).status, 401);
  assert.equal((await t.req('/media/a/thumb')).status, 401);
  assert.equal((await t.req('/api/me')).status, 401);
  const page = await t.req('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /app/);
  t.close();
});

test('sign in with the Immich account: a session cookie, a Declutter key, the Immich session logged out', async () => {
  const t = await setup();
  const { r, cookie } = await t.signIn('smit@x', 'pw1');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { name: 'Ana', isAdmin: true, enabled: true });
  const set = r.headers.get('set-cookie')!;
  assert.match(set, /^dc_session=[\w-]{40,};/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(set.includes(flag), flag);
  assert.deepEqual(t.keys, ['tok-u1']);
  assert.deepEqual(t.loggedOut, ['tok-u1']);
  assert.deepEqual(await (await t.req('/api/me', { cookie })).json(), { name: 'Ana', isAdmin: true, enabled: true });
  assert.equal(t.accounts.get('u1')?.dbFile, '/data/declutter.db', 'the first admin keeps the data so far');
  // Signing in again reuses a key that still works; a revoked one is replaced.
  await t.signIn('smit@x', 'pw1');
  assert.equal(t.keys.length, 1);
  t.accounts.signIn({ ...t.accounts.get('u1')!, apiKey: 'revoked' });
  await t.signIn('smit@x', 'pw1');
  assert.equal(t.keys.length, 2);
  t.close();
});

test('a wrong password is refused; after 5 tries that account must wait, whatever address the tries claim', async () => {
  const t = await setup();
  for (let i = 0; i < 5; i++) assert.equal((await t.signIn('smit@x', 'bad', `10.0.0.${i}`)).r.status, 401);
  assert.equal((await t.signIn('SMIT@x ', 'pw1', '9.9.9.9')).r.status, 429, 'a made-up X-Forwarded-For or another spelling doesn’t reset it');
  assert.equal((await t.signIn('bea@x', 'pw2')).r.status, 200, 'another account is not blocked');
  assert.equal((await t.req('/api/login', { body: { email: 'smit@x' } })).status, 400);
  t.close();
});

test('tries sent at the same moment still count: at most 5 reach Immich', async () => {
  const t = await setup();
  const r = await Promise.all(Array.from({ length: 12 }, () => t.signIn('smit@x', 'bad')));
  assert.equal(t.logins(), 5);
  assert.deepEqual([r.filter((x) => x.r.status === 401).length, r.filter((x) => x.r.status === 429).length], [5, 7]);
  t.close();
});

test('sign-in reads at most 4 KB before Immich is asked: a bigger body is a 413', async () => {
  const t = await setup();
  const r = await t.req('/api/login', { body: { email: 'smit@x', password: 'x'.repeat(5000) } });
  assert.equal(r.status, 413);
  assert.equal(t.logins(), 0);
  assert.equal((await t.signIn('smit@x', 'pw1')).r.status, 200, 'and it isn’t counted as a wrong password');
  t.close();
});

test('a new person waits until the admin turns them on; then sees only their own cards', async () => {
  const t = await setup();
  const smit = (await t.signIn('smit@x', 'pw1')).cookie;
  const { r, cookie: bea } = await t.signIn('bea@x', 'pw2');
  assert.deepEqual(await r.json(), { name: 'Bea', isAdmin: false, enabled: false });
  assert.equal(t.accounts.get('u2')?.dbFile, '/data/users/u2.db');
  assert.equal((await t.req('/api/queue', { cookie: bea })).status, 403);

  const people = await (await t.req('/api/admin/people', { cookie: smit })).json();
  assert.deepEqual(people.items.map((p: any) => [p.name, p.enabled]), [['Ana', true], ['Bea', false]]);
  assert.equal((await t.req('/api/admin/people', { cookie: bea })).status, 403);
  assert.equal((await t.req('/api/admin/people/u2', { cookie: smit, body: { enabled: true } })).status, 200);

  const card = (id: string) => ({ assetId: id, reason: 'screenshot' as const, detail: 'Screenshot', score: 0, groupId: null, sizeBytes: 1, batchDate: 'd', camera: 'c', place: '' });
  t.storeOf(t.accounts.get('u1')!).addSuggestions([card('smits')]);
  t.storeOf(t.accounts.get('u2')!).addSuggestions([card('beas')]);
  const ids = async (cookie: string) => (await (await t.req('/api/queue', { cookie })).json()).items.map((c: any) => c.assetId);
  assert.deepEqual(await ids(smit), ['smits']);
  assert.deepEqual(await ids(bea), ['beas']);
  t.close();
});

test('only the admin changes scan times or turns people on and off', async () => {
  const t = await setup();
  const smit = (await t.signIn('smit@x', 'pw1')).cookie;
  const bea = (await t.signIn('bea@x', 'pw2')).cookie;
  t.accounts.setEnabled('u2', true);
  assert.equal((await t.req('/api/settings', { cookie: bea })).status, 200, 'she can see the times');
  assert.equal((await t.req('/api/settings', { cookie: bea, body: { scanAt: '05:00' } })).status, 403);
  assert.equal((await t.req('/api/settings', { cookie: smit, body: { scanAt: '05:00' } })).status, 200);
  assert.equal((await t.req('/api/admin/people/u1', { cookie: smit, body: { enabled: false } })).status, 400, 'can’t lock yourself out');
  assert.equal((await t.req('/api/admin/people/u2', { cookie: smit, body: { enabled: 'yes' } })).status, 400);
  assert.equal((await t.req('/api/admin/people/u2', { cookie: smit, body: { enabled: false } })).status, 200);
  assert.equal((await t.req('/api/queue', { cookie: bea })).status, 401, 'turned off: signed out');
  t.close();
});

test('signing out ends the session', async () => {
  const t = await setup();
  const { cookie } = await t.signIn('smit@x', 'pw1');
  const r = await t.req('/api/logout', { cookie, body: {} });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal((await t.req('/api/me', { cookie })).status, 401);
  t.close();
});

test('the host check still comes first', async () => {
  const t = await setup();
  const { request } = await import('node:http');
  const status = await new Promise<number>((resolve, reject) => {
    const u = new URL(t.base);
    request({ host: u.hostname, port: u.port, path: '/api/login', method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json' } },
      (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end('{}');
  });
  assert.equal(status, 403);
  t.close();
});

test('the app signs in for a token, not a cookie; the token works everywhere a cookie does', async () => {
  const t = await setup();
  const r = await t.req('/api/login', { body: { email: 'smit@x', password: 'pw1', client: 'app' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('set-cookie'), null);
  const { token, ...me } = await r.json();
  assert.match(token, /^[\w-]{40,}$/);
  assert.deepEqual(me, { name: 'Ana', isAdmin: true, enabled: true });
  assert.equal((await t.req('/api/me', { bearer: token })).status, 200);
  assert.equal((await t.req('/api/queue', { bearer: token })).status, 200);
  assert.notEqual((await t.req('/media/x/thumb', { bearer: token })).status, 401, 'media accepts the token too');
  assert.equal((await t.req('/api/me', { bearer: 'nope' })).status, 401);
  assert.equal((await t.req('/api/logout', { bearer: token, body: {} })).status, 200);
  assert.equal((await t.req('/api/me', { bearer: token })).status, 401);
  t.close();
});

test('a bearer header wins over a cookie; the web cookie alone still works', async () => {
  const t = await setup();
  const smit = (await t.signIn('smit@x', 'pw1')).cookie;
  const beaToken = (await (await t.req('/api/login', { body: { email: 'bea@x', password: 'pw2', client: 'app' } })).json()).token;
  t.accounts.setEnabled('u2', true);
  assert.equal((await (await t.req('/api/me', { cookie: smit })).json()).name, 'Ana');
  assert.equal((await (await t.req('/api/me', { cookie: smit, bearer: beaToken })).json()).name, 'Bea');
  t.close();
});
