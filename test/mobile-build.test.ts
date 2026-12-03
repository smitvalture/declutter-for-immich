import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutLines, buildExpiry } from '../mobile/src/lib/build-core.ts';

test('an iPhone build stops opening 7 days after it was built (free provisioning); nothing else shows a date', () => {
  assert.equal(buildExpiry('202611281510', 'ios')?.getTime(), new Date(2026, 11, 5, 15, 10).getTime());
  assert.equal(buildExpiry('1', 'ios'), null, 'development build');
  assert.equal(buildExpiry('202611281510', 'android'), null);
  assert.equal(buildExpiry('2026112815', 'ios'), null, 'too short');
  assert.equal(buildExpiry('202613451510', 'ios'), null, 'impossible date');
  assert.equal(buildExpiry(null, 'ios'), null);
});

test('About lines: version and build, which update runs, the channel, and the stop date', () => {
  assert.deepEqual(aboutLines({ version: '1.0.0', build: '202611281510', updateId: null, channel: 'production', isEmbedded: true, expiry: new Date(2026, 11, 5, 15, 10) }),
    ['Version 1.0.0 (build 202611281510)', 'Update: built in', 'Channel: production', 'This build stops opening on 5 December 2026.']);
  assert.deepEqual(aboutLines({ version: '1.0.0', build: '1', updateId: 'abcdef1234-5678', channel: null, isEmbedded: false, expiry: null }),
    ['Version 1.0.0 (build 1)', 'Update: abcdef12']);
});
