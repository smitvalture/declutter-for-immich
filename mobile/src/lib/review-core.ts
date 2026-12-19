// Review decisions, undo and the grid commit: plain TypeScript (no React Native), tested by the root runner.
// Same requests and wording as the web app's App.tsx.
import type { Card } from '../../../server/routes.ts';
import { burstOutcome, burstPlan, isPick, shotsOf, shownShot } from '../../../shared/burst.ts';
import { isHeavy, startsLight } from '../../../shared/videoQuality.ts';
import { TITLE } from '../../../shared/describe.ts';
import { idsOf, idsOfEntry, type Entry } from '../../../shared/queue.ts';
import { ApiError, type Api } from './api-core.ts';
import { demoMedia, DEMO_SERVER } from './demo-core.ts';

export type Verdict = 'delete' | 'keep' | 'later';
export type DecideResult = { kind: 'decided'; as: Card; note: string } | { kind: 'elsewhere' };

export const MESSAGES = {
  elsewhere: 'This one was already decided on another device. Check Immich’s Trash if you need it back.',
  changed: 'That one changed on another device, so it can’t be undone here.',
  gone: 'That item was already emptied from Immich’s Trash, so it can’t come back.',
  later: 'Back in 3 days',
  allKept: 'Every photo is marked to keep. Tap one to delete it, or press Keep.',
};
const STATUS_FOR = { delete: 'deleted', keep: 'kept', later: 'later' } as const;

export const queuePath = (category: string, limit = 12): string =>
  `/api/queue?limit=${limit}${category ? `&reason=${encodeURIComponent(category)}` : ''}`;

export const mediaUri = (server: string, id: string, kind: 'thumb' | 'preview' | 'video' | 'light'): string =>
  server === DEMO_SERVER ? demoMedia(id, kind) : `${server}/media/${encodeURIComponent(id)}/${kind === 'light' ? 'light/master.m3u8' : kind}`;

/** A category as the menu lists it: its title and how many cards wait. */
export const categoryLabel = (c: { reason: string; cards: number }): string => `${TITLE[c.reason] ?? c.reason}  ${c.cards.toLocaleString('en-IN')}`;

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

