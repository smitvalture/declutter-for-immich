import { Host, Switch } from '@expo/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Application from 'expo-application';
import { useFocusEffect } from 'expo-router';
import * as Updates from 'expo-updates';
import { useCallback, useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';

import type { Person } from '../../../../../server/auth.ts';
import type { ScanLog } from '../../../../../server/db.ts';
import type { Settings as ServerSettings, Times } from '../../../../../server/schedule.ts';
import { DEMO_SERVER } from '@/lib/demo-core';
import { TITLE } from '../../../../../shared/describe.ts';
import { fmtBytes } from '../../../../../shared/queue.ts';
import { fmtTime } from '../../../../../shared/reminder.ts';
import { scanRow } from '../../../../../shared/scan.ts';
import { ScanNow, ScanProgressView } from '@/components/scan-now';
import { BackupCard } from '@/components/settings/backup-card';
import { TimeRow } from '@/components/settings/time-row';
import { aboutLines, buildExpiry } from '@/lib/build-core';
import { prefs } from '@/lib/prefs';
import { checkReminders, reminderOn, sendTestReminder, turnRemindersOff, turnRemindersOn } from '@/lib/reminders';
import { useSession } from '@/lib/session';
import { saveTime, setEnabled } from '@/lib/settings-core';
import { useScan } from '@/lib/use-scan';

const title = (r: string) => TITLE[r] ?? r;
const dim = 'rgba(235,235,245,0.6)';
const sep = { height: 1, backgroundColor: 'rgba(255,255,255,0.08)', marginLeft: 16 } as const;

function Section({ title: heading, children, footer }: { title: string; children: ReactNode; footer?: string }) {
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: dim, fontSize: 13, marginLeft: 16 }}>{heading}</Text>
      <View style={{ backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 18, overflow: 'hidden' }}>{children}</View>
      {footer ? <Text style={{ color: dim, fontSize: 13, marginHorizontal: 16 }}>{footer}</Text> : null}
    </View>
  );
}
function Row({ label, detail, right, onPress }: { label: string; detail?: string; right?: ReactNode; onPress?: () => void }) {
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 48 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: onPress ? '#8fd6a8' : '#f5f5f7', fontSize: 16 }}>{label}</Text>
        {detail ? <Text style={{ color: dim, fontSize: 13 }}>{detail}</Text> : null}
      </View>
      {right}
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button">{body}</Pressable> : body;
}
const Toggle = ({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) => (
  <Host matchContents><Switch value={value} onValueChange={onChange} testID={label} /></Host>
);

/** Everything that isn't a result: your account, reminders, videos, scanning, and (admin) people and the backup. */
export default function SettingsScreen() {
  const { me, server, api, signOut } = useSession();
  const demo = server === DEMO_SERVER;
  const qc = useQueryClient();
  const admin = !!me?.isAdmin;
  const times = useQuery({ queryKey: ['settings'], enabled: !!api, queryFn: () => api!.get<ServerSettings>('/api/settings') });
  const scans = useQuery({ queryKey: ['scans'], enabled: !!api, queryFn: () => api!.get<{ items: ScanLog[] }>('/api/scans').then((r) => r.items) });
  const people = useQuery({ queryKey: ['people'], enabled: !!api && admin, queryFn: () => api!.get<{ items: Person[] }>('/api/admin/people').then((r) => r.items) });
  useFocusEffect(useCallback(() => { times.refetch(); scans.refetch(); if (admin) people.refetch(); }, [admin])); // eslint-disable-line react-hooks/exhaustive-deps
  const scan = useScan(() => { scans.refetch(); qc.invalidateQueries({ queryKey: ['stats'] }); qc.invalidateQueries({ queryKey: ['categories'] }); });
  const t: ServerSettings = times.data ?? { scanAt: '04:00', remindAt: '09:00' };

  const [error, setError] = useState('');
  const [reminder, setReminder] = useState(reminderOn);
  const [reminderNote, setReminderNote] = useState('');
  const [quality, setQuality] = useState(() => prefs.getQuality() ?? 'light');
  const [sound, setSound] = useState(prefs.getSound);
  const [working, setWorking] = useState(false);

  const toggleReminder = async (on: boolean) => {
    if (!api) return;
    try {
      if (!on) { await turnRemindersOff(); setReminder(false); setReminderNote(''); return; }
      const r = await turnRemindersOn(api);
      setReminder(r === 'on');
      setReminderNote(r === 'on' ? 'Turn off reminders in the web app, or you’ll get two.' : 'Notifications are off for Declutter. Allow them in the phone’s Settings, then try again.');
    } catch (e) { setReminderNote(e instanceof Error ? e.message : 'That didn’t work. Try again.'); }
  };
  const changeTime = async (key: keyof Times, value: string) => {
    try {
      const next = await saveTime(api!, key, value, t[key]);
      if (!next) return;
      qc.setQueryData(['settings'], next);
      if (key === 'remindAt') checkReminders(api!).catch(() => {});
    } catch { setError('Couldn’t save that time.'); }
  };
  const turn = async (p: Person, enabled: boolean) => {
    setWorking(true);
    try {
      const r = await setEnabled(api!, p.id, enabled);
      if ('error' in r) { setError(r.error); people.refetch(); } else { qc.setQueryData(['people'], r.items); setError(''); }
    } catch { setError('Couldn’t change that.'); people.refetch(); } finally { setWorking(false); }
  };

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: '#000' }} contentContainerStyle={{ padding: 16, gap: 26, paddingBottom: 48 }}>
      {error ? <Text accessibilityRole="alert" onPress={() => setError('')} style={{ color: '#ffb4a8', fontSize: 15 }}>{error}</Text> : null}

      <Section title="Account">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 }}>
          <View accessibilityElementsHidden style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: '#2a4535', alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: '#d6f5e1', fontSize: 20, fontWeight: '600' }}>{(me?.name ?? '?').trim().charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: '#f5f5f7', fontSize: 17, fontWeight: '600' }}>{me?.name}</Text>
            <Text style={{ color: dim, fontSize: 14 }}>{demo ? 'Demo with sample photos' : admin ? 'Admin' : 'Signed in with Immich'}</Text>
          </View>
        </View>
        <View style={sep} />
        <Row label="Server" detail={demo ? 'None (sample photos)' : server ?? ''} />
        <View style={sep} />
        <Pressable onPress={() => { signOut(); }} accessibilityRole="button" style={{ paddingHorizontal: 16, paddingVertical: 14 }}>
          <Text style={{ color: '#ff8a7a', fontSize: 16 }}>{demo ? 'Leave the demo' : 'Sign out'}</Text>
        </Pressable>
      </Section>

      <Section title="Reminders" footer={reminderNote || undefined}>
        <Row label="Daily reminder" detail={`${fmtTime(t.remindAt)}, when there’s something new`}
          right={<Toggle label="Daily reminder" value={reminder} onChange={toggleReminder} />} />
        {admin && <><View style={sep} /><TimeRow label="Reminder time (everyone)" value={t.remindAt} onChange={(v) => changeTime('remindAt', v)} /></>}
        {reminder && <><View style={sep} /><Row label="Send a test reminder" onPress={async () => { if (api) setReminderNote(await sendTestReminder(api).catch(() => 'Couldn’t send it. Try again.')); }} /></>}
      </Section>

      <Section title="Videos">
        {t.features?.lightVideo && <><Row label="Start heavy videos in" right={
          <View style={{ flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: 10, padding: 2 }}>
            {(['light', 'original'] as const).map((q) => (
              <Pressable key={q} onPress={() => { prefs.setQuality(q); setQuality(q); }} accessibilityRole="button" accessibilityState={{ selected: quality === q }}
                style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: quality === q ? 'rgba(255,255,255,0.22)' : 'transparent' }}>
                <Text style={{ color: '#f5f5f7', fontSize: 14, fontWeight: quality === q ? '600' : '400' }}>{q === 'light' ? 'Light' : 'Original'}</Text>
              </Pressable>
            ))}
          </View>} />
        <View style={sep} /></>}
        <Row label="Play sound" right={<Toggle label="Play sound" value={sound} onChange={(v) => { prefs.setSound(v); setSound(v); }} />} />
      </Section>

      <Section title="Scanning">
        <Text style={{ color: '#f5f5f7', fontSize: 15, lineHeight: 21, padding: 16 }}>
          Declutter looks for new suggestions by itself every day at {fmtTime(t.scanAt)}. Just added photos? Look now instead.
        </Text>
        {admin && <><View style={sep} /><TimeRow label="Daily scan at (everyone)" value={t.scanAt} onChange={(v) => changeTime('scanAt', v)} /></>}
        <View style={{ padding: 16, alignItems: 'flex-start', gap: 4 }}><ScanNow scan={scan} /><ScanProgressView scan={scan} /></View>
        {(scans.data?.length ?? 0) > 0 && (
          <>
            <View style={sep} />
            <Text style={{ color: dim, fontSize: 13, paddingHorizontal: 16, paddingTop: 12 }}>Recent scans</Text>
            {scans.data!.map((e) => {
              const r = scanRow(e, title);
              return (
                <View key={e.startedAt} style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 2 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={{ color: '#f5f5f7', fontSize: 15, fontWeight: '600' }}>{r.when}</Text>
                    <Text style={{ color: e.error ? '#ffb4a8' : dim, fontSize: 14 }}>{r.outcome}</Text>
                  </View>
                  <Text style={{ color: 'rgba(235,235,245,0.75)', fontSize: 14 }}>{r.what}</Text>
                  <Text style={{ color: 'rgba(235,235,245,0.5)', fontSize: 13 }}>{r.detail}</Text>
                </View>
              );
            })}
          </>
        )}
      </Section>

      {admin && (people.data?.length ?? 0) > 1 && (
        <Section title="People">
          {people.data!.map((p, i) => (
            <View key={p.id}>
              {i > 0 && <View style={sep} />}
              <Row label={`${p.name}${p.isAdmin ? ' (admin)' : ''}`} detail={`${fmtBytes(p.freedBytes)} freed · ${p.deleted} deleted · ${p.cards} waiting`}
                right={p.isAdmin ? undefined : <Toggle label={`${p.name} can use Declutter`} value={p.enabled} onChange={(v) => { if (!working) turn(p, v); }} />} />
            </View>
          ))}
        </Section>
      )}

      {admin && t.features?.backup && <Section title="Backup"><BackupCard /></Section>}

      <About />
    </ScrollView>
  );
}

