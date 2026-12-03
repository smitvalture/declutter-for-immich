import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readStatus, request } from '../server/backup.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'backup-'));

test('no status yet (or a garbled one) reads as idle with the drive unknown', () => {
  const d = dir();
  assert.deepEqual(readStatus(d), { state: 'idle', drive: null });
  writeFileSync(join(d, 'status.json'), '{"state": "runn');
  assert.deepEqual(readStatus(d), { state: 'idle', drive: null });
  assert.deepEqual(readStatus(join(d, 'missing-folder')), { state: 'idle', drive: null });
});

test('a valid status passes through', () => {
  const d = dir();
  const s = { state: 'running', phase: 'copying', percent: 41, bytesDone: 1, rateBps: 2, etaSec: 3, drive: { connected: true, writable: true, freeBytes: 5, totalBytes: 9 } };
  writeFileSync(join(d, 'status.json'), JSON.stringify(s));
  assert.deepEqual(readStatus(d), s);
});

test('a request is written atomically as one word, and nothing else is left behind', () => {
  const d = dir();
  request(d, 'start');
  assert.equal(readFileSync(join(d, 'request'), 'utf8'), 'start');
  assert.deepEqual(readdirSync(d).sort(), ['request']);
});

test('unknown actions are refused; delete is refused while a backup runs', () => {
  const d = dir();
  assert.throws(() => request(d, 'rm -rf /' as any), /action/);
  writeFileSync(join(d, 'status.json'), JSON.stringify({ state: 'running', drive: null }));
  assert.throws(() => request(d, 'delete'), /running/);
  assert.equal(existsSync(join(d, 'request')), false);
  request(d, 'stop'); // stop is fine while running
  assert.equal(readFileSync(join(d, 'request'), 'utf8'), 'stop');
});
