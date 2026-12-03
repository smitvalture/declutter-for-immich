import type { Card } from '../server/routes.ts';

/** One undo step: a single card (which may stand for a duplicate group) or a grid batch. */
export type Entry = Card | { batch: Card[] };
export type QueueState = { cards: Card[]; history: Entry[] };
export type QueueEvent =
  | { type: 'load'; cards: Card[] }
  | { type: 'reset'; cards: Card[] } // category change: new cards, same undo history
  | { type: 'decided'; assetId: string }
  | { type: 'batchDecided'; cards: Card[] } // grid commit: one undo step
  | { type: 'dropped'; assetId: string } // gone from Immich / decided elsewhere: remove, nothing to undo
  | { type: 'restoreHistory'; card: Card } // last decision from the server after a reload
  | { type: 'undone'; entry: Entry }
  | { type: 'forget'; entry: Entry }; // an undo step the server can no longer undo

export const initial: QueueState = { cards: [], history: [] };

/** Every asset a card stands for (a duplicate card covers its whole group). */
export const idsOf = (c: Card): string[] => [c.assetId, ...(c.group ?? [])];
const cardsOf = (e: Entry): Card[] => ('batch' in e ? e.batch : [e]);
/** Every asset an undo step covers. */
export const idsOfEntry = (e: Entry): string[] => cardsOf(e).flatMap(idsOf);

export function reduce(st: QueueState, ev: QueueEvent): QueueState {
  switch (ev.type) {
    case 'load': {
      const covered = new Set(st.cards.flatMap(idsOf));
      const fresh = ev.cards.filter((c) => {
        if (idsOf(c).some((id) => covered.has(id))) return false;
        idsOf(c).forEach((id) => covered.add(id));
        return true;
      });
      return { ...st, cards: [...st.cards, ...fresh] };
    }
    case 'reset':
      return { ...st, cards: ev.cards };
    case 'decided': {
      const card = st.cards.find((c) => c.assetId === ev.assetId);
      if (!card) return st;
      return { cards: st.cards.filter((c) => c !== card), history: [...st.history, card] };
    }
    case 'batchDecided': {
      const ids = new Set(ev.cards.map((c) => c.assetId));
      return { cards: st.cards.filter((c) => !ids.has(c.assetId)), history: [...st.history, { batch: ev.cards }] };
    }
    case 'restoreHistory':
      return st.history.length ? st : { ...st, history: [ev.card] };
    case 'dropped':
      return { ...st, cards: st.cards.filter((c) => c.assetId !== ev.assetId) };
    case 'forget':
      return { ...st, history: st.history.filter((e) => e !== ev.entry) };
    case 'undone': {
      const back = cardsOf(ev.entry);
      const ids = new Set(back.map((c) => c.assetId));
      return {
        cards: [...back, ...st.cards.filter((c) => !ids.has(c.assetId))],
        history: st.history.filter((e) => e !== ev.entry && !idsOfEntry(e).some((id) => ids.has(id))),
      };
    }
  }
}

export const fmtBytes = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1e6))} MB`;
export const fmtFreed = fmtBytes;

/** Video player clock: 1:23, or 1:02:03 past an hour. */
export function fmtClock(secs: number): string {
  const t = Number.isFinite(secs) ? Math.floor(secs) : 0;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