/** Which build and which update this is; on iPhone, when this (free-provisioned) build stops opening. */
function About() {
  const build = Application.nativeBuildVersion;
  const lines = aboutLines({ version: Application.nativeApplicationVersion, build, updateId: Updates.updateId, channel: Updates.channel,
    isEmbedded: Updates.isEmbeddedLaunch, expiry: buildExpiry(build, Platform.OS === 'ios' ? 'ios' : 'android') });
  const [note, setNote] = useState('');
  const check = async () => {
    setNote('Checking…');
    try {
      const r = await Updates.checkForUpdateAsync();
      if (!r.isAvailable) { setNote('You’re up to date.'); return; }
      await Updates.fetchUpdateAsync();
      setNote('The update will be used next time you open Declutter.');
    } catch { setNote('Couldn’t check for updates right now.'); }
  };
  return (
    <Section title="About" footer={note || undefined}>
      <View style={{ padding: 16, gap: 4 }}>
        {lines.map((l) => <Text key={l} style={{ color: l.startsWith('This build') ? '#ffd28a' : '#f5f5f7', fontSize: 15 }}>{l}</Text>)}
      </View>
      {Updates.isEnabled && !__DEV__ && <><View style={sep} /><Row label="Check for updates" onPress={check} /></>}
    </Section>
  );
}
