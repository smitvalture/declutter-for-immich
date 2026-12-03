import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyBytes, orTimeout, reminderState } from '../web/src/push.ts';
import { scanText } from '../shared/scan.ts';
import { sendText } from '../shared/reminder.ts';
import { readFileSync } from 'node:fs';

test('the server key is decoded from base64url for the browser', () => {
  assert.deepEqual([...keyBytes('AQID_-8')], [1, 2, 3, 255, 239]);
});

test('reminder button states', () => {
  assert.equal(reminderState(null, false), 'unsupported'); // no Notification / service worker (e.g. iPhone Safari outside the installed app)
  assert.equal(reminderState('denied', false), 'blocked');
  assert.equal(reminderState('granted', true), 'on');
  assert.equal(reminderState('granted', false), 'off');
  assert.equal(reminderState('default', false), 'off');
});

test('scan now: says what happened', () => {
  assert.equal(scanText(200, { skippedBusy: false, added: 3 }), 'Scan done: 3 new suggestions added.');
  assert.equal(scanText(200, { skippedBusy: false, added: 1 }), 'Scan done: 1 new suggestion added.');
  assert.equal(scanText(200, { skippedBusy: false, added: 0 }), 'Scan done. Nothing new to suggest.');
  assert.equal(scanText(200, { skippedBusy: true, added: 0 }), 'Immich is still processing new photos. Try again when it’s done.');
  assert.equal(scanText(409, { error: 'x' }), 'A scan is already running. Check back in a few minutes.');
  assert.equal(scanText(502, { error: 'Immich unavailable' }), 'Couldn’t scan right now. Try again later.');
});

test('send reminder now: says where it went', () => {
  assert.equal(sendText({ sent: 2, removed: 0 }), 'Sent to 2 devices.');
  assert.equal(sendText({ sent: 1, removed: 0 }), 'Sent to 1 device.');
  assert.equal(sendText({ sent: 0, removed: 0, skipped: 'no-subscribers' }), 'No device has the daily reminder on. Turn it on first.');
  assert.equal(sendText({ sent: 0, removed: 1 }), 'Couldn’t reach your devices. Try again.');
});

test('C5: a service worker that never gets ready can\'t leave the reminder section blank', async () => {
  assert.equal(await orTimeout(new Promise(() => {}), 20, 'unsupported'), 'unsupported');
  assert.equal(await orTimeout(Promise.resolve('on'), 20, 'unsupported'), 'on');
});

test('C6: the notification badge is a monochrome icon with transparency (Android paints it as a mask)', () => {
  assert.match(readFileSync('web/public/sw.js', 'utf8'), /badge: '\/badge-96\.png'/);
  const png = readFileSync('web/public/badge-96.png');
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png[25], 6); // colour type 6 = RGBA
});

test('review #1: a time is saved only when complete and different (no half-typed saves)', async () => {
  const { timeToSave } = await import('../shared/reminder.ts');
  assert.equal(timeToSave('21:30', '09:00'), '21:30');
  assert.equal(timeToSave('09:00', '09:00'), null); // unchanged
  assert.equal(timeToSave('', '09:00'), null);      // cleared / incomplete
  assert.equal(timeToSave('2:3', '09:00'), null);
});
