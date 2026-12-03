import { generateVAPIDKeys, sendNotification } from 'web-push';
import type { PushSub, Store } from './db.ts';
import { nudgeText } from '../shared/reminder.ts';

type Keys = { publicKey: string; privateKey: string };
export type Send = (sub: PushSub, payload: string) => Promise<unknown>;

/** The server's VAPID key pair: made on first start, then kept in the store (/data). */
export function vapidKeys(store: Pick<Store, 'getMeta' | 'setMeta'>, generate: () => Keys = generateVAPIDKeys): Keys {
  const saved = store.getMeta('vapid');
  if (saved) return JSON.parse(saved);
  const keys = generate();
  store.setMeta('vapid', JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }));
  return keys;
}

/** Sends through the browser's push service; web-push encrypts the payload end to end. */
export const makeSender = (keys: Keys, send: typeof sendNotification = sendNotification): Send => (sub, payload) =>
  send(sub, payload, { vapidDetails: { subject: 'mailto:declutter@example.com', ...keys }, TTL: 12 * 3600, timeout: 10_000 }); // a hung push service gives up

export const message = (body: string) => JSON.stringify({ title: 'Declutter', body, url: '/' });
export { nudgeText };

/**
 * The daily nudge: once per day (remembered in the store, so restarts can't repeat it), only when cards were added
 * since the last one. A subscription the push service says is gone (404/410) is removed; other failures keep it.
 * Manual (the app's "Send reminder now"): any time, doesn't use up the 9 AM one, and says what's waiting if nothing is new.
 */
export async function sendNudge({ store, send, today, manual = false }: { store: Store; send: Send; today: string; manual?: boolean }) {
  const result = (sent: number, removed: number, skipped?: 'none-new' | 'already-today' | 'no-subscribers') =>
    ({ sent, removed, ...(skipped && { skipped }) });
  if (!manual) {
    if (store.getMeta('last_nudge_date') === today) return result(0, 0, 'already-today');
    store.setMeta('last_nudge_date', today);
  }
  const subs = store.subs();
  if (!subs.length) return result(0, 0, 'no-subscribers');
  const { cards, bytes } = store.newCardsAfter(Number(store.getMeta('last_nudge_seq') ?? 0));
  if (!cards && !manual) return result(0, 0, 'none-new');
  const waiting = store.stats().cards;
  const body = cards ? nudgeText(cards, bytes) : `Nothing new. ${waiting} card${waiting === 1 ? '' : 's'} waiting for review.`;
  const upTo = store.maxSeq();
  let sent = 0, removed = 0;
  for (const sub of subs) {
    try {
      await send(sub, message(body));
      sent++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) { store.removeSub(sub.endpoint); removed++; }
      else console.error('push failed:', e?.statusCode ?? '', e instanceof Error ? e.message : e);
    }
  }
  if (sent) store.setMeta('last_nudge_seq', String(upTo)); // nothing delivered: tomorrow's nudge still announces these
  return result(sent, removed);
}