/** POST whose 409/410 replies carry an answer: returns status and body; any other failure throws like `api.post`. */
async function answered(api: Api, path: string, body: object): Promise<{ status: number; body: any }> {
  const res = await api.raw(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const reply = await res.json().catch(() => ({}));
  if (res.status === 502) throw new ApiError(502, 'Can’t reach Immich right now. Try again in a moment.');
  if (!res.ok && res.status !== 409 && res.status !== 410) throw new ApiError(res.status, `Something went wrong (error ${res.status}).`);
  return { status: res.status, body: reply };
}

/**
 * One decision on the card on screen. Bursts and duplicates (not Later): Delete removes the unticked photos and keeps
 * the ticked ones, Keep keeps them all, in one batch. Everything else: each copy the card stands for, one by one.
 */
export async function decideCard(api: Api, card: Card, action: Verdict, keep: Set<string>): Promise<DecideResult> {
  if (isPick(card) && action !== 'later') {
    const plan = burstPlan(card, keep);
    if (action === 'delete' && !plan.canDelete) throw new Error(MESSAGES.allKept);
    const body = action === 'delete' ? { deleteIds: plan.deleteIds, keepIds: plan.keepIds } : { deleteIds: [], keepIds: idsOf(card) };
    const r = await answered(api, '/api/decide-batch', body);
    if (r.status !== 200) throw new Error(r.body.error ?? 'Nothing was changed.');
    const out = burstOutcome(card, body.deleteIds, r.body);
    if (!out.decided) return { kind: 'elsewhere' };
    return { kind: 'decided', as: out.decided, note: out.favouritesKept ? `${plural(out.favouritesKept, 'favourite')} kept` : '' };
  }
  let elsewhere = false;
  for (const id of idsOf(card)) {
    const r = await answered(api, '/api/decide', { assetId: id, action });
    if (r.status === 409 && r.body.status !== STATUS_FOR[action]) elsewhere = true;
  }
  return elsewhere ? { kind: 'elsewhere' } : { kind: 'decided', as: card, note: '' };
}

/** Undo one step: undone, changed on another device (409), or every item already emptied from the trash (410). */
export async function undoEntry(api: Api, entry: Entry): Promise<'undone' | 'changed' | 'gone'> {
  const ids = idsOfEntry(entry);
  const r = await answered(api, '/api/undo', { assetIds: ids });
  if (r.status === 409) return 'changed';
  if (r.status === 410 && r.body.gone?.length === ids.length) return 'gone';
  return 'undone';
}

/** Grid commit: marked → trash, unmarked → kept forever. `done` = the cards the server recorded (one undo step). */
export async function commitGrid(api: Api, del: Card[], keep: Card[]): Promise<{ done: Card[]; gone: string[]; toast: string }> {
  const r = await answered(api, '/api/decide-batch', { deleteIds: del.flatMap(idsOf), keepIds: keep.flatMap(idsOf) });
  if (r.status !== 200) throw new Error(r.body.error ?? 'Nothing was changed.');
  const { deleted, kept, gone } = r.body as { deleted: string[]; kept: string[]; gone: string[] };
  const recorded = new Set([...deleted, ...kept]);
  const favs = kept.filter((id) => del.some((c) => c.assetId === id)).length;
  const toast = favs ? `${deleted.length} deleted. ${plural(favs, 'favourite')} kept.` : deleted.length ? `${deleted.length} deleted` : 'All kept';
  return { done: [...del, ...keep].filter((c) => recorded.has(c.assetId)), gone, toast };
}

/** A gate for actions: one started while another runs does nothing (two quick swipes decide one card once). */
export function oneAtATime(): <T>(fn: () => Promise<T>) => Promise<T | undefined> {
  let running = false;
  return async (fn) => {
    if (running) return undefined;
    running = true;
    try { return await fn(); } finally { running = false; }
  };
}

/** The line under a pick card's photos: what Delete removes and keeps (the web app's wording). */
export function pickLine(card: Card, plan: { deleteIds: string[]; keepIds: string[] }): string {
  const earlier = card.keptShots?.length ?? 0;
  const what = plan.keepIds.length === 0 && !earlier ? `Delete removes all ${plan.deleteIds.length}.`
    : `Delete removes ${plan.deleteIds.length}, keeps ${plan.keepIds.length}.${earlier
      ? ` ${earlier} shot${earlier > 1 ? 's' : ''} kept earlier stay${earlier > 1 ? '' : 's'}.` : ' Keep keeps all.'}`;
  return `${what} Tap a photo to see it, its circle to keep or delete it.`;
}

/** Restore one deleted item (Recently deleted): back from Immich's trash and into the review queue. */
export async function restoreItem(api: Api, assetId: string): Promise<'restored' | 'gone' | 'changed'> {
  const r = await undoEntry(api, { assetId, reason: '', detail: '', type: '', date: '' });
  return r === 'undone' ? 'restored' : r;
}

const AHEAD = 5; // cards whose photo (or video still) loads before it's needed

/** Images to load ahead: the other shots of the card on screen (tapping one shows it at once), then the next cards. */
export function preloadUris(cards: Card[], server: string): string[] {
  const [current, ...rest] = cards;
  if (!current) return [];
  const shots = isPick(current) ? shotsOf(current).filter((id) => id !== shownShot(current, null)) : [];
  const next = rest.slice(0, AHEAD).map((c) => shownShot(c, null));
  return [...new Set([...shots, ...next])].map((id) => mediaUri(server, id, 'preview'));
}

/** How to get the next video ready: its Light stream, a small original, or nothing (a heavy original: too much data). */
export function videoPreload(card: Card, quality: string | null): 'light' | 'original' | null {
  if (card.type !== 'VIDEO') return null;
  if (startsLight(card, quality)) return 'light';
  return isHeavy(card) ? null : 'original';
}
