// "Your year in photos": a year's assets plus a few Declutter facts, turned into pages. Pure; routes.ts fetches.
import { durationSeconds } from './detect.ts';
import type { Asset } from './immich.ts';
import { localClock } from './schedule.ts';

export type WrappedPage =
  | { kind: 'year'; total: number; videos: number; bytes: number; assetId: string | null }
  | { kind: 'month'; month: string; count: number; assetId: string | null }
  | { kind: 'day'; date: string; count: number; assetId: string | null }
  | { kind: 'places'; places: number; located: number; top: { name: string; count: number }[]; assetId: string | null }
  | { kind: 'cameras'; top: { name: string; share: number }[]; assetId: string | null }
  | { kind: 'video'; seconds: number; date: string; assetId: string }
  | { kind: 'cleanup'; freedBytes: number; deleted: number; waiting: number; assetId: null };
export type Wrapped = { year: number; pages: WrappedPage[] };

const MIN_ITEMS = 100, MIN_TAGGED = 20;

/** The year to look back on: from 26 Dec (that year) to 31 Jan (last year), in the server's time zone; else null. */
export function wrappedYear(now: Date, tz: string): number | null {
  const [y, m, d] = localClock(now, tz).date.split('-').map(Number);
  if (m === 12 && d >= 26) return y;
  if (m === 1) return y - 1;
  return null;
}

/** Groups by key, biggest first; ties go to the smaller key (the earlier date, or A before B). */
function ranked(xs: Asset[], key: (a: Asset) => string | null | undefined): [string, Asset[]][] {
  const m = new Map<string, Asset[]>();
  for (const a of xs) { const k = key(a); if (k) m.set(k, [...(m.get(k) ?? []), a]); }
  return [...m].sort((x, y) => y[1].length - x[1].length || (x[0] < y[0] ? -1 : 1));
}

export function yearInPhotos(assets: Asset[], o: { year: number; tz: string; excluded: (assetId: string) => boolean;
  deletions: { at: string; sizeBytes: number }[]; waiting: number }): Wrapped | null {
  const xs = assets.filter((a) => (a.localDateTime ?? '').startsWith(`${o.year}-`));
  if (xs.length < MIN_ITEMS) return null;
  // A camera photo Declutter isn't suggesting (or has deleted): the middle one by time, so it's the same every time.
  const pick = (group: Asset[]): string | null => {
    const ok = group.filter((a) => a.type === 'IMAGE' && a.exifInfo?.model && !o.excluded(a.id))
      .sort((a, b) => (a.localDateTime! < b.localDateTime! ? -1 : a.localDateTime! > b.localDateTime! ? 1 : a.id < b.id ? -1 : 1));
    return ok.length ? ok[Math.floor(ok.length / 2)].id : null;
  };
  const [month, inMonth] = ranked(xs, (a) => a.localDateTime!.slice(0, 7))[0];
  const [day, onDay] = ranked(xs, (a) => a.localDateTime!.slice(0, 10))[0];
  const pages: WrappedPage[] = [
    { kind: 'year', total: xs.length, videos: xs.filter((a) => a.type === 'VIDEO').length,
      bytes: xs.reduce((n, a) => n + (a.exifInfo?.fileSizeInByte ?? 0), 0), assetId: pick(onDay) },
    { kind: 'month', month, count: inMonth.length, assetId: pick(inMonth) },
    { kind: 'day', date: day, count: onDay.length, assetId: pick(onDay) },
  ];
  const cities = ranked(xs, (a) => a.exifInfo?.city);
  const located = cities.reduce((n, [, g]) => n + g.length, 0);
  if (located >= MIN_TAGGED) pages.push({ kind: 'places', places: cities.length, located, assetId: pick(cities[0][1]),
    top: cities.slice(0, 3).map(([name, g]) => ({ name, count: g.length })) });
  const cams = ranked(xs, (a) => a.exifInfo?.model);
  const withModel = cams.reduce((n, [, g]) => n + g.length, 0);
  if (withModel >= MIN_TAGGED) pages.push({ kind: 'cameras', assetId: pick(cams[0][1]),
    top: cams.slice(0, 3).map(([name, g]) => ({ name, share: g.length / withModel })) });
  const video = xs.filter((a) => a.type === 'VIDEO' && !o.excluded(a.id) && durationSeconds(a.duration) > 0)
    .sort((a, b) => durationSeconds(b.duration) - durationSeconds(a.duration))[0];
  if (video) pages.push({ kind: 'video', seconds: durationSeconds(video.duration), date: video.localDateTime!.slice(0, 10), assetId: video.id });
  const gone = o.deletions.filter((d) => localClock(new Date(d.at), o.tz).date.startsWith(`${o.year}-`));
  if (gone.length || o.waiting) pages.push({ kind: 'cleanup', freedBytes: gone.reduce((n, d) => n + d.sizeBytes, 0),
    deleted: gone.length, waiting: o.waiting, assetId: null });
  return { year: o.year, pages };
}
