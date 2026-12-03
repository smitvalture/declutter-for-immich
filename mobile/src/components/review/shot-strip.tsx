import { Image } from 'expo-image';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { Card } from '../../../../server/routes.ts';
import { shotsOf } from '../../../../shared/burst.ts';
import { mediaUri } from '../../lib/review-core';
import { Icon } from '../icon';

/** A burst's or duplicate group's photos: each marked keep or delete; one tap switches it and shows it. */
export function ShotStrip({ card, keep, shown, onTap, server, headers }: {
  card: Card; keep: Set<string>; shown: string; onTap: (id: string) => void; server: string; headers: Record<string, string>;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
      {shotsOf(card).map((id) => {
        const k = keep.has(id), on = id === shown;
        const label = id === card.best ? 'Sharpest' : card.reason !== 'burst' && card.keep?.includes(id) ? 'Best' : '';
        return (
          <Pressable key={id} onPress={() => onTap(id)} accessibilityRole="button" accessibilityState={{ selected: on }}
            accessibilityLabel={`${on ? 'On screen. ' : ''}${k ? 'Keeping, tap to delete' : 'Deleting, tap to keep'}`}>
            <Image source={{ uri: mediaUri(server, id, 'thumb'), headers }} contentFit="cover"
              style={{ width: 60, height: 60, borderRadius: 12, borderWidth: on ? 2 : 0, borderColor: '#f5f5f7', opacity: k ? 1 : 0.6 }} />
            <View style={{ position: 'absolute', top: 4, right: 4, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
              backgroundColor: k ? '#6cc08b' : '#c4473a' }}>
              <Icon ios={k ? 'checkmark' : 'trash'} android={k ? 'check' : 'delete'} size={12} color={k ? '#06210f' : '#fff'} />
            </View>
            {label ? (
              <Text style={{ position: 'absolute', bottom: 3, left: 3, right: 3, textAlign: 'center', fontSize: 10, fontWeight: '600', color: '#fff',
                backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 6, overflow: 'hidden' }}>{label}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** What happens to the photo on screen; tap to switch it. */
export function PickPill({ keep, onToggle }: { keep: boolean; onToggle: () => void }) {
  return (
    <Pressable onPress={onToggle} accessibilityRole="button" hitSlop={6}
      accessibilityLabel={keep ? 'Keeping this photo. Switch to delete' : 'Deleting this photo. Switch to keep'}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 30, borderRadius: 15,
        backgroundColor: keep ? '#1f3a2a' : '#4a1d18' }}>
      <Icon ios={keep ? 'checkmark' : 'trash'} android={keep ? 'check' : 'delete'} size={14} color={keep ? '#7fd39d' : '#ffb4a8'} />
      <Text style={{ color: keep ? '#7fd39d' : '#ffb4a8', fontSize: 13, fontWeight: '600' }}>{keep ? 'Keeping' : 'Deleting'}</Text>
    </Pressable>
  );
}
