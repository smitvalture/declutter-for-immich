import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pageText } from '../../../shared/wrappedView.ts';
import { WRAPPED_WAIT, type WrappedReply } from '@/components/progress/wrapped-banner';
import { mediaUri } from '@/lib/review-core';
import { useSession } from '@/lib/session';

const dim = 'rgba(235,235,245,0.8)';

/** Your year in photos: one page per number, swiped sideways. `?preview=1` (admin, Settings) ignores the dates. */
export default function WrappedScreen() {
  const { preview } = useLocalSearchParams<{ preview?: string }>();
  const { api, server, token } = useSession();
  const q = useQuery({ queryKey: ['wrapped', preview === '1'], enabled: !!api,
    queryFn: () => api!.get<WrappedReply>(`/api/wrapped${preview === '1' ? '?preview=1' : ''}`, WRAPPED_WAIT) });
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const headers = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const [at, setAt] = useState(0);
  const w = q.data?.available ? q.data : null;

  const close = (
    <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} hitSlop={12}
      style={{ position: 'absolute', top: insets.top + 8, right: 16, width: 36, height: 36, borderRadius: 18,
        backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#f5f5f7', fontSize: 20 }}>✕</Text>
    </Pressable>
  );
  if (!w) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <Text style={{ color: dim, fontSize: 17, textAlign: 'center' }}>
          {q.isPending ? 'Putting your year together…' : 'Not enough photos this year yet.'}
        </Text>
        {close}
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <FlatList data={w.pages} horizontal pagingEnabled showsHorizontalScrollIndicator={false} keyExtractor={(p) => p.kind}
        onMomentumScrollEnd={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item }) => {
          const t = pageText(item, w.year);
          return (
            <View style={{ width, height }}>
              {item.assetId && server ? <Image source={{ uri: mediaUri(server, item.assetId, 'preview'), headers }}
                style={{ position: 'absolute', inset: 0 }} contentFit="cover" transition={200} accessibilityIgnoresInvertColors /> : null}
              <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: height / 2, backgroundColor: item.assetId ? 'rgba(0,0,0,0.55)' : 'transparent' }} />
              <View style={{ position: 'absolute', left: 24, right: 24, bottom: insets.bottom + 48, gap: 6 }}>
                <Text style={{ color: '#f5f5f7', fontSize: 44, fontWeight: '700' }}>{t.big}</Text>
                <Text style={{ color: '#f5f5f7', fontSize: 17 }}>{t.label}</Text>
                {t.lines.map((l) => <Text key={l} style={{ color: dim, fontSize: 15 }}>{l}</Text>)}
              </View>
            </View>
          );
        }} />
      <View accessibilityElementsHidden style={{ position: 'absolute', top: insets.top + 22, left: 16, right: 64, flexDirection: 'row', gap: 4 }}>
        {w.pages.map((p, i) => <View key={p.kind} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: i <= at ? '#f5f5f7' : 'rgba(255,255,255,0.3)' }} />)}
      </View>
      {close}
    </View>
  );
}
