import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';

const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); return (s.address() as any).port as number; };
const freePort = async () => { const s = createServer(); const p = await listen(s); s.close(); return p; };

// The share server as it runs, in front of a stand-in Immich that answers /shared-links/me with a given status.
async function shareServer(meStatus: () => number) {
  const immich = createServer((req, res) => {
    if (req.url?.startsWith('/api/shared-links/me')) {
      const status = meStatus();
      return res.writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(status === 401 ? { message: 'Invalid share key', statusCode: 401 } : { message: 'boom' }));
    }
    res.writeHead(404).end();
  });
  const immichPort = await listen(immich), port = await freePort();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../share/main.ts', import.meta.url))], {
    env: { ...process.env, PORT: String(port), IMMICH_URL: `http://127.0.0.1:${immichPort}`, IPP_URL: 'http://127.0.0.1:9' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on('data', (c) => { if (String(c).includes('share pages on')) resolve(); });
    child.once('exit', (code) => reject(new Error(`share server exited ${code}`)));
  });
  return { base: `http://127.0.0.1:${port}`, close: () => { child.kill(); immich.closeAllConnections(); immich.close(); } };
}

test('Download all with a wrong key (or a locked password link) is 403, not "unavailable"', async (t) => {
  const s = await shareServer(() => 401);
  t.after(s.close);
  for (const path of ['/share-web/zip/NOPE', '/share-web/zip/NOPE?ids=3d537033-47fe-4c0b-af59-1df9d45ed4fc']) {
    const r = await fetch(s.base + path);
    assert.equal(r.status, 403, path);
    assert.equal(await r.text(), 'Not available');
  }
});

test('Download all while Immich is failing is still a 502', async (t) => {
  const s = await shareServer(() => 500);
  t.after(s.close);
  assert.equal((await fetch(s.base + '/share-web/zip/KEY')).status, 502);
});
