export type Asset = {
  id: string;
  type: 'IMAGE' | 'VIDEO' | string;
  originalFileName: string;
  originalMimeType?: string;
  originalPath?: string; // inside Immich's container, e.g. /data/library/admin/2025/05/26/VID.mp4
  ownerId?: string;
  isFavorite: boolean;
  isTrashed: boolean;
  duration?: number | string | null; // v3: milliseconds
  width?: number | null;
  height?: number | null;
  localDateTime?: string;
  createdAt?: string; // when it reached Immich
  exifInfo?: { make?: string | null; model?: string | null; fileSizeInByte?: number | null; city?: string | null; country?: string | null;
    exposureTime?: string | null } | null;
};
export type DuplicateGroup = { duplicateId: string; assets: Asset[]; suggestedKeepAssetIds: string[] };
export type Immich = ReturnType<typeof createImmich>;
export type MediaKind = 'preview' | 'thumb' | 'full' | 'video';
/** A detected face box, in the coordinates of an image w × h. */
export type Face = { x1: number; y1: number; x2: number; y2: number; w: number; h: number };

export class ImmichError extends Error {
  status: number;
  constructor(status: number, path: string) {
    super(`Immich ${path} failed with HTTP ${status}`);
    this.status = status;
  }
}

// Queues whose work the flagger depends on (faces, smart search, duplicates, text for receipts).
const PROCESSING_QUEUES = new Set([
  'thumbnailGeneration', 'metadataExtraction', 'faceDetection',
  'facialRecognition', 'smartSearch', 'duplicateDetection', 'ocr',
]);
const TIMEOUT_MS = 60_000; // a hung Immich request counts as "Immich unavailable"


export function createImmich({ baseUrl, apiKey, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS, ownerId }: {
  baseUrl: string; apiKey: string; fetch?: typeof globalThis.fetch; timeoutMs?: number;
  ownerId?: string; // the key's owner: searches then keep only their photos (Immich adds partners shown in the timeline)
}) {
  const own = (items: Asset[]) => (ownerId ? items.filter((a) => a.ownerId === ownerId) : items);
  async function call(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; passStatus?: number[]; stream?: boolean } = {}) {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: { 'x-api-key': apiKey, accept: 'application/json', ...(init.body !== undefined && { 'content-type': 'application/json' }), ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: init.stream ? undefined : AbortSignal.timeout(timeoutMs), // video playback streams for as long as it plays
      });
    } catch {
      throw new ImmichError(503, path); // unreachable / network error
    }
    if (!res.ok && !init.passStatus?.includes(res.status)) throw new ImmichError(res.status, path);
    return res;
  }
  const json = async (path: string, init?: Parameters<typeof call>[1]) => (await call(path, init)).json();

  return {
    async me(): Promise<{ id: string; name: string; isAdmin: boolean }> {
      const u = await json('/users/me');
      return { id: u.id, name: u.name, isAdmin: u.isAdmin };
    },
    duplicates: (): Promise<DuplicateGroup[]> => json('/duplicates'),
    asset: (assetId: string): Promise<Asset> => json(`/assets/${encodeURIComponent(assetId)}`),

    async *searchMetadata(body: object): AsyncGenerator<Asset> {
      for (let page: number | null = 1; page !== null;) {
        const r = await json('/search/metadata', {
          method: 'POST', body: { ...body, withExif: true, visibility: 'timeline', size: 250, page },
        });
        yield* own(r.assets.items);
        page = r.assets.nextPage ? Number(r.assets.nextPage) : null;
      }
    },

    async smartSearch(query: string, max: number): Promise<Asset[]> {
      const r = await json('/search/smart', {
        method: 'POST', body: { query, withExif: true, visibility: 'timeline', size: max, page: 1, isFavorite: false, isNotInAlbum: true },
      });
      return own(r.assets.items);
    },

    async faces(assetId: string): Promise<Face[]> {
      const r: any[] = await json(`/faces?id=${encodeURIComponent(assetId)}`);
      return r.map((f) => ({ x1: f.boundingBoxX1, y1: f.boundingBoxY1, x2: f.boundingBoxX2, y2: f.boundingBoxY2, w: f.imageWidth, h: f.imageHeight }));
    },
    faceCount: async (assetId: string): Promise<number> =>
      (await json(`/faces?id=${encodeURIComponent(assetId)}`)).length,
    /** Text Immich read in the image (empty when OCR is off or found nothing). */
    ocrText: async (assetId: string): Promise<string[]> =>
      ((await json(`/assets/${encodeURIComponent(assetId)}/ocr`)) as { text: string }[]).map((x) => x.text),

    trash: async (ids: string[]) => { await call('/assets', { method: 'DELETE', body: { ids, force: false } }); },
    /** Gone for good: Immich's trash skipped (Empty bin). */
    purge: async (ids: string[]) => { await call('/assets', { method: 'DELETE', body: { ids, force: true } }); },
    restore: async (ids: string[]) => { await call('/trash/restore/assets', { method: 'POST', body: { ids } }); },

    async queuesBusy(): Promise<boolean> {
      const queues: { name: string; statistics: { active: number; waiting: number } }[] = await json('/queues');
      return queues.some((q) => PROCESSING_QUEUES.has(q.name) && q.statistics.active + q.statistics.waiting > 0);
    },

    media(assetId: string, kind: MediaKind, range?: string): Promise<Response> {
      const id = encodeURIComponent(assetId);
      const path = kind === 'video' ? `/assets/${id}/video/playback`
        : `/assets/${id}/thumbnail?size=${({ thumb: 'thumbnail', full: 'fullsize', preview: 'preview' } as const)[kind]}`;
      return call(path, { headers: { accept: '*/*', ...(range && { range }) }, passStatus: [416], stream: kind === 'video' }); // 416: seek past end
    },
  };
}

// What Declutter's per-person key may do: read and trash that person's photos, nothing else.
const KEY_PERMISSIONS = ['asset.read', 'asset.view', 'asset.delete', 'duplicate.read', 'face.read', 'user.read'];

/** Signing in to Declutter with an Immich account: a short Immich session that makes the person a Declutter key. */
export function createImmichAuth({ baseUrl, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS }: {
  baseUrl: string; fetch?: typeof globalThis.fetch; timeoutMs?: number;
}) {
  async function post(path: string, body: object, token?: string): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      });
    } catch {
      throw new ImmichError(503, path);
    }
    if (!res.ok) throw new ImmichError(res.status, path);
    return res.json().catch(() => ({}));
  }
  return {
    async login(email: string, password: string): Promise<{ token: string; id: string; name: string; isAdmin: boolean }> {
      const r = await post('/auth/login', { email, password });
      return { token: r.accessToken, id: r.userId, name: r.name, isAdmin: r.isAdmin };
    },
    createKey: async (token: string): Promise<string> => (await post('/api-keys', { name: 'Declutter', permissions: KEY_PERMISSIONS }, token)).secret,
    logout: async (token: string) => { await post('/auth/logout', {}, token); },
  };
}
export type ImmichAuth = ReturnType<typeof createImmichAuth>;
