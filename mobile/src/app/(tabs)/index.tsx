import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { shotsOf } from '../../../../shared/burst.ts';
import { GRID_REASONS, summary } from '../../../../shared/describe.ts';
import { fmtBytes } from '../../../../shared/queue.ts';
import { Glass } from '@/components/glass';
import { Icon } from '@/components/icon';
import { ScanNow, ScanProgressView } from '@/components/scan-now';
import { Grid } from '@/components/review/grid';
import { CaughtUp } from '@/components/review/caught-up';
import { Controls } from '@/components/review/controls';
import { DetailsSheet } from '@/components/review/details-sheet';
import { PhotoCard } from '@/components/review/photo-card';
import { ReviewHeader } from '@/components/review/review-header';
import { PickPill, ShotStrip } from '@/components/review/shot-strip';
import { SwipeCard } from '@/components/review/swipe-card';
import { Toast } from '@/components/review/toast';
import { VideoSwipeCard } from '@/components/review/video-card';
import { mediaUri, pickLine } from '@/lib/review-core';
import { useReview } from '@/lib/use-review';
import { useScan } from '@/lib/use-scan';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Review: one suggestion at a time, edge to edge, with the header and the decision buttons floating in glass. */
export default function ReviewScreen() {
  const r = useReview();
  const insets = useSafeAreaInsets();
  const [info, setInfo] = useState(false);
  const [panel, setPanel] = useState(0); // the bottom panel's height, measured
  const [gridOn, setGridOn] = useState(false);
  const scan = useScan((ok) => { if (ok) r.reload(); });
  // An app-icon shortcut asks for a category (?category=burst): switch to it once, then drop the ask, so choosing another
  // category later isn't undone and the same shortcut works again.
  const { category: asked } = useLocalSearchParams<{ category?: string }>();
  const router = useRouter();
  const { choose } = r;
  useEffect(() => {
    if (!asked) return;
    setGridOn(false); // eslint-disable-line react-hooks/set-state-in-effect -- once per shortcut, then the ask is cleared
    choose(asked);
    router.setParams({ category: undefined });
  }, [asked, choose, router]);
  const grid = gridOn && GRID_REASONS.has(r.category) && !!r.api; // a category without a grid shows one at a time
  const card = r.card;
  // The header, a message while one shows (tapping it dismisses it), and the bottom panel: not the card's touches.
  const covered = { top: insets.top + 56 + (r.error || r.toast ? 56 : 0), bottom: insets.bottom + 12 + panel };
  // Space freed by Delete: for pick cards only the shots marked to delete go.
  const frees = !card?.freesBytes ? '' : r.pick
    ? `about ${fmtBytes(card.freesBytes * r.pick.plan.deleteIds.length / shotsOf(card).length)}` : fmtBytes(card.freesBytes);

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      {grid ? (
        <Grid api={r.api!} category={r.category} server={r.server} headers={r.headers} busy={r.busy} top={insets.top + 64} bottom={insets.bottom}
          onCommit={(del, kept) => { r.commit(del, kept).then((ok) => { if (ok) setGridOn(false); }); }} />
      ) : card ? (
        card.type === 'VIDEO' ? (
          <VideoSwipeCard key={card.assetId} card={card} server={r.server} headers={r.headers} onMissing={() => r.dropMissing(card.assetId)}
            leaving={r.leaving} onDecide={r.decide} covered={covered} />
        ) : (
          <SwipeCard key={card.assetId} leaving={r.leaving} onDecide={r.decide} zoomable covered={covered}>
            <PhotoCard key={r.shown} uri={mediaUri(r.server, r.shown, 'preview')} headers={r.headers} onMissing={() => r.dropMissing(r.shown)} />
          </SwipeCard>
        )
      ) : r.caughtUp ? <CaughtUp><ScanNow scan={scan} /><ScanProgressView scan={scan} /></CaughtUp> : r.error ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 }}>
          <Text style={{ color: 'rgba(235,235,245,0.75)', fontSize: 16, textAlign: 'center' }}>{r.error}</Text>
          <Pressable onPress={r.reload} accessibilityRole="button">
            <Glass style={{ height: 46, paddingHorizontal: 22, borderRadius: 23, justifyContent: 'center' }}>
              <Text style={{ color: '#f5f5f7', fontSize: 16, fontWeight: '600' }}>Try again</Text>
            </Glass>
          </Pressable>
        </View>
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color="#f5f5f7" /></View>
      )}

      {r.categories.length > 0 && (
        <ReviewHeader top={insets.top + 8} categories={r.categories} category={r.category} onChoose={(c) => { setGridOn(false); r.choose(c); }} left={r.stats?.cards}
          grid={GRID_REASONS.has(r.category) ? { on: gridOn, toggle: () => setGridOn((g) => !g) } : undefined} />
      )}
      <Toast message={r.error || r.toast} error={!!r.error} top={insets.top + 60} onDismiss={r.dismiss} />

      {card && !grid && (
        <Glass onLayout={(e) => setPanel(e.nativeEvent.layout.height)}
          style={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 12, borderRadius: 28, padding: 14, gap: 12 }}>
          {r.pick && (
            <View style={{ gap: 8 }}>
              <ShotStrip card={card} keep={r.pick.keep} shown={r.pick.shown} onShow={r.pick.show} onToggle={r.pick.toggle} server={r.server} headers={r.headers} />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, color: 'rgba(235,235,245,0.7)', fontSize: 13 }}>{pickLine(card, r.pick.plan)}</Text>
                {r.pick.plan.keepIds.length > 0 && (
                  <Pressable onPress={() => r.decide('delete', true)} disabled={r.busy} accessibilityRole="button" hitSlop={6}
                    accessibilityLabel={`Delete all ${r.pick.plan.keepIds.length + r.pick.plan.deleteIds.length}`}
                    style={{ paddingHorizontal: 12, height: 30, borderRadius: 15, justifyContent: 'center', backgroundColor: '#4a1d18', opacity: r.busy ? 0.5 : 1 }}>
                    <Text style={{ color: '#ffb4a8', fontSize: 13, fontWeight: '600' }}>Delete all</Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: '#f5f5f7', fontSize: 17, fontWeight: '600' }} numberOfLines={1}>{summary(card)}</Text>
              {card.date ? <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 14 }}>{shortDate(card.date)}</Text> : null}
            </View>
            {r.pick && <PickPill keep={r.pick.keep.has(r.pick.shown)} onToggle={() => r.pick!.toggle(r.pick!.shown)} />}
            <Pressable onPress={() => setInfo(true)} accessibilityRole="button" accessibilityLabel="Details" hitSlop={8}>
              <Icon ios="info.circle" android="info" />
            </Pressable>
          </View>
          <Controls onDelete={() => r.decide('delete')} onUndo={() => r.undo()} onKeep={() => r.decide('keep')}
            canDelete={!r.pick || r.pick.plan.canDelete} canUndo={r.canUndo} busy={r.busy} />
        </Glass>
      )}
      {!grid && !card && r.canUndo && (
        <View style={{ position: 'absolute', bottom: insets.bottom + 16, alignSelf: 'center' }}>
          <Controls onDelete={() => {}} onUndo={() => r.undo()} onKeep={() => {}} canDelete={false} canUndo busy={r.busy} />
        </View>
      )}
      {card && <DetailsSheet card={card} frees={frees} open={info} onClose={() => setInfo(false)} />}
    </View>
  );
}
