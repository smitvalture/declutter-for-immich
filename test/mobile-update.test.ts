import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECK_EVERY_MS, createAutoUpdate } from '../mobile/src/lib/update-core.ts';

function fake(o: { available?: boolean; isNew?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  return {
    calls,
    updates: {
      checkForUpdateAsync: async () => { calls.push('check'); if (o.fail) throw new Error('offline'); return { isAvailable: o.available ?? true }; },
      fetchUpdateAsync: async () => { calls.push('fetch'); return { isNew: o.isNew ?? true }; },
      reloadAsync: async () => { calls.push('reload'); },
    },
  };
}

test('a new update is downloaded in front and applied only once the app is left', async () => {
  const f = fake(); let t = 0;
  const u = createAutoUpdate(f.updates, () => t);
  assert.equal(await u.onActive(), true); // time to ask
  assert.deepEqual(f.calls, ['check', 'fetch']); // no restart while you're using it
  t += CHECK_EVERY_MS; assert.equal(await u.onActive(), false); // asks once
  assert.deepEqual(f.calls, ['check', 'fetch']); // already downloaded: nothing more to ask
  u.restart();
  assert.deepEqual(f.calls, ['check', 'fetch', 'reload']);
});

test('"Restart now" applies it at once', async () => {
  const f = fake();
  const u = createAutoUpdate(f.updates, () => 0);
  u.restart(); // nothing downloaded yet: nothing to do
  await u.onActive(); u.restart();
  assert.deepEqual(f.calls, ['check', 'fetch', 'reload']);
});

test('nothing new: never restarts, and checks again only after the interval', async () => {
  const f = fake({ available: false }); let t = 0;
  const u = createAutoUpdate(f.updates, () => t);
  assert.equal(await u.onActive(), false); u.restart();
  t += CHECK_EVERY_MS - 1; await u.onActive();
  assert.deepEqual(f.calls, ['check']);
  t += 1; await u.onActive();
  assert.deepEqual(f.calls, ['check', 'check']);
});

test('offline or an update that is not new: no restart, no crash', async () => {
  for (const o of [{ fail: true }, { isNew: false }]) {
    const f = fake(o);
    const u = createAutoUpdate(f.updates, () => 0);
    await u.onActive(); u.restart();
    assert.ok(!f.calls.includes('reload'));
  }
});

test('coming back twice at once checks once', async () => {
  const f = fake({ available: false });
  const u = createAutoUpdate(f.updates, () => 0);
  await Promise.all([u.onActive(), u.onActive()]);
  assert.deepEqual(f.calls, ['check']);
});
