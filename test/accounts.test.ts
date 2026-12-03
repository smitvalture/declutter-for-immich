import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openAccounts, adoptServerMeta, revalidate } from '../server/accounts.ts';
import { ImmichError } from '../server/immich.ts';
import { openStore } from '../server/db.ts';

const bea = { id: 'u2', name: 'Bea', isAdmin: false, apiKey: 'k2', dbFile: '/data/users/u2.db' };

test('a session token finds its person; only its hash is stored; ending it signs out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acc-'));
  const acc = openAccounts(join(dir, 'accounts.db'));
  acc.signIn(bea);
  const token = acc.newSession('u2');
  assert.ok(token.length >= 40);
  assert.equal(acc.userOf(token)?.name, 'Bea');
  assert.equal(acc.userOf('nope'), undefined);
  const raw = new DatabaseSync(join(dir, 'accounts.db')).prepare('SELECT token_hash FROM session').all() as any[];
  assert.equal(raw.length, 1);
  assert.notEqual(raw[0].token_hash, token);
  acc.endSession(token);
  assert.equal(acc.userOf(token), undefined);
});

test('a new person waits for the admin; an Immich admin is let in; sign-in again keeps the choice', () => {
  const acc = openAccounts(':memory:');
  assert.equal(acc.signIn(bea).enabled, false);
  assert.equal(acc.signIn({ ...bea, id: 'u9', isAdmin: true }).enabled, true);
  acc.setEnabled('u2', true);
  assert.equal(acc.signIn({ ...bea, apiKey: 'k2b', name: 'Bea V' }).enabled, true);
  assert.deepEqual([acc.get('u2')?.apiKey, acc.get('u2')?.name, acc.get('u2')?.dbFile], ['k2b', 'Bea V', '/data/users/u2.db']);
});

test('turning someone off ends their sessions', () => {
  const acc = openAccounts(':memory:');
  acc.signIn(bea);
  acc.setEnabled('u2', true);
  const token = acc.newSession('u2');
  acc.setEnabled('u2', false);
  assert.equal(acc.userOf(token), undefined);
});

test('first start: the server settings move from the first store; ones already moved are kept', () => {
  const acc = openAccounts(':memory:');
  const store = openStore(':memory:');
  store.setMeta('vapid', '{"publicKey":"p"}');
  store.setMeta('scan_at', '05:00');
  store.setMeta('last_scan_date', '2026-11-28');
  adoptServerMeta(acc, store);
  assert.equal(acc.getMeta('vapid'), '{"publicKey":"p"}');
  assert.equal(acc.getMeta('scan_at'), '05:00');
  assert.equal(acc.getMeta('remind_at'), null);
  assert.equal(acc.getMeta('last_scan_date'), '2026-11-28');
  acc.setMeta('scan_at', '06:00');
  adoptServerMeta(acc, store); // every start: changes made since are not overwritten
  assert.equal(acc.getMeta('scan_at'), '06:00');
});

test('a session expires after a year on the server too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acc-'));
  const acc = openAccounts(join(dir, 'accounts.db'));
  acc.signIn(bea);
  const token = acc.newSession('u2');
  new DatabaseSync(join(dir, 'accounts.db')).prepare('UPDATE session SET created_at = ?').run(new Date(Date.now() - 366 * 864e5).toISOString());
  assert.equal(acc.userOf(token), undefined);
});

test('revalidate: admin rights follow Immich; a key Immich rejects signs that person out everywhere', async () => {
  const acc = openAccounts(':memory:');
  acc.signIn({ ...bea, id: 'u1', name: 'Ana', isAdmin: true, apiKey: 'k1' });
  acc.signIn(bea);
  acc.setEnabled('u2', true);
  const t1 = acc.newSession('u1'), t2 = acc.newSession('u2');
  await revalidate(acc, async (key) => {
    if (key === 'k2') throw new ImmichError(401, '/users/me');
    return { isAdmin: false };
  });
  assert.equal(acc.get('u1')?.isAdmin, false, 'demoted in Immich');
  assert.ok(acc.userOf(t1), 'still signed in');
  assert.equal(acc.userOf(t2), undefined, 'key revoked or account deleted: signed out');
  // Immich unreachable: nothing changes.
  const t3 = acc.newSession('u2');
  await revalidate(acc, async () => { throw new ImmichError(503, '/users/me'); });
  assert.ok(acc.userOf(t3));
});

test('a session remembers which client signed in (web by default)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acc-'));
  const acc = openAccounts(join(dir, 'accounts.db'));
  acc.signIn(bea);
  acc.newSession('u2'); acc.newSession('u2', 'app');
  const rows = new DatabaseSync(join(dir, 'accounts.db')).prepare('SELECT client FROM session ORDER BY client').all() as any[];
  assert.deepEqual(rows.map((r) => r.client), ['app', 'web']);
});

test('an accounts db from before the client column still opens and keeps its sessions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acc-'));
  const old = new DatabaseSync(join(dir, 'accounts.db'));
  old.exec(`CREATE TABLE session (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL)`);
  old.close();
  const acc = openAccounts(join(dir, 'accounts.db'));
  acc.signIn(bea);
  const t = acc.newSession('u2', 'app');
  assert.equal(acc.userOf(t)?.id, 'u2');
});
