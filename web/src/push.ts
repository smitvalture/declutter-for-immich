// The daily reminder from the browser's side: permission, push subscription, and telling the server.
export type Reminder = 'unsupported' | 'blocked' | 'on' | 'off';

/** The server's VAPID public key (base64url) as bytes for pushManager.subscribe. */
export function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64url.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** `permission` is null where the browser can't do push at all. */
export function reminderState(permission: NotificationPermission | null, subscribed: boolean): Reminder {
  if (permission === null) return 'unsupported';
  if (permission === 'denied') return 'blocked';
  return permission === 'granted' && subscribed ? 'on' : 'off';
}

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const post = (path: string, body: object) =>
  fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** `p`, or `fallback` if it hasn't settled within `ms` (a service worker that failed to register is never ready). */
export const orTimeout = <T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> =>
  Promise.race([p, new Promise<F>((r) => setTimeout(() => r(fallback), ms))]);

export async function readReminder(): Promise<Reminder> {
  if (!supported()) return 'unsupported';
  const reg = await orTimeout(navigator.serviceWorker.ready, 5000, null);
  if (!reg) return 'unsupported';
  const sub = await reg.pushManager.getSubscription();
  return reminderState(Notification.permission, sub !== null);
}

export async function turnOn(): Promise<Reminder> {
  if (!supported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return reminderState(permission, false);
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await (await fetch('/api/push/key')).json();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  if (!(await post('/api/push/subscribe', { subscription: sub.toJSON() })).ok) {
    await sub.unsubscribe();
    throw new Error('The server didn’t accept the reminder. Try again.');
  }
  return 'on';
}

export async function turnOff(): Promise<Reminder> {
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (sub) {
    await post('/api/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  return 'off';
}

/** Re-send this browser's subscription when the app opens, so the server can't silently lose it. */
export async function syncReminder(): Promise<void> {
  if (!supported() || Notification.permission !== 'granted') return;
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (sub) await post('/api/push/subscribe', { subscription: sub.toJSON() });
}
