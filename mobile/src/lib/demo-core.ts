// Demo mode ("Try with sample photos"): a stand-in Declutter server inside the app, for people without one
// (and Google Play's reviewers). Plain TypeScript, tested by the root runner. Photos are Unsplash pictures served by
// Lorem Picsum, so nothing personal is bundled. Decisions live in memory: the sample library resets when the app restarts.

/** The demo's server address: `.invalid` never resolves, so nothing can reach a real server by mistake. */
export const DEMO_SERVER = 'https://demo.invalid';

type Photo = { pic: number; w: number; h: number; blur?: number };
type Row = {
  assetId: string; reason: string; detail: string; groupId: string | null; keepIds: string[]; best: boolean;
  sizeBytes: number; takenAt: string; status: 'pending' | 'deleted' | 'kept' | 'later' | 'purged';
  at?: string; adopted?: boolean; // adopted: a duplicate's kept copy, deleted as well
};

const MB = 1024 * 1024;
const PHOTOS: Record<string, Photo> = {
  'burst-1': { pic: 169, w: 1200, h: 800 }, 'burst-2': { pic: 169, w: 1200, h: 820 },
  'burst-3': { pic: 169, w: 1200, h: 790 }, 'burst-4': { pic: 169, w: 1200, h: 840 },
  'dup-1-keep': { pic: 133, w: 1200, h: 900 }, 'dup-1': { pic: 133, w: 1200, h: 900 },
  'dup-2-keep': { pic: 146, w: 1200, h: 900 }, 'dup-2': { pic: 146, w: 1200, h: 900 },
  'blurry-1': { pic: 163, w: 1200, h: 900, blur: 6 }, 'blurry-2': { pic: 193, w: 900, h: 1200, blur: 5 },
  'wa-1': { pic: 102, w: 1000, h: 1000 }, 'wa-2': { pic: 118, w: 900, h: 1200 },
  'new-1': { pic: 106, w: 1200, h: 900 }, 'new-2': { pic: 112, w: 900, h: 1200 },
  'new-3': { pic: 115, w: 1200, h: 800 }, 'new-4': { pic: 127, w: 1200, h: 900 },
};

/** A sample photo's address; thumbs are square crops, like Immich's. */
export function demoMedia(id: string, kind: 'thumb' | 'preview' | 'video' | 'light'): string {
  const p = PHOTOS[id] ?? { pic: 10, w: 1200, h: 900 };
  const [w, h] = kind === 'thumb' ? [300, 300] : [p.w, p.h];
  return `https://picsum.photos/id/${p.pic}/${w}/${h}${p.blur ? `?blur=${p.blur}` : ''}`;
}

