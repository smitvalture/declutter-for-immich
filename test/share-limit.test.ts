import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { clientAddress, passwordTries } from '../share/limit.ts';

const clock = () => { let t = 1_000_000; return { now: () => t, pass: (ms: number) => { t += ms; } }; };
const rules = { perAddress: { max: 3, windowMs: 60_000 }, perLink: { max: 5, windowMs: 120_000 } };

test('passwordTries: one address gets a few tries, then waits out the window', () => {
  const c = clock(), t = passwordTries({ ...rules, now: c.now });
  for (let i = 0; i < 3; i++) assert.equal(t.begin('1.1.1.1', 'slug:a'), 0);
  assert.equal(t.begin('1.1.1.1', 'slug:a'), 60);
  assert.equal(t.begin('1.1.1.1', 'slug:b'), 60, 'another link doesn’t help the same address');
  c.pass(30_000);
  assert.equal(t.begin('1.1.1.1', 'slug:a'), 30, 'a refused try isn’t counted and doesn’t restart the window');
  c.pass(30_000);
  assert.equal(t.begin('1.1.1.1', 'slug:a'), 0);
});

test('passwordTries: many addresses together are stopped at the link', () => {
  const c = clock(), t = passwordTries({ ...rules, now: c.now });
  for (let i = 0; i < 5; i++) assert.equal(t.begin(`10.0.0.${i}`, 'key:K'), 0);
  assert.equal(t.begin('10.0.0.99', 'key:K'), 120, 'a fresh address still waits for this link');
  assert.equal(t.begin('10.0.0.99', 'key:other'), 0, 'other links are untouched');
});

test('passwordTries: the right password and Immich being down give the try back', () => {
  const c = clock(), t = passwordTries({ ...rules, now: c.now });
  for (let i = 0; i < 10; i++) { assert.equal(t.begin('2.2.2.2', 'slug:a'), 0); t.right('2.2.2.2', 'slug:a'); }
  for (let i = 0; i < 10; i++) { assert.equal(t.begin('2.2.2.2', 'slug:a'), 0); t.failed('2.2.2.2', 'slug:a'); }
  for (let i = 0; i < 3; i++) assert.equal(t.begin('2.2.2.2', 'slug:a'), 0);
  assert.ok(t.begin('2.2.2.2', 'slug:a') > 0, 'wrong ones are still counted');
});

test('passwordTries: memory stays bounded; a busy link is forgotten only after a flood of other tries', () => {
  const c = clock(), t = passwordTries({ ...rules, cap: 100, now: c.now });
  for (let i = 0; i < 5; i++) t.begin(`9.9.9.${i}`, 'key:K');
  for (let i = 0; i < 90; i++) t.begin(`8.0.${i}.1`, `key:junk${i}`);
  assert.ok(t.begin('7.7.7.7', 'key:K') > 0, 'still counted under the cap');
  for (let i = 0; i < 200; i++) t.begin(`8.1.${i}.1`, `key:more${i}`);
  assert.equal(t.begin('7.7.7.8', 'key:K'), 0, 'past the cap the oldest is dropped');
});

const req = (remoteAddress: string, headers: Record<string, string | string[]> = {}) =>
  ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

test('clientAddress: the connection unless a proxy header is configured; IPv6 by /64', () => {
  assert.equal(clientAddress(req('::ffff:203.0.113.7', { 'x-forwarded-for': '1.2.3.4' })), '203.0.113.7', 'a header nobody configured is ignored');
  assert.equal(clientAddress(req('172.18.0.2', { 'cf-connecting-ip': '198.51.100.9' }), 'CF-Connecting-IP'), '198.51.100.9');
  assert.equal(clientAddress(req('172.18.0.2', { 'x-forwarded-for': '6.6.6.6, 198.51.100.9' }), 'x-forwarded-for'), '198.51.100.9', 'the last entry, the proxy’s own');
  assert.equal(clientAddress(req('172.18.0.2'), 'x-real-ip'), '172.18.0.2', 'header missing: the connection');
  assert.equal(clientAddress(req('2001:db8:aa:bb:1:2:3:4')), '2001:db8:aa:bb::/64');
  assert.equal(clientAddress(req('2001:DB8:0:00bb::9')), '2001:db8:0:bb::/64');
  assert.equal(clientAddress(req('2001:db8::1')), clientAddress(req('2001:db8:0:0:ffff::2')), 'one /64, one count');
});

