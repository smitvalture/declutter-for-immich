import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Pressable, Text } from 'react-native';

import type { Wrapped } from '../../../../server/wrapped.ts';
import { useSession } from '@/lib/session';

export type WrappedReply = { available: false } | ({ available: true } & Wrapped);
/** The first ask pages through a year of the library on the server: let it take its time. */
export const WRAPPED_WAIT = { timeoutMs: 60_000 };

/** "Your 2026 in photos", from 26 Dec to 31 Jan; nothing at all while loading, on error, or out of season. */
export function WrappedBanner() {
  const { api } = useSession();
  const q = useQuery({ queryKey: ['wrapped'], enabled: !!api, staleTime: 60 * 60_000, queryFn: () => api!.get<WrappedReply>('/api/wrapped', WRAPPED_WAIT) });
  if (!q.data?.available) return null;
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push('/wrapped')}
      style={{ backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 18, padding: 16, gap: 4 }}>
      <Text style={{ color: '#f5f5f7', fontSize: 20, fontWeight: '700' }}>Your {q.data.year} in photos</Text>
      <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 15 }}>Tap to look back</Text>
    </Pressable>
  );
}
