// Light video: Jellyfin (native on the Mac, hardware transcoding) streams a 720p ~3 Mbit/s HLS version of a video
// while it plays, so heavy videos seek smoothly away from home. Nothing is stored. Declutter proxies the stream and
// adds the key here, so the browser never sees it (Jellyfin's playlists only use relative names).
import { posix } from 'node:path';

export type Jellyfin = ReturnType<typeof createJellyfin>;

/** The only files a light stream is made of: the playlists and their numbered fMP4 segments. */
export const LIGHT_FILE = /^(master\.m3u8|main\.m3u8|hls1\/main\/-?\d+\.mp4)$/;
const DEVICE = 'declutter';
const LIGHT = { VideoCodec: 'h264', AudioCodec: 'aac', VideoBitrate: '3000000', AudioBitrate: '128000', MaxWidth: '1280',
  MaxHeight: '1280', // the long side, also for portrait: 720×1280 stays in H.264 level 4.1, which phones decode in hardware
  TranscodingMaxAudioChannels: '2', SegmentContainer: 'mp4' };
// The only things the browser passes on (Jellyfin writes them into its playlist URLs): where a segment sits, and the
// playback session. Everything else — item, device, quality — Declutter sets itself.
const FROM_BROWSER: Record<string, RegExp> = {
  runtimeticks: /^\d{1,15}$/, actualsegmentlengthticks: /^\d{1,15}$/, playsessionid: /^[\w-]{1,64}$/,
};
const RETRY_MS = 60_000; // a video Jellyfin hasn't scanned yet (or a failed build) is looked for again at most once a minute
const MAX_AGE_MS = 10 * 60_000; // ids can change when Jellyfin rescans: the index is rebuilt at least this often

/**
 * Jellyfin's fMP4 segments can start audio before 0: FFmpeg shifts AAC back by its priming samples, so the first
 * segment's audio `tfdt` (version 1) is slightly negative (-2112 at 48 kHz). Safari and hls.js accept that; Android's
 * player (ExoPlayer) reads the field as unsigned and refuses the whole stream ("Top bit not zero"). Clamping it to 0
 * moves that segment's audio by about 44 ms. Walks only the boxes (moof → traf → tfdt), never the media data; anything
 * that isn't a well-formed segment passes through unchanged.
 */
export function clampNegativeTfdt(b: Buffer): Buffer {
  const boxes = (start: number, end: number, each: (type: string, at: number, size: number) => void) => {
    for (let o = start; o + 8 <= end;) {
      const size = b.readUInt32BE(o);
      if (size < 8 || o + size > end) return; // malformed (or a 64-bit size): leave the rest alone
      each(b.toString('latin1', o + 4, o + 8), o, size);
      o += size;
    }
  };
  boxes(0, b.length, (type, at, size) => {
    if (type !== 'moof') return;
    boxes(at + 8, at + size, (t, a, sz) => {
      if (t !== 'traf') return;
      boxes(a + 8, a + sz, (tt, x, s2) => {
        if (tt === 'tfdt' && s2 >= 20 && b[x + 8] === 1 && b.readBigInt64BE(x + 12) < 0n) b.writeBigInt64BE(0n, x + 12);
      });
    });
  });
  return b;
}

/** Immich's path inside its container (`/data/library/…`) → the same file where Jellyfin reads it, or null. */
export function lightPath(immichPath: string, immichRoot: string, hostRoot: string): string | null {
  const p = posix.normalize(immichPath);
  return p.startsWith(immichRoot) ? hostRoot + p.slice(immichRoot.length) : null;
}

/** The query sent to Jellyfin: our settings, plus the allowlisted segment fields (any case) from the browser. */
function lightQuery(itemId: string, file: string, browser: URLSearchParams): URLSearchParams {
  const q = new URLSearchParams(LIGHT);
  // Jellyfin stops every transcode of a device when one starts, unless the request names its play session, and finds a
  // running transcode by it. One per video (Jellyfin copies it into the playlist URLs): a new card never stops the one
  // playing, and a stream prepared in the background is picked up when the card opens.
  if (file === 'master.m3u8') q.set('PlaySessionId', `dc-${itemId}`);
  else {
    for (const [k, v] of browser) {
      const ok = FROM_BROWSER[k.toLowerCase()];
      if (ok?.test(v) && ![...q.keys()].some((x) => x.toLowerCase() === k.toLowerCase())) q.set(k, v);
    }
  }
  q.set('MediaSourceId', itemId);
  q.set('DeviceId', DEVICE);
  return q;
}

export function createJellyfin({ baseUrl, apiKey, fetch = globalThis.fetch, now = Date.now, timeoutMs = 15_000, immichRoot, hostRoot }: {
  baseUrl: string; apiKey: string; fetch?: typeof globalThis.fetch; now?: () => number; timeoutMs?: number;
  immichRoot: string; hostRoot: string;
}) {
  const auth = { authorization: `MediaBrowser Token="${apiKey}"` };
  let index: Map<string, string> | null = null;
  let builtAt = -Infinity; // last attempt, successful or not
  let building: Promise<void> | null = null;

  function build(): Promise<void> {
    building ??= (async () => {
      try {
        const r = await fetch(`${baseUrl}/Items?Recursive=true&IncludeItemTypes=Video&Fields=Path`, { headers: auth, signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`Jellyfin /Items failed with HTTP ${r.status}`);
        const { Items } = await r.json() as { Items: { Id: string; Path?: string }[] };
        index = new Map(Items.filter((i) => i.Path).map((i) => [i.Path!, i.Id]));
      } finally {
        builtAt = now();
        building = null;
      }
    })();
    return building;
  }

  return {
    /** Jellyfin's item for an Immich original path, or null if it isn't in Jellyfin (yet) or Jellyfin is down. */
    async itemFor(immichPath: string): Promise<string | null> {
      const host = lightPath(immichPath, immichRoot, hostRoot);
      if (!host) return null;
      const age = now() - builtAt;
      const stale = age >= MAX_AGE_MS || (age >= RETRY_MS && !index?.has(host));
      if (building || stale) await (building ?? build()).catch(() => {});
      return index?.get(host) ?? null;
    },
    /** One file of the light stream. Gives up if Jellyfin doesn't answer in time, or when `signal` (the browser left) fires. */
    async hls(itemId: string, file: string, query: URLSearchParams, range?: string, signal?: AbortSignal): Promise<Response> {
      if (!LIGHT_FILE.test(file)) throw new Error('not a light-stream file');
      const answered = new AbortController();
      const timer = setTimeout(() => answered.abort(new Error('Jellyfin did not answer')), timeoutMs);
      try {
        return await fetch(`${baseUrl}/Videos/${encodeURIComponent(itemId)}/${file}?${lightQuery(itemId, file, query)}`, {
          headers: { ...auth, ...(range && { range }) },
          signal: signal ? AbortSignal.any([answered.signal, signal]) : answered.signal,
        });
      } finally {
        clearTimeout(timer); // only waiting for the answer is timed: a long segment may keep streaming
      }
    },
  };
}
