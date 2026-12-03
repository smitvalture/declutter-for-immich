// The parts of web-push (no bundled types) this app uses.
declare module 'web-push' {
  type Keys = { publicKey: string; privateKey: string };
  export function generateVAPIDKeys(): Keys;
  export function sendNotification(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string,
    options: { vapidDetails: Keys & { subject: string }; TTL?: number; timeout?: number }): Promise<unknown>;
}
