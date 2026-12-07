import { useQuery } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

import { TITLE } from '../../../../../shared/describe.ts';
import { cutText } from '../../../../../shared/progressView.ts';
import { fmtBytes } from '../../../../../shared/queue.ts';
import { WeekChart } from '@/components/progress/week-chart';
import { WrappedBanner } from '@/components/progress/wrapped-banner';
import { useSession } from '@/lib/session';

type Reason = { reason: string; suggestions: number; decisions: number; keepRate: number | null; threshold?: number; defaultThreshold?: number; learned?: boolean };
type Data = { weeks: { week: string; bytes: number }[]; totals: { deleted: number; kept: number; later: number; freedBytes: number }; reasons: Reason[] };

const group = { backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 18, overflow: 'hidden' } as const;

/** Your results: space freed, week by week, and how each category is doing (with what it has learned). */
export default function ProgressScreen() {
  const { api } = useSession();
  const q = useQuery({ queryKey: ['progress'], enabled: !!api, queryFn: () => api!.get<Data>('/api/progress') });
  useFocusEffect(useCallback(() => { q.refetch(); }, [])); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const reset = async (reason: string) => {
    setWorking(true);
    try { await api!.post('/api/thresholds/reset', { reason }); await q.refetch(); setError(''); }
    catch { setError('Couldn’t reset that one.'); } finally { setWorking(false); }
  };
  const d = q.data;
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: '#000' }}
      contentContainerStyle={{ padding: 16, gap: 22, paddingBottom: 40 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); }} tintColor="#f5f5f7" />}>
      <WrappedBanner />
      {error ? <Text accessibilityRole="alert" style={{ color: '#ffb4a8', fontSize: 15 }}>{error}</Text> : null}
      {!d ? (
        <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 16 }}>{q.isError ? 'Can’t load progress right now.' : 'Loading…'}</Text>
      ) : (
        <>
          <View style={{ gap: 4 }}>
            <Text style={{ color: '#f5f5f7', fontSize: 44, fontWeight: '700' }}>{fmtBytes(d.totals.freedBytes)}</Text>
            <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 15 }}>
              freed so far · {d.totals.deleted.toLocaleString('en-IN')} deleted, {d.totals.kept.toLocaleString('en-IN')} kept{d.totals.later ? `, ${d.totals.later} for later` : ''}
            </Text>
          </View>
          <View style={[group, { padding: 16 }]}><WeekChart weeks={d.weeks} /></View>
          <View style={{ gap: 8 }}>
            <Text accessibilityRole="header" style={{ color: 'rgba(235,235,245,0.6)', fontSize: 13, marginLeft: 4 }}>Categories</Text>
            <View style={group}>
              {d.reasons.map((r, i) => {
                const cut = r.threshold !== undefined ? cutText(r.reason, r.threshold) : null;
                return (
                  <View key={r.reason} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderTopWidth: i ? 1 : 0, borderTopColor: 'rgba(255,255,255,0.08)' }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ color: '#f5f5f7', fontSize: 16, fontWeight: '600' }}>{TITLE[r.reason] ?? r.reason}</Text>
                      <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 14 }}>
                        {r.suggestions.toLocaleString('en-IN')} suggested · {r.keepRate === null ? 'nothing decided yet' : `kept ${Math.round(r.keepRate * 100)}% of ${r.decisions.toLocaleString('en-IN')}`}
                      </Text>
                      {cut && (
                        <Text style={{ color: 'rgba(235,235,245,0.55)', fontSize: 13 }}>{r.learned
                          ? `Learned from your swipes: flags ${cut} (default ${cutText(r.reason, r.defaultThreshold!)}).`
                          : `Flags ${cut}. Gets stricter if you keep most of these.`}</Text>
                      )}
                    </View>
                    {r.learned && (
                      <Pressable onPress={() => reset(r.reason)} disabled={working} accessibilityRole="button" hitSlop={8}>
                        <Text style={{ color: '#8fd6a8', fontSize: 15, fontWeight: '600', opacity: working ? 0.5 : 1 }}>Reset</Text>
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        </>
      )}
    </ScrollView>
  );
}
