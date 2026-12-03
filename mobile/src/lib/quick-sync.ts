// The Quick review widget's other half: send the taps it recorded to the server, then refill it with fresh photos.
// The widget can't do either itself (no network in its runtime), so the app does this when it comes to the front and
// in the background task.
import { Directory, File } from 'expo-file-system';
import { widgetsDirectory } from 'expo-widgets';
import { Platform } from 'react-native';
import { readWidgetProps } from '../../modules/widget-props';
import type { Card } from '../../../server/routes.ts';
import QuickReview from '../widgets/quick-review';
import type { Api } from './api-core';
import { batchBody, itemFor, pickBatch, type Decision, type QuickItem, type QuickProps } from './quick-core';
import { mediaUri, oneAtATime, queuePath } from './review-core';

const once = oneAtATime();
const fileName = (id: string) => `quick-${id}.jpg`;

/** The taps waiting on the widget: iPhone keeps them in the shared timeline, Android in the widget's saved props. */
async function readDecisions(): Promise<Decision[]> {
  if (Platform.OS === 'ios') return (await QuickReview.getTimeline())[0]?.props.decisions ?? [];
  return (JSON.parse(readWidgetProps('QuickReview') ?? '{}') as Partial<QuickProps>).decisions ?? [];
}

/** Thumbnail files from earlier batches that aren't in `keep`. */
function removeFiles(keep: Set<string>): void {
  for (const f of new Directory(widgetsDirectory).list()) {
    if (f instanceof File && f.name.startsWith('quick-') && !keep.has(f.name)) f.delete();
  }
}

/**
 * Send the widget's taps, then refill it. If sending fails the widget stays as it is, so no tap is lost.
 * Resolves true when taps were sent (the queue and counts changed), undefined when a sync was already running.
 */
export const syncQuickReview = (api: Api, server: string, token: string) => once(async () => {
  const decisions = await readDecisions();
  if (decisions.length) await api.post('/api/decide-batch', batchBody(decisions));
  // ponytail: the first 100 cards (the server's most); a queue led by 100 duplicate groups or bursts shows "Nothing to review"
  const cards = pickBatch((await api.get<{ items: Card[] }>(queuePath('', 100))).items);
  const dir = new Directory(widgetsDirectory);
  const items: QuickItem[] = [];
  for (const card of cards) {
    const file = new File(dir, fileName(card.assetId));
    try {
      // ponytail: a photo still waiting keeps its thumbnail from the last batch instead of downloading it again
      if (!file.exists) await File.downloadFileAsync(mediaUri(server, card.assetId, 'thumb'), file, { headers: { authorization: `Bearer ${token}` } });
      items.push(itemFor(card, file.uri));
    } catch { if (file.exists) file.delete(); } // this thumbnail failed (a half-written file would never be fetched again): show the rest
  }
  QuickReview.updateSnapshot({ items, index: 0, decisions: [] });
  removeFiles(new Set(items.map((i) => fileName(i.id))));
  return decisions.length > 0;
});

/** Signed out: empty the widget and delete its thumbnails. */
export function clearQuickReview(): void {
  try {
    QuickReview.updateSnapshot({ items: [], index: 0, decisions: [] });
    removeFiles(new Set());
  } catch {} // no widget support on this build: nothing to clear
}
