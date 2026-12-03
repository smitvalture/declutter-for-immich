import * as Haptics from 'expo-haptics';
import { useEffect, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { clampPan, clampScale, releaseVerdict, swipeVerdict } from '../../../../shared/zoomMath.ts';
import type { Verdict } from '../../lib/review-core';
import { Icon } from '../icon';

const LEAVE_MS = 220;
const BADGES: { v: Verdict; ios: 'xmark' | 'checkmark' | 'clock'; android: string; color: string }[] = [
  { v: 'delete', ios: 'xmark', android: 'close', color: '#ff8a7a' },
  { v: 'keep', ios: 'checkmark', android: 'check', color: '#7fd39d' },
  { v: 'later', ios: 'clock', android: 'schedule', color: '#f5f5f7' },
];
const tick = () => { Haptics.selectionAsync().catch(() => {}); };

/**
 * The card: follows the finger with a slight rotation; left = Delete, right = Keep, up = Later (thresholds in
 * shared/zoomMath); a tick when a drag crosses into or out of a decide zone. Photos zoom: pinch springs back,
 * double-tap holds 2× and pans; nothing is decided while zoomed or with two fingers down. `onTap` (videos) is a single tap.
 */
export function SwipeCard({ leaving, onDecide, zoomable, onTap, children, covered }: {
  leaving: Verdict | null; onDecide: (v: Verdict) => boolean; zoomable: boolean; onTap?: () => void; children: ReactNode;
  covered: { top: number; bottom: number }; // the header and the bottom panel float over the card: touches there aren't the card's
}) {
  // Android lets touches on an overlay reach the gesture under it; a negative hit slop keeps those areas out.
  const hitSlop = { top: -covered.top, bottom: -covered.bottom, left: 0, right: 0 };
  const { width: w, height: h } = useWindowDimensions();
  const reduced = useReducedMotion();
  const x = useSharedValue(0), y = useSharedValue(0);
  const s = useSharedValue(1), zx = useSharedValue(0), zy = useSharedValue(0);
  const start = useSharedValue({ s: 1, x: 0, y: 0, fx: 0, fy: 0 });
  const multi = useSharedValue(false); // two fingers were down during this drag: it must not decide
  const zone = useSharedValue<Verdict | null>(null);
  const shown = useSharedValue<Verdict | null>(null); // the decision being made (buttons too): its badge stays up

  const back = () => { 'worklet'; x.value = withSpring(0); y.value = withSpring(0); };
  const unzoom = () => { 'worklet'; s.value = withTiming(1); zx.value = withTiming(0); zy.value = withTiming(0); };
  const release = (v: Verdict) => { if (!onDecide(v)) { x.set(withSpring(0)); y.set(withSpring(0)); } }; // didn't start: come back

  // A decision running: fly off that way (no flight with reduced motion). Ended without a new card (it failed): come back.
  useEffect(() => {
    shown.value = leaving;
    if (!leaving) { x.value = withSpring(0); y.value = withSpring(0); return; }
    if (reduced) return;
    const to = { duration: LEAVE_MS };
    if (leaving === 'later') y.value = withTiming(-1.2 * h, to);
    else x.value = withTiming((leaving === 'delete' ? -1.2 : 1.2) * w, to);
  }, [leaving]); // eslint-disable-line react-hooks/exhaustive-deps

  const pan = usePanGesture({
    hitSlop, enabled: !leaving, // a card already leaving can't be dragged back
    onBegin: () => { 'worklet'; multi.value = false; },
    onUpdate: (e) => {
      'worklet';
      if (e.numberOfPointers > 1) multi.value = true;
      if (s.value > 1) { // zoomed: move the photo within its edges
        const p = clampPan(s.value, zx.value + e.changeX, zy.value + e.changeY, { w, h });
        zx.value = p.x; zy.value = p.y;
        return;
      }
      if (multi.value) { zone.value = null; back(); return; }
      x.set(e.translationX); y.set(Math.min(0, e.translationY));
      const z = swipeVerdict(e.translationX, e.translationY, { w, h });
      if (z !== zone.value) { zone.value = z; scheduleOnRN(tick); }
    },
    onDeactivate: (e) => {
      'worklet';
      zone.value = null;
      if (e.canceled) { if (s.value <= 1) back(); return; } // the system took the touch (shade, back gesture): decide nothing
      const v = releaseVerdict({ mx: e.translationX, my: e.translationY, card: { w, h }, sawMultiTouch: multi.value, zoomed: s.value > 1 });
      if (v) scheduleOnRN(release, v); else if (s.value <= 1) back();
    },
  });
  const pinch = usePinchGesture({
    enabled: zoomable, hitSlop,
    onActivate: (e) => { 'worklet'; multi.value = true; start.value = { s: s.value, x: zx.value, y: zy.value, fx: e.focalX, fy: e.focalY }; },
    onUpdate: (e) => {
      'worklet';
      const sc = clampScale(start.value.s * e.scale);
      const p = clampPan(sc, start.value.x + e.focalX - start.value.fx, start.value.y + e.focalY - start.value.fy, { w, h });
      s.value = sc; zx.value = p.x; zy.value = p.y;
    },
    onFinalize: () => { 'worklet'; unzoom(); }, // a pinch always springs back
  });
  const doubleTap = useTapGesture({
    numberOfTaps: 2, enabled: zoomable, hitSlop,
    onActivate: (e) => {
      'worklet';
      if (s.value > 1) { unzoom(); return; }
      const p = clampPan(2, w / 2 - e.x, h / 2 - e.y, { w, h }); // the tapped point comes towards the middle
      s.value = withTiming(2); zx.value = withTiming(p.x); zy.value = withTiming(p.y);
    },
  });
  const singleTap = useTapGesture({ enabled: !!onTap, hitSlop, onActivate: () => { 'worklet'; if (onTap) scheduleOnRN(onTap); } });
  const gesture = useSimultaneousGestures(pan, pinch, useExclusiveGestures(doubleTap, singleTap));

  const card = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value },
      { rotate: `${reduced ? 0 : Math.max(-1, Math.min(1, x.value / w)) * (shown.value && shown.value !== 'later' ? 14 : 7)}deg` }],
  }));
  const media = useAnimatedStyle(() => ({ transform: [{ translateX: zx.value }, { translateY: zy.value }, { scale: s.value }] }));
  const lean = (v: Verdict) => {
    'worklet';
    if (shown.value) return shown.value === v;
    if (s.value > 1) return false;
    const fx = x.value / w, fy = -y.value / h;
    return v === 'later' ? fy > 0.12 && -y.value > Math.abs(x.value) : v === 'delete' ? fx < -0.15 : fx > 0.15;
  };
  const badge = [useAnimatedStyle(() => ({ opacity: lean('delete') ? 1 : 0 })), useAnimatedStyle(() => ({ opacity: lean('keep') ? 1 : 0 })),
    useAnimatedStyle(() => ({ opacity: lean('later') ? 1 : 0 }))];

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[StyleSheet.absoluteFill, card]}>
        <Animated.View style={[StyleSheet.absoluteFill, media]}>{children}</Animated.View>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          {BADGES.map((b, i) => (
            <Animated.View key={b.v} style={[{ position: 'absolute', width: 88, height: 88, borderRadius: 44, backgroundColor: 'rgba(0,0,0,0.55)',
              alignItems: 'center', justifyContent: 'center' }, badge[i]]}>
              <Icon ios={b.ios} android={b.android} size={44} color={b.color} />
            </Animated.View>
          ))}
        </View>
      </Animated.View>
    </GestureDetector>
  );
}
