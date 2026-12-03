import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTransition } from '../web/src/transition.ts';

test('uses View Transitions when available and motion is allowed', () => {
  let used = 0, ran = 0;
  const doc = { startViewTransition: (cb: () => void) => { used++; cb(); } };
  withTransition(() => ran++, doc, false);
  assert.deepEqual([used, ran], [1, 1]);
  withTransition(() => ran++, doc, true); // reduced motion: no animation
  withTransition(() => ran++, {}, false); // unsupported browser: just update
  assert.deepEqual([used, ran], [1, 3]);
});
