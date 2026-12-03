import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Alert, AppState, Pressable, Text, View } from 'react-native';

import type { BackupStatus } from '../../../../server/backup.ts';
import { backupView } from '../../../../shared/backupView.ts';
import { useSession } from '../../lib/session';
import { Icon } from '../icon';

const CHIP: Record<BackupStatus['state'], string> = { idle: 'Ready', running: 'Running', stopped: 'Stopped', done: 'Up to date', failed: 'Failed' };

/** Backup to My Passport (admin): start, stop, delete, live progress — the web's Backup card. */
export function BackupCard() {
  const { api } = useSession();
  const [s, setS] = useState<BackupStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try { setS(await api!.get<BackupStatus>('/api/backup')); setOffline(false); } catch { setOffline(true); }
  };
  const send = async (action: 'start' | 'stop' | 'delete' | 'refresh') => {
    setBusy(true);
    try { setS(await api!.post<BackupStatus>('/api/backup', { action })); } catch { setOffline(true); } finally { setBusy(false); }
    setTimeout(load, 1200); // the Mac acts within a second or so
  };
  // eslint-disable-next-line react-hooks/set-state-in-effect -- send sets state only after its request answers
  useEffect(() => { send('refresh'); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once: ask the Mac for fresh drive details
  // Live while running (every 2 s), relaxed otherwise; nothing while the app is in the background.
  useEffect(() => {
    const every = s?.state === 'running' ? 2000 : 15000;
    const t = setInterval(() => { if (AppState.currentState === 'active') load(); }, every);
    return () => clearInterval(t);
  }, [s?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!s) return <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 15, padding: 16 }}>{offline ? 'Can’t reach Declutter right now.' : 'Checking the backup…'}</Text>;
  const v = backupView(s);
  const tone = s.state === 'failed' ? '#ffb4a8' : v.running ? '#8fd6a8' : s.state === 'done' ? '#7fd39d' : 'rgba(235,235,245,0.7)';
  const confirmDelete = () => Alert.alert('Delete the backup?',
    `This removes the backup from My Passport${s.backupBytes ? ` (${(s.backupBytes / 1e9).toFixed(0)} GB)` : ''}. Your photos in Immich on the SSD aren’t touched. It can’t be undone.`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete backup', style: 'destructive', onPress: () => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}); send('delete'); } }]);
  const button = (label: string, onPress: () => void, enabled: boolean, color: string) => (
    <Pressable onPress={onPress} disabled={!enabled} accessibilityRole="button" style={{ opacity: enabled ? 1 : 0.4 }} hitSlop={6}>
      <Text style={{ color, fontSize: 16, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ padding: 16, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Icon ios="externaldrive" android="backup" color="#f5f5f7" />
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#f5f5f7', fontSize: 16, fontWeight: '600' }}>{v.title}</Text>
          <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 13 }}>My Passport</Text>
        </View>
        <Text style={{ color: tone, fontSize: 13, fontWeight: '600' }}>{CHIP[s.state]}</Text>
      </View>
      {v.running && (
        <View accessibilityRole="progressbar" accessibilityValue={v.percent === null ? undefined : { min: 0, max: 100, now: v.percent }} style={{ gap: 6 }}>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
            <View style={{ height: 6, width: `${v.percent ?? 30}%`, backgroundColor: '#7fd39d' }} />
          </View>
          <Text style={{ color: 'rgba(235,235,245,0.7)', fontSize: 13 }}>{v.detail}</Text>
        </View>
      )}
      {(offline || v.hint) ? <Text style={{ color: s.state === 'failed' || (s.drive && !s.drive.writable) ? '#ffb4a8' : 'rgba(235,235,245,0.7)', fontSize: 14 }}>
        {offline ? 'Can’t reach Declutter right now.' : v.hint}</Text> : null}
      {v.storage ? <Text style={{ color: 'rgba(235,235,245,0.55)', fontSize: 13 }}>{v.storage}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 22, marginTop: 4 }}>
        {v.canStop
          ? button('Stop', () => { Haptics.selectionAsync().catch(() => {}); send('stop'); }, !busy, '#f5f5f7')
          : button(s.lastGood || (s.backupBytes ?? 0) > 0 ? 'Back up now' : 'Start backup', () => { Haptics.selectionAsync().catch(() => {}); send('start'); }, !busy && v.canStart, '#8fd6a8')}
        {v.canDelete && button('Delete backup…', confirmDelete, !busy, '#ff8a7a')}
      </View>
    </View>
  );
}
