/** Above this, a video starts on the light stream (Jellyfin 720p ~3 Mbit/s): away from home the route is ~2–5 Mbit/s. */
export const LIGHT_BPS = 8_000_000;

export const isHeavy = (c: { sizeBytes?: number; duration?: number | null }): boolean =>
  !!c.sizeBytes && !!c.duration && (c.sizeBytes * 8) / (c.duration / 1000) > LIGHT_BPS;

export type QualityChoice = 'light' | 'original';

/** Heavy videos start light unless Original was the last choice; small videos always play the original. */
export const startsLight = (c: Parameters<typeof isHeavy>[0], choice: string | null): boolean =>
  isHeavy(c) && choice !== 'original';

/** Starts Jellyfin preparing a light stream (master → main → first segment), so the card opens already moving.
 *  Jellyfin keeps a prepared stream until about a minute after the last request. `headers` sign the requests
 *  (the app's bearer token; the web app relies on its cookie). */
export async function warmLight(assetId: string, base: string, fetch = globalThis.fetch, headers: Record<string, string> = {}): Promise<void> {
  let url = new URL(`/media/${encodeURIComponent(assetId)}/light/master.m3u8`, base);
  for (let i = 0; i < 2; i++) {
    const r = await fetch(url, { headers });
    if (!r.ok) return;
    const next = (await r.text()).split('\n').find((l) => l && !l.startsWith('#'));
    if (!next) return;
    url = new URL(next, url);
  }
  const r = await fetch(url, { headers: { ...headers, range: 'bytes=0-0' } }); // answered once Jellyfin has made it: one byte back
  await r.body?.cancel();
}