function sampleLibrary(now: Date): Row[] {
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
  const row = (assetId: string, reason: string, detail: string, takenAt: string, x: Partial<Row> = {}): Row =>
    ({ assetId, reason, detail, groupId: null, keepIds: [], best: false, sizeBytes: Math.round((2 + (assetId.length % 3)) * MB), takenAt, status: 'pending', ...x });
  return [
    ...[1, 2, 3, 4].map((n) => row(`burst-${n}`, 'burst', 'Burst', `2025-06-14T18:30:0${n}.000Z`, { groupId: 'burst', best: n === 3 })),
    row('dup-1', 'duplicate', 'Duplicate', '2025-04-12T15:03:00.000Z', { groupId: 'dup-1', keepIds: ['dup-1-keep'] }),
    row('dup-2', 'duplicate', 'Duplicate', '2024-09-22T10:11:00.000Z', { groupId: 'dup-2', keepIds: ['dup-2-keep'] }),
    row('blurry-1', 'blurry', 'Looks blurry', '2025-03-08T20:15:44.000Z'),
    row('blurry-2', 'blurry', 'Looks blurry', '2024-07-11T16:41:02.000Z'),
    row('wa-1', 'whatsapp', 'WhatsApp forward', '2025-04-02T19:12:00.000Z'),
    row('wa-2', 'whatsapp', 'WhatsApp forward', '2024-11-15T08:44:00.000Z'),
    ...[1, 2, 3, 4].map((n) => row(`new-${n}`, 'new', 'New', daysAgo(n))),
  ];
}

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A `fetch` that answers the app's requests from a fresh sample library (one per call: each sign-in starts over). */
export function createDemoFetch(now = () => new Date()): typeof globalThis.fetch {
  const rows = sampleLibrary(now());
  const find = (id: string) => rows.find((r) => r.assetId === id);
  const pending = (reason?: string) => rows.filter((r) => r.status === 'pending' && (!reason || r.reason === reason));
  const cardCount = (rs: Row[]) => new Set(rs.map((r) => r.groupId ?? r.assetId)).size;
  const record = (r: Row, action: 'delete' | 'keep' | 'later') => {
    r.status = action === 'delete' ? 'deleted' : action === 'keep' ? 'kept' : 'later';
    r.at = now().toISOString();
  };

  function queue(limit: number, reason?: string) {
    const seen = new Set<string>(), cards = [];
    for (const first of pending(reason)) {
      if (cards.length >= limit) break;
      if (first.groupId) { if (seen.has(first.groupId)) continue; seen.add(first.groupId); }
      const members = first.groupId ? pending().filter((r) => r.groupId === first.groupId) : [first];
      const kept = first.reason === 'burst' ? rows.filter((r) => r.groupId === first.groupId && r.status === 'kept').map((r) => r.assetId) : [];
      cards.push({
        assetId: first.assetId, reason: first.reason, detail: first.detail, type: 'IMAGE', date: first.takenAt,
        ...(first.groupId && members.length > 1 && { group: members.slice(1).map((r) => r.assetId) }),
        ...(first.keepIds.length && { keep: first.keepIds }),
        sizeBytes: first.sizeBytes, camera: 'Google Pixel 8', place: null, freesBytes: members.reduce((n, r) => n + r.sizeBytes, 0),
        ...(members.some((r) => r.best) && { best: members.find((r) => r.best)!.assetId }),
        ...(kept.length && { keptShots: kept }),
      });
    }
    return cards;
  }

  function stats() {
    const n = (s: Row['status'][]) => rows.filter((r) => s.includes(r.status));
    return { pending: pending().length, cards: cardCount(pending()), deleted: n(['deleted', 'purged']).length, kept: n(['kept']).length,
      later: n(['later']).length, freedBytes: n(['deleted', 'purged']).reduce((x, r) => x + r.sizeBytes, 0) };
  }

  function progress() {
    const t = now(), monday = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 6) % 7));
    const weeks = Array.from({ length: 12 }, (_, i) => {
      const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - (11 - i) * 7);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
      const bytes = rows.filter((r) => (r.status === 'deleted' || r.status === 'purged') && r.at && new Date(r.at) >= start && new Date(r.at) < end)
        .reduce((x, r) => x + r.sizeBytes, 0);
      return { week: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`, bytes };
    });
    const { deleted, kept, later, freedBytes } = stats();
    const reasons = [...new Set(rows.map((r) => r.reason))].map((reason) => {
      const mine = rows.filter((r) => r.reason === reason), decided = mine.filter((r) => r.status === 'deleted' || r.status === 'purged' || r.status === 'kept');
      return { reason, suggestions: mine.length, decisions: decided.length, keepRate: decided.length ? decided.filter((r) => r.status === 'kept').length / decided.length : null };
    });
    return { weeks, totals: { deleted, kept, later, freedBytes }, reasons };
  }

  let times = { scanAt: '04:00', remindAt: '09:00' };
  // Sample housemates, so the admin's People list shows (and can be turned off and on) in the demo.
  const others = [
    { id: 'demo-bea', name: 'Bea', enabled: true, isAdmin: false, freedBytes: 2.4e9, deleted: 318, cards: 12 },
    { id: 'demo-ana', name: 'Ana', enabled: false, isAdmin: false, freedBytes: 0, deleted: 0, cards: 0 },
  ];
  const people = () => {
    const { deleted, freedBytes } = stats();
    return { items: [{ id: 'demo', name: 'Sample photos', enabled: true, isAdmin: true, freedBytes, deleted, cards: cardCount(pending()) }, ...others] };
  };
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input)), p = url.pathname, method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (method === 'GET') {
      if (p === '/api/me') return json(200, { name: 'Sample photos', isAdmin: true, enabled: true }); // admin, so every screen is reachable
      if (p === '/api/admin/people') return json(200, people());
      if (p === '/api/queue') return json(200, { items: queue(Number(url.searchParams.get('limit') ?? 10), url.searchParams.get('reason') ?? undefined) });
      if (p === '/api/categories') {
        const reasons = [...new Set(pending().map((r) => r.reason))];
        return json(200, { items: reasons.map((reason) => ({ reason, cards: cardCount(pending(reason)) })) });
      }
      if (p === '/api/stats') return json(200, stats());
      if (p === '/api/recent') {
        const gone = rows.filter((r) => r.status === 'deleted' || r.status === 'purged').sort((a, b) => b.at!.localeCompare(a.at!));
        return json(200, { items: gone.map((r) => ({ assetId: r.assetId, reason: r.reason, at: r.at, sizeBytes: r.sizeBytes, inTrash: r.status === 'deleted', inLibrary: false })) });
      }
      if (p === '/api/progress') return json(200, progress());
      if (p === '/api/last') return json(200, { last: null }); // ponytail: Undo after a restart isn't offered in the demo
      if (p === '/api/settings') return json(200, times);
      if (p === '/api/scans') return json(200, { items: [] });
      if (p === '/api/scan') return json(200, { running: null, last: null });
      if (p === '/api/new-since') return json(200, { cards: 0, bytes: 0, upTo: 0 });
    }
    if (method === 'POST') {
      if (p === '/api/decide') {
        const r = find(body.assetId);
        if (!r || r.status !== 'pending') return json(409, { error: 'Not pending', status: r?.status ?? null });
        record(r, body.action);
        return json(200, { ok: true, status: r.status });
      }
      if (p === '/api/decide-batch') {
        const deleted: string[] = [], kept: string[] = [];
        for (const id of body.deleteIds as string[]) {
          let r = find(id);
          if (!r) { // a duplicate's kept copy may go too
            const of = rows.find((x) => x.keepIds.includes(id));
            if (!of) continue;
            r = { ...of, assetId: id, keepIds: [], status: 'pending', adopted: true };
            rows.push(r);
          }
          if (r.status !== 'pending') continue;
          record(r, 'delete'); deleted.push(id);
        }
        for (const id of body.keepIds as string[]) { const r = find(id); if (r?.status === 'pending') { record(r, 'keep'); kept.push(id); } }
        return json(200, { deleted, kept, gone: [] });
      }
      if (p === '/api/undo') {
        const ids = body.assetIds as string[], rs = ids.map(find);
        if (rs.some((r) => !r || r.status === 'pending' || r.status === 'purged')) return json(409, { error: 'Nothing to undo for these assets' });
        const undone = rs.map((r) => ({ assetId: r!.assetId, action: r!.status === 'deleted' ? 'delete' : r!.status === 'kept' ? 'keep' : 'later' }));
        for (const r of rs) {
          if (r!.adopted) rows.splice(rows.indexOf(r!), 1); else { r!.status = 'pending'; delete r!.at; }
        }
        return json(200, { undone });
      }
      if (p === '/api/deleted/purge') {
        const purged = (body.assetIds as string[]).filter((id) => { const r = find(id); if (r?.status !== 'deleted') return false; r.status = 'purged'; return true; });
        return json(200, { purged, skipped: (body.assetIds as string[]).filter((id) => !purged.includes(id)) });
      }
      if (p === '/api/settings') { times = { ...times, ...body }; return json(200, times); }
      if (p.startsWith('/api/admin/people/')) {
        const o = others.find((x) => x.id === decodeURIComponent(p.slice('/api/admin/people/'.length)));
        if (!o) return json(404, { error: 'No such person' });
        o.enabled = !!body.enabled;
        return json(200, people());
      }
      if (p === '/api/flag-now') return json(200, { skippedBusy: false, added: 0 });
      if (p === '/api/thresholds/reset') return json(200, { threshold: 0 });
      if (p === '/api/logout') return json(200, { ok: true });
    }
    return json(404, { error: 'Not in the demo' });
  }) as typeof globalThis.fetch;
}
