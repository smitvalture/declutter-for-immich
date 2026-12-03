import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtTime, nudgeText } from '../shared/reminder.ts';
import { cutText } from '../shared/progressView.ts';

test('reminder words live in shared (the app uses them too)', () => {
  assert.equal(nudgeText(1, 2e6), '1 new suggestion, about 2 MB');
  assert.equal(nudgeText(3, 1.5e9), '3 new suggestions, about 1.5 GB');
  assert.equal(fmtTime('09:00'), '9 AM');
  assert.equal(fmtTime('21:30'), '9:30 PM');
  assert.equal(fmtTime('00:05'), '12:05 AM');
});

test('what a learnable cut-off means, in words', () => {
  assert.equal(cutText('blurry', 12.34), 'sharpness below 12.3');
  assert.equal(cutText('dark_photo', 20.6), 'brightness below 21');
  assert.equal(cutText('big_video', 2e9), '2.0 GB or bigger');
  assert.equal(cutText('burst', 1), 'shots at least 100% alike');
  assert.equal(cutText('screenshot', 1), null);
});
