import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeServer, createApi, ApiError, checkServer } from '../mobile/src/lib/api-core.ts';

test('server addresses are normalised or refused with a clear message', () => {
  assert.deepEqual(normalizeServer(' name.ts.net:8443/ '), { url: 'https://name.ts.net:8443' });
  assert.deepEqual(normalizeServer('https://name.ts.net:8443/app?x=1#y'), { url: 'https://name.ts.net:8443' });
  assert.deepEqual(normalizeServer('http://100.64.0.1:4747'), { url: 'http://100.64.0.1:4747' });
  for (const bad of ['', '   ', 'ftp://x', 'https://', 'not a url']) assert.ok('error' in normalizeServer(bad), bad);
});

test('the api sends the bearer token to the absolute address and maps errors', async () => {
  const seen: [string, Headers][] = [];
  const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status });
  let next = reply(200, { ok: 1 });
  const api = createApi({ server: 'https://s', token: 'tok', onSignedOut: () => {},
    fetch: (async (url: string, init: RequestInit = {}) => { seen.push([url, new Headers(init.headers)]); return next; }) as unknown as typeof fetch });
  assert.deepEqual(await api.get('/api/stats'), { ok: 1 });
  assert.equal(seen[0][0], 'https://s/api/stats');
  assert.equal(seen[0][1].get('authorization'), 'Bearer tok');
  next = reply(502, { error: 'Immich unavailable' });
  await assert.rejects(api.get('/api/stats'), (e: any) => e instanceof ApiError && e.status === 502 && /Immich/.test(e.message));
  next = reply(409, { error: 'Not pending' });
  await assert.rejects(api.post('/api/decide', {}), (e: any) => e.status === 409 && e.message === 'Not pending');
});

test('a 401 signs out once, however many requests fail at the same time', async () => {
  let signedOut = 0;
  const api = createApi({ server: 'https://s', token: 'tok', onSignedOut: () => signedOut++,
    fetch: (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch });
  await Promise.allSettled([api.get('/a'), api.get('/b'), api.get('/c')]);
  assert.equal(signedOut, 1);
});

test('checkServer tells a Declutter server from anything else', async () => {
  const f = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  assert.equal(await checkServer('https://s', f(401, '{"error":"Sign in first"}')), 'ok');
  assert.equal(await checkServer('https://s', f(200, '{"name":"x"}')), 'ok');
  assert.equal(await checkServer('https://s', f(404, '<html>')), 'not-declutter');
  assert.equal(await checkServer('https://s', (async () => { throw new TypeError('offline'); }) as unknown as typeof fetch), 'unreachable');
});

test('a request that never answers gives up after the timeout (sleeping Mac mini, Tailscale on)', async () => {
  const hang = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
  const api = createApi({ server: 'https://s', token: 'tok', onSignedOut: () => {}, fetch: hang, timeoutMs: 30 });
  await assert.rejects(api.get('/api/me'), (e: any) => e instanceof ApiError && e.status === 0 && /Tailscale/.test(e.message));
  assert.equal(await checkServer('https://s', hang, 30), 'unreachable');
});

test('a post can wait longer than the usual timeout (Scan now answers when the scan ends)', async () => {
  const api = createApi({ server: 'https://s', token: 't', onSignedOut: () => {}, timeoutMs: 20,
    fetch: (async () => { await new Promise((r) => setTimeout(r, 60)); return new Response('{"added":1}', { status: 200 }); }) as unknown as typeof fetch });
  await assert.rejects(api.post('/api/flag-now', {}), (e: any) => e.status === 0);
  assert.deepEqual(await api.post('/api/flag-now', {}, { timeoutMs: 500 }), { added: 1 });
});

test('a get can wait longer than the usual timeout too (year in photos is worked out when first asked)', async () => {
  const api = createApi({ server: 'https://s', token: 't', onSignedOut: () => {}, timeoutMs: 20,
    fetch: (async () => { await new Promise((r) => setTimeout(r, 60)); return new Response('{"available":false}', { status: 200 }); }) as unknown as typeof fetch });
  await assert.rejects(api.get('/api/wrapped'), (e: any) => e.status === 0);
  assert.deepEqual(await api.get('/api/wrapped', { timeoutMs: 500 }), { available: false });
});
