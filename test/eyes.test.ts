import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startEyes } from '../server/eyes.ts';

// Only the hang case waits out its timeout; the rest allow for a slow start under a busy test run.
const fake = (js: string, timeoutMs = 5000) => startEyes({ cmd: [process.execPath, '-e', js], timeoutMs });
const face = { x1: 0, y1: 0, x2: 10, y2: 10, w: 100, h: 100 };

test('eyes: a reply line becomes the count', async () => {
  const e = fake(`process.stdin.on('data', () => console.log(JSON.stringify({ closed: 2 })))`);
  assert.equal(await e.closedEyes(Buffer.from('x'), [face]), 2);
  e.stop();
});

test('eyes: no faces asks nothing', async () => {
  const e = fake(`process.exit(1)`);
  assert.equal(await e.closedEyes(Buffer.from('x'), []), 0);
  e.stop();
});

test('eyes: requests queue, one answer each', async () => {
  const e = fake(`let n = 0; require('readline').createInterface({ input: process.stdin }).on('line', () => console.log(JSON.stringify({ closed: ++n })))`);
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => e.closedEyes(Buffer.from('x'), [face]))), [1, 2, 3]);
  e.stop();
});

test('eyes: exit, garbage, an error reply or a hang all give null, and later calls null at once', async () => {
  for (const js of [`process.exit(1)`, `process.stdin.on('data', () => console.log('nope'))`,
    `process.stdin.on('data', () => console.log(JSON.stringify({ error: 'bad' })))`, `setInterval(() => {}, 1000)`]) {
    const e = fake(js, js.startsWith('setInterval') ? 300 : 5000);
    assert.equal(await e.closedEyes(Buffer.from('x'), [face]), null, js);
    const t = Date.now();
    assert.equal(await e.closedEyes(Buffer.from('x'), [face]), null);
    assert.ok(Date.now() - t < 100);
    e.stop();
  }
});

test('eyes: a command that cannot even be spawned gives null, every time', async () => {
  const e = startEyes({ cmd: [''] });
  assert.equal(await e.closedEyes(Buffer.from('x'), [face]), null);
  assert.equal(await e.closedEyes(Buffer.from('x'), [face]), null);
  e.stop();
});

test('eyes: a failure says so once in the log; stopping does not', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const e = fake(`process.stdin.on('data', () => console.log('nope'))`);
  await e.closedEyes(Buffer.from('x'), [face]);
  await e.closedEyes(Buffer.from('x'), [face]);
  e.stop();
  assert.equal(warn.mock.callCount(), 1);
  const ok = fake(`process.stdin.on('data', () => console.log(JSON.stringify({ closed: 0 })))`);
  await ok.closedEyes(Buffer.from('x'), [face]);
  ok.stop();
  await new Promise((r) => setTimeout(r, 100)); // let the exit after stop() arrive
  assert.equal(warn.mock.callCount(), 1);
});

test('eyes: a missing program gives null', async () => {
  const e = startEyes({ cmd: ['/nonexistent/python3', 'x.py'] });
  assert.equal(await e.closedEyes(Buffer.from('x'), [face]), null);
  e.stop();
});

const real = process.env.EYES_PYTHON && process.env.EYES_MODEL;
test('eyes (real MediaPipe): an unreadable face counts as open; a bad image gives null', { skip: !real && 'set EYES_PYTHON and EYES_MODEL' }, async () => {
  const grey = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#808080' } }).jpeg().toBuffer();
  const e = startEyes();
  assert.equal(await e.closedEyes(grey, [{ x1: 100, y1: 100, x2: 200, y2: 200, w: 300, h: 300 }]), 0);
  e.stop();
  const bad = startEyes();
  assert.equal(await bad.closedEyes(Buffer.from('not a jpeg'), [face]), null);
  bad.stop();
});
