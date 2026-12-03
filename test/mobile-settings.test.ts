import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../mobile/src/lib/api-core.ts';
import { saveTime, setEnabled } from '../mobile/src/lib/settings-core.ts';

function fakeApi(answer: (path: string, body: any) => [number, object]) {
  const sent: { path: string; body: any }[] = [];
  const api = createApi({ server: 'https://s', token: 't', onSignedOut: () => {},
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = url.replace('https://s', ''), body = init.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ path, body });
      const [status, reply] = answer(path, body);
      return new Response(JSON.stringify(reply), { status });
    }) as unknown as typeof fetch });
  return { api, sent };
}
const bea = { id: 'u2', name: 'Bea', enabled: true, isAdmin: false, freedBytes: 0, deleted: 0, cards: 0 };

test('setEnabled returns the new list, or the server\'s reason when it refuses', async () => {
  const ok = fakeApi(() => [200, { items: [bea] }]);
  assert.deepEqual(await setEnabled(ok.api, 'u2', true), { items: [bea] });
  assert.deepEqual(ok.sent[0], { path: '/api/admin/people/u2', body: { enabled: true } });
  const self = fakeApi(() => [400, { error: 'You can’t turn yourself off' }]);
  assert.deepEqual(await setEnabled(self.api, 'u1', false), { error: 'You can’t turn yourself off' });
  const notAdmin = fakeApi(() => [403, { error: 'Only the admin can do that' }]);
  assert.deepEqual(await setEnabled(notAdmin.api, 'u2', false), { error: 'Only the admin can do that' });
});

test('saveTime sends only a complete, changed time', async () => {
  const none = fakeApi(() => [200, {}]);
  assert.equal(await saveTime(none.api, 'remindAt', '09:00', '09:00'), null);
  assert.equal(none.sent.length, 0);
  const one = fakeApi(() => [200, { scanAt: '04:00', remindAt: '21:30' }]);
  assert.deepEqual(await saveTime(one.api, 'remindAt', '21:30', '09:00'), { scanAt: '04:00', remindAt: '21:30' });
  assert.deepEqual(one.sent[0], { path: '/api/settings', body: { remindAt: '21:30' } });
});