/* The share server itself, in front of a fake Immich and old proxy that count the password checks they get */
const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as AddressInfo).port)));

test('share server: wrong passwords stop reaching Immich after the limit, from the page and the old proxy’s unlock', async (t) => {
  let logins = 0, oldUnlocks = 0;
  const immich = createServer((r, res) => {
    if (r.url!.startsWith('/api/shared-links/login')) {
      logins++;
      let b = ''; r.on('data', (c) => { b += c; }).on('end', () => {
        if (JSON.parse(b).password === 'right') res.writeHead(201, { 'set-cookie': 'immich_shared_link_token=T1; Path=/' }).end('{}');
        else res.writeHead(401, { 'content-type': 'application/json' }).end('{"message":"Invalid password"}');
      });
      return;
    }
    if (r.url!.startsWith('/api/shared-links/me')) { res.writeHead(200, { 'content-type': 'application/json' }).end('{"key":"KEY1"}'); return; }
    res.writeHead(404).end();
  });
  const ipp = createServer((r, res) => { if (r.url === '/share/unlock') oldUnlocks++; r.resume(); res.writeHead(200).end(); });
  const [immichPort, ippPort] = await Promise.all([listen(immich), listen(ipp)]);
  const spare = createServer(), port = await listen(spare); // a free port for the share server
  await new Promise((ok) => spare.close(ok));
  const child = spawn(process.execPath, ['share/main.ts'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: String(port), IMMICH_URL: `http://127.0.0.1:${immichPort}`, IPP_URL: `http://127.0.0.1:${ippPort}`, SHARE_IP_HEADER: 'x-real-ip' } });
  t.after(() => { child.kill(); immich.close(); ipp.close(); });
  await new Promise<void>((ok) => child.stdout!.on('data', (d) => { if (String(d).includes('share pages on')) ok(); }));

  const base = `http://127.0.0.1:${port}`;
  const unlock = (password: string, ip: string, value = 'wedding') => fetch(`${base}/share-web/unlock`, { method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': ip }, body: new URLSearchParams({ kind: 'slug', value, password }) });

  assert.equal((await unlock('right', '1.1.1.1')).status, 303, 'the right password opens the link');
  const wrong = await Promise.all(Array.from({ length: 12 }, (_, i) => unlock(`guess${i}`, '1.1.1.1')));
  assert.deepEqual([wrong.filter((r) => r.status === 401).length, wrong.filter((r) => r.status === 429).length], [10, 2], 'tries sent together count too');
  const busy = wrong.find((r) => r.status === 429)!;
  assert.ok(Number(busy.headers.get('retry-after')) > 0);
  assert.match(await busy.text(), /Too many tries\. Wait 15 minutes/);
  assert.equal(logins, 11, 'refused tries never reach Immich');
  assert.equal((await unlock('right', '1.1.1.1')).status, 429, 'the limit holds even for the right password until the wait is over');

  // Spread over many addresses, the link itself stops them (30 an hour), and other links stay open
  const spread = await Promise.all(Array.from({ length: 25 }, (_, i) => unlock(`g${i}`, `10.0.${i}.1`)));
  assert.equal(spread.filter((r) => r.status === 429).length, 5);
  assert.equal((await unlock('right', '10.9.9.9', 'birthday')).status, 303);

  // The old proxy's own unlock only keeps a password to try later: counted the same, right or wrong
  const spellings = ['/share/unlock', '/SHARE/Unlock', '/share/unlock/', '/share/%75nlock?x=1'];
  const old = await Promise.all(Array.from({ length: 12 }, (_, i) => fetch(base + spellings[i % 4], { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '3.3.3.3' }, body: JSON.stringify({ key: 'KEY9', password: 'x' }) })));
  assert.deepEqual([old.filter((r) => r.status === 200).length, old.filter((r) => r.status === 429).length], [10, 2]);
  assert.equal(oldUnlocks, 2 + 10, 'our own two right unlocks above, and the 10 let through');
});
