import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seeker } from '../web/src/seek.ts';

test('a drag seeks one step at a time and ends where the finger stopped', () => {
  const v = { seeking: false, currentTime: 0 };
  const s = seeker();
  s.to(v, 10);
  assert.equal(v.currentTime, 10);
  v.seeking = true; // the browser is still fetching 10 s
  s.to(v, 20); s.to(v, 30);
  assert.equal(v.currentTime, 10, 'no new seek while one is running');
  v.seeking = false; s.seeked(v);
  assert.equal(v.currentTime, 30, 'the latest position wins, the ones in between are skipped');
  s.seeked(v);
  assert.equal(v.currentTime, 30, 'nothing left to do');
});
