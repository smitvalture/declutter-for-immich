import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { HttpError, MAX_JSON_BYTES, readJson, send } from '../server/http.ts';

// A server that answers with what readJson made of the body, or its error.
async function serve(limit?: number) {
  const server = createServer((req, res) => readJson(req, limit).then((b) => send(res, 200, b),
    (e) => send(res, e instanceof HttpError ? e.status : 500, { error: e.message })));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  // Raw chunks, sent without a content-length (chunked), the way a client hiding the size would
  const chunked = (chunks: Buffer[]) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method: 'POST', path: '/', headers: { 'content-type': 'application/json' } }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c)).on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(raw) }));
    });
    r.on('error', reject);
    // A moment apart, so each arrives as its own chunk
    (async () => { for (const c of chunks) { r.write(c); await new Promise((d) => setTimeout(d, 2)); } r.end(); })().catch(() => {});
  });
  return { base: `http://127.0.0.1:${port}`, chunked, close: () => { server.closeAllConnections(); server.close(); } };
}

test('a body under the limit is read; over it is a 413, whether the length is declared or not', async (t) => {
  const s = await serve(100);
  t.after(s.close);
  const post = (body: string) => fetch(s.base, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.deepEqual(await (await post('{"a":1}')).json(), { a: 1 });
  const big = await post(JSON.stringify({ a: 'x'.repeat(200) }));
  assert.equal(big.status, 413);
  assert.deepEqual(await big.json(), { error: 'Request too large' });
  const sneaky = await s.chunked(Array.from({ length: 10 }, () => Buffer.from('          '.repeat(5))));
  assert.equal(sneaky.status, 413, 'no content-length: counted as it arrives');
});

test('the default limit is 1 MB, enough for thousands of asset ids', async (t) => {
  const s = await serve();
  t.after(s.close);
  const ids = Array.from({ length: 5000 }, (_, i) => `3d537033-47fe-4c0b-af59-${String(i).padStart(12, '0')}`);
  const ok = await fetch(s.base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deleteIds: ids }) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).deleteIds.length, 5000);
  const r = await s.chunked(Array.from({ length: 17 }, () => Buffer.alloc(64 * 1024, 0x20)));
  assert.equal(r.status, 413);
  assert.equal(MAX_JSON_BYTES, 1 << 20);
});

test('a character split across two chunks arrives whole', async (t) => {
  const s = await serve();
  t.after(s.close);
  const bytes = Buffer.from('{"name":"स्मित"}');
  const cut = bytes.indexOf(0xa4); // inside the first Devanagari letter's three bytes
  const r = await s.chunked([bytes.subarray(0, cut), bytes.subarray(cut)]);
  assert.deepEqual(r, { status: 200, body: { name: 'स्मित' } });
});
