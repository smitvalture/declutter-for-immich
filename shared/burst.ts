import type { Card } from '../server/routes.ts';
import { idsOf } from './queue.ts';

/**
 * Bursts start with the sharpest shot (or the first, if none was picked) and any shot in an album marked to keep —
 * except a lone shot restored after another shot of its burst was kept: that one starts unmarked (Delete removes it).
 */
export const initialKeep = (card: Card): Set<string> => card.reason !== 'burst' ? new Set(card.keep ?? []) : // duplicates: Immich's pick
  new Set([...(card.keptShots?.length && idsOf(card).length === 1 ? [] : [card.best ?? card.assetId]), ...(card.albumShots ?? [])]);

export function toggleKeep(keep: Set<string>, id: string): Set<string> {
  const next = new Set(keep);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/** Cards whose photos are picked one by one: bursts, and duplicates (the copy Immich keeps is one of them). */
export const isPick = (card: Card): boolean => card.reason === 'burst' || !!(card.group?.length || card.keep?.length);
/** A pick card's photos: a duplicate's kept copy first (listed once, also after an undo brought it back as a member). */
export const shotsOf = (card: Card): string[] => [...new Set([...(card.keep ?? []), ...idsOf(card)])];

/** The photo on screen: the one tapped on this card, else the sharpest / the kept copy. A video plays its own file. */
export const shownShot = (card: Card, pick: { id: string; shot: string } | null): string =>
  card.type === 'VIDEO' ? card.assetId : pick?.id === card.assetId ? pick.shot : card.best ?? card.keep?.[0] ?? card.assetId;

/** A category ran out: switch to All while anything else waits (no "All caught up" flash), else it's done. */
export const emptyCategory = (category: string, counts: { reason: string; cards: number }[]): 'switching' | 'done' =>
  counts.some((c) => c.reason !== category && c.cards > 0) ? 'switching' : 'done';

/** What Delete does with the current selection: unticked photos go (all of them when none is ticked); something must go. */
export function burstPlan(card: Card, keep: Set<string>) {
  const ids = shotsOf(card);
  const keepIds = ids.filter((id) => keep.has(id)), deleteIds = ids.filter((id) => !keep.has(id));
  return { deleteIds, keepIds, canDelete: deleteIds.length >= 1 };
}

/**
 * What a burst decision actually did, from the server's reply: the card for the undo step (only the shots it
 * recorded; null when nothing was, i.e. decided elsewhere) and how many shots sent for delete were kept as favourites.
 */
export function burstOutcome(card: Card, sentDeletes: string[], reply: { deleted: string[]; kept: string[] }) {
  const recorded = shotsOf(card).filter((id) => reply.deleted.includes(id) || reply.kept.includes(id));
  return {
    decided: recorded.length ? { ...card, assetId: recorded[0], group: recorded.slice(1) } : null,
    favouritesKept: reply.kept.filter((id) => sentDeletes.includes(id)).length,
  };
}

/** The burst selection to show for `card`: what was picked on this card, else its default (never another card's). */
export const selectionFor = (card: Card, picked: { id: string; keep: Set<string> } | null): Set<string> =>
  picked?.id === card.assetId ? picked.keep : initialKeep(card);

/** A shot's preview is missing: another shot of the card → show the main one; the card's own → drop the card. */
export const missingAction = (card: Card, id: string): 'show-main' | 'drop' =>
  id !== card.assetId && shotsOf(card).includes(id) ? 'show-main' : 'drop';
