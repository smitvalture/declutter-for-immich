import { Image } from 'expo-image';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { Card } from '../../../../server/routes.ts';
import { shotsOf } from '../../../../shared/burst.ts';
import { mediaUri } from '../../lib/review-core';
import { Icon } from '../icon';

/** A burst's or duplicate group's photos: tapping one shows it; its circle switches it between keep and delete. */
export function ShotStrip({ card, keep, shown, onShow, onToggle, server, headers }: {
  card: Card; keep: Set<string>; shown: string; onShow: (id: string) => void; onToggle: (id: string) => void; server: string; headers: Record<string, string>;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingTop: 6, paddingRight: 6 }}>
      {shotsOf(card).map((id) => {
        const k = keep.has(id), on = id === shown;
        const label = id === card.best ? 'Sharpest' : card.reason !== 'burst' && card.keep?.includes(id) ? 'Best' : '';
        return (
          <View key={id}>
            <Pressable onPress={() => onShow(id)} accessibilityRole="button" accessibilityState={{ selected: on }}
              accessibilityLabel={on ? 'On screen' : 'Show this photo'}>
              <Image source={{ uri: mediaUri(server, id, 'thumb'), headers }} contentFit="cover"
                style={{ width: 60, height: 60, borderRadius: 12, borderWidth: on ? 2 : 0, borderColor: '#f5f5f7', opacity: k ? 1 : 0.6 }} />
              {label ? (
                <Text style={{ position: 'absolute', bottom: 3, left: 3, right: 3, textAlign: 'center', fontSize: 10, fontWeight: '600', color: '#fff',
                  backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 6, overflow: 'hidden' }}>{label}</Text>
              ) : null}
            </Pressable>
            <Pressable onPress={() => onToggle(id)} hitSlop={8} accessibilityRole="checkbox" accessibilityState={{ checked: k }}
              accessibilityLabel={k ? 'Keeping. Switch to delete' : 'Deleting. Switch to keep'}
              style={{ position: 'absolute', top: -6, right: -6, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center',
                borderWidth: 2, borderColor: '#1c1c1e', backgroundColor: k ? '#6cc08b' : '#c4473a' }}>
              <Icon ios={k ? 'checkmark' : 'trash'} android={k ? 'check' : 'delete'} size={13} color={k ? '#06210f' : '#fff'} />
            </Pressable>
          </View>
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
