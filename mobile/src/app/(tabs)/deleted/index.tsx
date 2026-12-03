import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';

import { TITLE } from '../../../../../shared/describe.ts';
import { fmtBytes } from '../../../../../shared/queue.ts';
import { Icon } from '@/components/icon';
import { ApiError } from '@/lib/api-core';
import { mediaUri, restoreItem } from '@/lib/review-core';
import { markQueueChanged } from '@/lib/use-review';
import { useSession } from '@/lib/session';

type Item = { assetId: string; reason: string; at: string; sizeBytes: number; inTrash: boolean; inLibrary?: boolean };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The last 50 deletions, newest first, each restorable while Immich still has it in its trash, or emptied from it for good. */
export default function DeletedScreen() {
  const { api, server, token } = useSession();
  const headers = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['recent'], enabled: !!api, queryFn: () => api!.get<{ items: Item[] }>('/api/recent').then((r) => r.items) });
  useFocusEffect(useCallback(() => { q.refetch(); }, [])); // eslint-disable-line react-hooks/exhaustive-deps
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const restore = async (it: Item) => {
    setWorking(it.assetId);
    try {
      const r = await restoreItem(api!, it.assetId);
      if (r === 'restored') {
        qc.setQueryData<Item[]>(['recent'], (xs) => xs?.filter((x) => x.assetId !== it.assetId));
        markQueueChanged();
        qc.invalidateQueries({ queryKey: ['stats'] }); qc.invalidateQueries({ queryKey: ['categories'] });
        setNote({ text: 'Restored', error: false });
      } else if (r === 'gone') {
        qc.setQueryData<Item[]>(['recent'], (xs) => xs?.map((x) => (x.assetId === it.assetId ? { ...x, inTrash: false } : x)));
      } else setNote({ text: 'That one can’t be restored here.', error: true });
    } catch (e) {
      setNote({ text: e instanceof ApiError && e.status === 502 ? 'Can’t reach Immich right now.' : 'That one can’t be restored here.', error: true });
    } finally { setWorking(null); }
  };

  const items = q.data;
  // Empty bin: what this list shows as restorable, nothing the person trashed in Immich themselves.
  const binned = (items ?? []).filter((x) => x.inTrash);
  const binBytes = binned.reduce((n, x) => n + x.sizeBytes, 0);
  const emptyBin = async () => {
    setWorking('bin');
    try {
      const r = await api!.post<{ purged: string[] }>('/api/deleted/purge', { assetIds: binned.map((x) => x.assetId) }, { timeoutMs: 120_000 });
      setNote({ text: `${r.purged.length} deleted for good`, error: false });
    } catch (e) {
      setNote({ text: e instanceof ApiError && e.status === 502 ? 'Can’t reach Immich right now.' : 'Couldn’t empty the bin.', error: true });
    } finally { setWorking(null); q.refetch(); }
  };
  const confirmEmpty = () => Alert.alert(`Delete ${binned.length} item${binned.length === 1 ? '' : 's'} for good?`,
    `This frees ${fmtBytes(binBytes)} in Immich now instead of when its trash empties. They can’t be restored afterwards. It can’t be undone.`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Empty bin', style: 'destructive', onPress: () => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}); emptyBin(); } }]);
  return (
    <FlatList data={items ?? []} keyExtractor={(it) => it.assetId} contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: '#000' }}
      contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); }} tintColor="#f5f5f7" />}
      ListHeaderComponent={
        <View style={{ gap: 10, marginBottom: 12 }}>
          <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 15 }}>Restoring puts the item back in your library and back in the review queue.</Text>
          {binned.length ? (
            <Pressable onPress={confirmEmpty} disabled={working === 'bin'} accessibilityRole="button"
              accessibilityLabel={`Empty bin: delete ${binned.length} item${binned.length === 1 ? '' : 's'} for good, ${fmtBytes(binBytes)}`}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, alignSelf: 'flex-start',
                paddingHorizontal: 16, height: 44, borderRadius: 22, backgroundColor: '#5c1f1a', opacity: working === 'bin' ? 0.5 : pressed ? 0.7 : 1 })}>
              <Icon ios="trash" android="delete_forever" size={18} color="#ffb4a8" />
              <Text style={{ color: '#ffdad5', fontSize: 16, fontWeight: '600' }}>{working === 'bin' ? 'Emptying…' : `Empty bin · ${fmtBytes(binBytes)}`}</Text>
            </Pressable>
          ) : null}
          {note ? <Text accessibilityLiveRegion="polite" onPress={() => setNote(null)} style={{ color: note.error ? '#ffb4a8' : '#7fd39d', fontSize: 15 }}>{note.text}</Text> : null}
          {!items ? <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 16 }}>{q.isError ? 'Can’t load the list right now.' : 'Loading…'}</Text>
            : !items.length ? <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 16 }}>Nothing deleted yet.</Text> : null}
        </View>
      }
      ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: 'rgba(255,255,255,0.08)', marginLeft: 68 }} />}
      renderItem={({ item: it }) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 }}>
          <Image source={{ uri: mediaUri(server ?? '', it.assetId, 'thumb'), headers }} style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: '#1c1c1e' }} contentFit="cover" />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: '#f5f5f7', fontSize: 16, fontWeight: '600' }}>{TITLE[it.reason] ?? it.reason}</Text>
            <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 14 }}>{when(it.at)} · {fmtBytes(it.sizeBytes)}</Text>
          </View>
          {it.inTrash ? (
            <Pressable onPress={() => restore(it)} disabled={working === it.assetId} accessibilityRole="button" accessibilityLabel={`Restore ${TITLE[it.reason] ?? it.reason}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, opacity: working === it.assetId ? 0.5 : 1 }} hitSlop={8}>
              <Icon ios="arrow.uturn.backward" android="restore" size={16} color="#8fd6a8" />
              <Text style={{ color: '#8fd6a8', fontSize: 15, fontWeight: '600' }}>Restore</Text>
            </Pressable>
          ) : <Text style={{ color: 'rgba(235,235,245,0.5)', fontSize: 13, maxWidth: 110, textAlign: 'right' }}>{it.inLibrary ? 'Back in your library' : 'Gone from Immich’s trash'}</Text>}
        </View>
      )} />
  );
}
