import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type PushSub } from '../server/db.ts';
import { makeSender, nudgeText, sendNudge, vapidKeys } from '../server/push.ts';

const sub = (id: string): PushSub => ({ endpoint: `https://push.example/${id}`, keys: { p256dh: 'p', auth: 'a' } });
const card = (id: string, sizeBytes = 2_000_000) => ({ assetId: id, reason: 'blurry' as const, detail: 'x', score: 1, groupId: null, sizeBytes, batchDate: 'd' });

test('VAPID keys are made once and kept', () => {
  const st = openStore(':memory:');
  let made = 0;
  const gen = () => ({ publicKey: `pub${++made}`, privateKey: `priv${made}` });
  assert.deepEqual(vapidKeys(st, gen), { publicKey: 'pub1', privateKey: 'priv1' });
  assert.deepEqual(vapidKeys(st, gen), { publicKey: 'pub1', privateKey: 'priv1' });
  assert.equal(made, 1);
});

test('nudge copy', () => {
  assert.equal(nudgeText(12, 340_000_000), '12 new suggestions, about 340 MB');
  assert.equal(nudgeText(1, 4_000_000), '1 new suggestion, about 4 MB');
});

test('the nudge goes out once a day, only when something is new; broken subscriptions are handled (Review Focus 1, 2)', async () => {
  const st = openStore(':memory:');
  st.addSuggestions([card('old')]);
  st.setMeta('last_nudge_seq', String(st.maxSeq()));
  for (const id of ['gone', 'flaky', 'ok']) st.addSub(sub(id));
  const sent: { endpoint: string; payload: any }[] = [];
  const send = async (s: PushSub, payload: string) => {
    if (s.endpoint.endsWith('gone')) throw Object.assign(new Error('expired'), { statusCode: 410 });
    if (s.endpoint.endsWith('flaky')) throw Object.assign(new Error('push service down'), { statusCode: 503 });
    sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) });
  };

  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-24' }), { sent: 0, removed: 0, skipped: 'none-new' });
  st.addSuggestions([card('n1'), card('n2')]);
  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-24' }), { sent: 0, removed: 0, skipped: 'already-today' });

  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-25' }), { sent: 1, removed: 1 });
  assert.deepEqual(sent, [{ endpoint: 'https://push.example/ok', payload: { title: 'Declutter', body: '2 new suggestions, about 4 MB', url: '/' } }]);
  assert.deepEqual(st.subs().map((s) => s.endpoint), ['https://push.example/flaky', 'https://push.example/ok']);
  // a restart re-reads the same store: still once a day
  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-25' }), { sent: 0, removed: 0, skipped: 'already-today' });
  // nothing new since that nudge
  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-26' }), { sent: 0, removed: 0, skipped: 'none-new' });
});

test('manual nudge: sends again the same day, says what is waiting when nothing is new, keeps the 9 AM one', async () => {
  const st = openStore(':memory:');
  st.addSub(sub('ok'));
  st.setMeta('last_nudge_seq', '0');
  st.addSuggestions([card('a'), card('b')]);
  const sent: string[] = [];
  const send = async (_s: PushSub, payload: string) => { sent.push(JSON.parse(payload).body); };
  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-24', manual: true }), { sent: 1, removed: 0 });
  assert.deepEqual(await sendNudge({ store: st, send, today: '2026-11-24', manual: true }), { sent: 1, removed: 0 });
  assert.deepEqual(sent, ['2 new suggestions, about 4 MB', 'Nothing new. 2 cards waiting for review.']);
  assert.equal(st.getMeta('last_nudge_date'), null); // the 9 AM nudge still goes out
});

test('C1: a day when every send fails does not mark the new cards as announced', async () => {
  const st = openStore(':memory:');
  st.addSub(sub('down'));
  st.setMeta('last_nudge_seq', '0');
  st.addSuggestions([card('a')]);
  const failing = async () => { throw Object.assign(new Error('push service down'), { statusCode: 503 }); };
  assert.deepEqual(await sendNudge({ store: st, send: failing, today: '2026-11-24' }), { sent: 0, removed: 0 });
  assert.equal(st.getMeta('last_nudge_seq'), '0'); // tomorrow's nudge still mentions card a
});

test('C3: pushes give up after 10 seconds instead of hanging', async () => {
  let opts: any;
  const send = makeSender({ publicKey: 'p', privateKey: 'k' }, async (_s: any, _p: any, o: any) => { opts = o; });
  await send(sub('x'), 'hi');
  assert.equal(opts.timeout, 10_000);
  assert.equal(opts.TTL, 12 * 3600);
});
