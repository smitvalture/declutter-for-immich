import { BottomSheet, Button, Checkbox, Column, ScrollView as UIScrollView, Text as UIText } from '@expo/ui';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { checklist, onlyFor, scanShare, SCAN_GROUPS } from '../../../shared/scan.ts';
import { prefs } from '../lib/prefs';
import type { Scan } from '../lib/use-scan';
import { Glass } from './glass';
import { Icon } from './icon';

/** Scan now: pick what to look for (remembered), then watch it run. */
export function ScanNow({ scan }: { scan: Scan }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(prefs.getScanChoice);
  const [rescore, setRescore] = useState(false); // one-off: off again next time
  const all = picked.length === SCAN_GROUPS.length;
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const go = () => {
    prefs.setScanChoice(picked);
    setOpen(false); scan.start(onlyFor(picked), rescore && picked.includes('bursts')); setRescore(false);
  };
  return (
    <>
      <Pressable onPress={() => setOpen(true)} disabled={scan.scanning} accessibilityRole="button">
        <Glass style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, paddingHorizontal: 20, borderRadius: 23, opacity: scan.scanning ? 0.6 : 1 }}>
          <Icon ios="sparkle.magnifyingglass" android="search" size={18} />
          <Text style={{ color: '#f5f5f7', fontSize: 16, fontWeight: '600' }}>{scan.scanning ? 'Scanning…' : 'Scan now'}</Text>
        </Glass>
      </Pressable>
      {/* Taller than a phone screen: the list scrolls, and the scan button sits up top so it's always reachable. */}
      <BottomSheet isPresented={open} onDismiss={() => setOpen(false)} snapPoints={['full']} contentPadding={{ top: 24, bottom: 32, left: 20, right: 20 }}>
        <UIScrollView>
        <Column spacing={12} alignment="start">
          <UIText textStyle={{ fontSize: 22, fontWeight: '700' }}>What to look for</UIText>
          <Button label={all ? 'Scan everything' : `Scan ${picked.length} ${picked.length === 1 ? 'category' : 'categories'}`}
            variant="filled" disabled={!picked.length} onPress={go} />
          <Button label={all ? 'Clear all' : 'Select all'} variant="text" onPress={() => setPicked(all ? [] : SCAN_GROUPS.map((g) => g.key))} />
          {SCAN_GROUPS.map((g) => <Checkbox key={g.key} label={g.label} value={picked.includes(g.key)} onValueChange={() => toggle(g.key)} />)}
          {picked.includes('bursts') && (
            <Column spacing={2} alignment="start">
              <Checkbox label="Score bursts again" value={rescore} onValueChange={setRescore} />
              <UIText textStyle={{ fontSize: 13, color: '#8e8e93' }}>Slower. Only needed if you edited photos in Immich.</UIText>
            </Column>
          )}
        </Column>
        </UIScrollView>
      </BottomSheet>
    </>
  );
}

/** The running scan: a bar, and every step ticked off as it goes (the current one with its count). */
export function ScanProgressView({ scan }: { scan: Scan }) {
  const p = scan.progress;
  return (
    <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 8 }}>
      {p && (
        <View accessibilityRole="progressbar" accessibilityLabel={`Scanning, step ${p.step} of ${p.steps}: ${p.label}`} style={{ gap: 8 }}>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
            <View style={{ height: 6, width: `${Math.round(scanShare(p) * 100)}%`, backgroundColor: '#7fd39d' }} />
          </View>
          {checklist(p).map((s) => (
            <View key={s.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 18 }}>{s.state === 'done' ? <Icon ios="checkmark" android="check" size={14} color="#7fd39d" /> : null}</View>
              <Text style={{ flex: 1, color: s.state === 'todo' ? 'rgba(235,235,245,0.45)' : '#f5f5f7', fontSize: 15, fontWeight: s.state === 'now' ? '600' : '400' }}>{s.label}</Text>
              {s.state === 'now' && p.total > 0 && (
                <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 13 }}>{p.done.toLocaleString('en-IN')} of {p.total.toLocaleString('en-IN')}</Text>
              )}
            </View>
          ))}
        </View>
      )}
      {scan.note ? <Text accessibilityLiveRegion="polite" style={{ color: 'rgba(235,235,245,0.75)', fontSize: 15, textAlign: 'center' }}>{scan.note}</Text> : null}
    </View>
  );
}
