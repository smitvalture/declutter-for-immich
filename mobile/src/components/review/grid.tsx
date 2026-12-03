import { FlashList } from '@shopify/flash-list';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { Card } from '../../../../server/routes.ts';
import { GRID_MAX, gridLabel } from '../../../../shared/describe.ts';
import type { Api } from '../../lib/api-core';
import { mediaUri, queuePath } from '../../lib/review-core';
import { Glass } from '../glass';
import { Icon } from '../icon';

const GAP = 3;

/** Grid review: every tile starts marked for delete; tap marks it keep; hold for a closer look. Unmarked = kept forever. */
export function Grid({ api, category, server, headers, busy, top, bottom, onCommit }: {
  api: Api; category: string; server: string; headers: Record<string, string>; busy: boolean; top: number; bottom: number;
  onCommit: (del: Card[], keep: Card[]) => void;
}) {
  const { width } = useWindowDimensions();
  const [cards, setCards] = useState<Card[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [peek, setPeek] = useState<Card | null>(null);
  useEffect(() => {
    api.get<{ items: Card[] }>(queuePath(category, GRID_MAX))
      .then((b) => { setCards(b.items); setKeep(new Set()); setFailed(false); }).catch(() => setFailed(true));
  }, [api, category]);

  const say = (text: string) => (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
      <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 16, textAlign: 'center' }}>{text}</Text>
    </View>
  );
  if (failed) return say('Can’t load these right now. Check that Immich is running, then try again.');
  if (!cards) return say('Loading…');
  if (!cards.length) return say('Nothing to review here.');

  const toggle = (id: string) => {
    Haptics.selectionAsync().catch(() => {});
    setKeep((k) => { const n = new Set(k); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };
  const del = cards.filter((c) => !keep.has(c.assetId));
  const kept = cards.filter((c) => keep.has(c.assetId));
  const frees = del.reduce((n, c) => n + (c.freesBytes ?? c.sizeBytes ?? 0), 0);
  const tile = (width - GAP * 2) / 3;

  return (
    <View style={{ flex: 1 }}>
      <FlashList data={cards} numColumns={3} keyExtractor={(c) => c.assetId}
        contentContainerStyle={{ paddingTop: top, paddingBottom: bottom + 80 }}
        ListHeaderComponent={<Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 14, lineHeight: 19, paddingHorizontal: 16, paddingBottom: 12 }}>
          Everything is marked to delete. Tap the ones to keep; hold to look closer. The ones you keep won’t be suggested again.</Text>}
        renderItem={({ item: c }) => {
          const k = keep.has(c.assetId);
          return (
            <Pressable onPress={() => toggle(c.assetId)} onLongPress={() => setPeek(c)} delayLongPress={450}
              accessibilityRole="button" accessibilityState={{ selected: k }} accessibilityLabel={k ? 'Kept, tap to delete' : 'Marked to delete, tap to keep'}
              style={{ width: tile, height: tile, marginBottom: GAP, marginRight: GAP }}>
              <Image source={{ uri: mediaUri(server, c.assetId, 'thumb'), headers }} style={{ flex: 1, opacity: k ? 1 : 0.55 }} contentFit="cover" />
              <View style={{ position: 'absolute', top: 6, right: 6, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
                backgroundColor: k ? '#6cc08b' : '#c4473a' }}>
                <Icon ios={k ? 'checkmark' : 'xmark'} android={k ? 'check' : 'close'} size={14} color={k ? '#06210f' : '#fff'} />
              </View>
            </Pressable>
          );
        }} />
      <Pressable onPress={() => onCommit(del, kept)} disabled={busy} accessibilityRole="button"
        style={{ position: 'absolute', bottom: bottom + 12, alignSelf: 'center', opacity: busy ? 0.6 : 1 }}>
        <Glass style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 52, paddingHorizontal: 24, borderRadius: 26,
          backgroundColor: del.length ? 'rgba(92,31,26,0.85)' : 'rgba(31,58,42,0.85)' }}>
          <Icon ios={del.length ? 'trash' : 'checkmark'} android={del.length ? 'delete' : 'check'} color={del.length ? '#ffb4a8' : '#7fd39d'} />
          <Text style={{ color: del.length ? '#ffdad5' : '#d6f5e1', fontSize: 17, fontWeight: '600' }}>{gridLabel(del.length, frees)}</Text>
        </Glass>
      </Pressable>
      <Modal visible={!!peek} transparent animationType="fade" onRequestClose={() => setPeek(null)}>
        <Pressable onPress={() => setPeek(null)} accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.94)' }}>
          {peek && <Image source={{ uri: mediaUri(server, peek.assetId, 'preview'), headers }} style={StyleSheet.absoluteFill} contentFit="contain" />}
        </Pressable>
        <Pressable onPress={() => setPeek(null)} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}
          style={{ position: 'absolute', top: top - 8, right: 16 }}>
          <Glass style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}>
            <Icon ios="xmark" android="close" size={18} />
          </Glass>
        </Pressable>
      </Modal>
    </View>
  );
}
