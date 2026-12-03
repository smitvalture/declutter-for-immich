import { test } from 'node:test';
import assert from 'node:assert/strict';
import { session, watch401 } from '../web/src/session.ts';

test('a 401 reloads into sign-in only once someone is signed in (signed out: it would loop)', async () => {
  let reloads = 0, status = 401;
  const f = watch401((async () => new Response(null, { status })) as typeof fetch, () => reloads++);
  session.signedIn = false;
  await f('/api/push/subscribe');
  assert.equal(reloads, 0, 'on the sign-in screen');
  session.signedIn = true;
  await f('/api/queue');
  assert.equal(reloads, 1, 'session ended elsewhere');
  status = 200;
  await f('/api/queue');
  assert.equal(reloads, 1);
});
