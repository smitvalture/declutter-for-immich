import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupView } from '../shared/backupView.ts';

const drive = { connected: true, writable: true, freeBytes: 640e9, totalBytes: 1000e9 };

test('running: percent, amounts, speed and time left; only Stop works', () => {
  const v = backupView({ state: 'running', phase: 'copying', percent: 41, bytesDone: 138e9, rateBps: 30e6, etaSec: 6600, drive });
  assert.equal(v.title, 'Backing up');
  assert.equal(v.percent, 41);
  assert.equal(v.detail, '41% · 1.8 GB/min · about 1 h 50 min left');
  assert.deepEqual([v.canStart, v.canStop, v.canDelete], [false, true, false]);
});

test('running before copying starts: an indeterminate bar and what it is doing', () => {
  assert.equal(backupView({ state: 'running', phase: 'scanning', drive }).detail, 'Checking what changed…');
  assert.equal(backupView({ state: 'running', phase: 'dump', drive }).detail, 'Saving the Immich database…');
  assert.equal(backupView({ state: 'running', phase: 'scanning', drive }).percent, null);
});

test('idle with the drive plugged in: Start and Delete', () => {
  const v = backupView({ state: 'done', lastGood: '2026-11-25T06:39:12+05:30', backupBytes: 341e9, drive });
  assert.equal(v.title, 'Backed up');
  assert.deepEqual([v.canStart, v.canStop, v.canDelete], [true, false, true]);
  assert.equal(v.storage, 'Backup uses 341.0 GB · 640.0 GB free on My Passport');
});

test('no drive: Start disabled with a reason; failures say why', () => {
  const v = backupView({ state: 'idle', drive: { connected: false, writable: false, freeBytes: 0, totalBytes: 0 } });
  assert.equal(v.canStart, false);
  assert.equal(v.hint, 'Plug in My Passport to back up.');
  const ro = backupView({ state: 'idle', drive: { connected: true, writable: false, freeBytes: 0, totalBytes: 0 } });
  assert.equal(ro.hint, 'My Passport is read-only. Turn on xntfs (File System Extensions) on the Mac.');
  const f = backupView({ state: 'failed', message: 'rsync exited 23', drive });
  assert.equal(f.title, 'Backup didn’t finish');
  assert.equal(f.hint, 'rsync exited 23');
  assert.equal(f.canStart, true);
});

test('no backup on the drive: nothing to delete', () => {
  const v = backupView({ state: 'idle', backupBytes: 0, drive });
  assert.equal(v.canDelete, false);
  assert.equal(v.storage, 'No backup on My Passport · 640.0 GB free');
});

test('never ran: drive status unknown until the Mac answers', () => {
  const v = backupView({ state: 'idle', drive: null });
  assert.equal(v.title, 'Not backed up yet');
  assert.equal(v.canStart, true);
  assert.equal(v.storage, '');
});
