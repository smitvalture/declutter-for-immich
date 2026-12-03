// The Quick review widget's pure parts: which cards it shows, and what its taps send to the server.
import type { Card } from '../../../server/routes.ts';
import { isPick } from '../../../shared/burst.ts';
import { TITLE } from '../../../shared/describe.ts';

export type Decision = { id: string; action: 'keep' | 'delete' };
/** One photo on the widget; `image` is a file URL in the widgets directory. */
export type QuickItem = { id: string; label: string; date: string; image: string };
export type QuickProps = { items: QuickItem[]; index: number; decisions: Decision[] };

/** Single photos only: bursts and duplicates need choosing shots, and a video is too blind to judge from a still. */
export const pickBatch = (cards: Card[], max = 10): Card[] =>
  cards.filter((c) => c.type === 'IMAGE' && !isPick(c)).slice(0, max);

/** A decide-batch body: the last tap per photo wins, each photo sent once. */
export function batchBody(decisions: Decision[]): { deleteIds: string[]; keepIds: string[] } {
  const last = new Map<string, Decision['action']>();
  for (const d of decisions) last.set(d.id, d.action); // a Map keeps first-insertion order
  const ids = [...last.keys()];
  return { deleteIds: ids.filter((id) => last.get(id) === 'delete'), keepIds: ids.filter((id) => last.get(id) === 'keep') };
}

export const itemFor = (card: Card, image: string): QuickItem => ({
  id: card.assetId,
  label: TITLE[card.reason] ?? card.detail,
  date: card.date ? new Date(card.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '',
  image,
});
