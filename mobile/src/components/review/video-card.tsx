import { useEvent, useEventListener, useReleasingSharedObject } from 'expo';
import { Image } from 'expo-image';
import { createVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';

import type { Card } from '../../../../server/routes.ts';
import { fmtClock } from '../../../../shared/queue.ts';
import { startsLight } from '../../../../shared/videoQuality.ts';
import { prefs } from '../../lib/prefs';
import { mediaUri, type Verdict } from '../../lib/review-core';
import { takePrepared, videoSource } from '../../lib/video-preload';
import { Glass } from '../glass';
import { Icon } from '../icon';
import { SwipeCard } from './swipe-card';

/**
 * A video card: plays muted (unless sound was turned on) and loops. Heavy videos start on the Light 720p stream
 * unless Original was the last choice; a Light error falls back to Original at the same place; an Original error
 * drops the card. Tap plays or pauses (the SwipeCard's single tap). Pauses in the background.
 */
export function useCardVideo(card: Card, server: string, headers: Record<string, string>, onMissing: () => void) {
  const [light, setLight] = useState(() => startsLight(card, prefs.getQuality()));
  const [sound, setSound] = useState(prefs.getSound);
  const source = (l: boolean) => videoSource(server, card.assetId, l, headers);
  // The player made ready while the previous card was up (see video-preload), else a new one. useReleasingSharedObject
  // (what useVideoPlayer uses) releases it with the card and makes a fresh one if React runs this again.
  const player = useReleasingSharedObject(() => {
    const p = takePrepared(card.assetId, light) ?? createVideoPlayer(source(light));
    p.loop = true; p.muted = !sound; p.timeUpdateEventInterval = 0.5;
    p.play();
    return p;
  }, [card.assetId]);
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { currentTime } = useEvent(player, 'timeUpdate', { currentTime: 0, currentLiveTimestamp: null, currentOffsetFromLive: null, bufferedPosition: 0 });
  const resume = useRef<{ t: number; playing: boolean } | null>(null); // a switch keeps the place and play state

  const switchTo = (toLight: boolean) => {
    resume.current ??= { t: player.currentTime, playing: player.playing };
    setLight(toLight);
    player.replaceAsync(source(toLight)).catch(() => {});
  };
  // eslint-disable-next-line react-hooks/immutability -- the listener seeks and plays the player (its API)
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'readyToPlay' && resume.current) {
      const r = resume.current; resume.current = null;
      // eslint-disable-next-line react-hooks/immutability -- seeking is a property write
      player.currentTime = r.t;
      if (r.playing) player.play(); else player.pause();
    }
    if (status === 'error') { if (light) { resume.current ??= { t: player.currentTime, playing: true }; switchTo(false); } else onMissing(); }
  });

  // Another app in front: expo-video pauses by itself (staysActiveInBackground is off) and leaves a full-screen player
  // alone, but on Android doesn't start again on return: play then, unless the viewer had paused it. Opening full
  // screen also counts as leaving the app on Android, so nothing here pauses.
  const wantsPlay = useRef(true), fullscreen = useRef(false);
  useEventListener(player, 'playingChange', ({ isPlaying }) => { if (fullscreen.current) wantsPlay.current = isPlaying; }); // native controls
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active' && wantsPlay.current && !player.playing) player.play(); });
    return () => sub.remove();
  }, [player]);

  return {
    player, light, sound, playing: isPlaying, time: currentTime, duration: player.duration,
    toggle: () => { wantsPlay.current = !player.playing; if (player.playing) player.pause(); else player.play(); },
    setFullscreen: (on: boolean) => { fullscreen.current = on; },
    toggleQuality: () => { prefs.setQuality(light ? 'original' : 'light'); switchTo(!light); },
    // eslint-disable-next-line react-hooks/immutability -- expo-video's player is driven through its properties
    toggleSound: () => { prefs.setSound(!sound); setSound(!sound); player.muted = sound; },
  };
}
export type CardVideo = ReturnType<typeof useCardVideo>;

/** The picture: the still until the first frame, then the video; Light/Original, time, sound and full screen above the panel. */
export function VideoCard({ video, poster, headers, bottom }: { video: CardVideo; poster: string; headers: Record<string, string>; bottom: number }) {
  const view = useRef<VideoView>(null);
  const [frame, setFrame] = useState(false);
  const [full, setFull] = useState(false);
  const chip = { height: 34, borderRadius: 17, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6 } as const;
  return (
    <>
      {!frame && <Image source={{ uri: poster, headers }} style={StyleSheet.absoluteFill} contentFit="contain" />}
      <VideoView ref={view} player={video.player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={full}
        onFirstFrameRender={() => setFrame(true)} onFullscreenEnter={() => { setFull(true); video.setFullscreen(true); }} onFullscreenExit={() => { setFull(false); video.setFullscreen(false); }} />
      {!video.playing && (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          <Glass style={{ width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' }}>
            <Icon ios="play.fill" android="play_arrow" size={34} />
          </Glass>
        </View>
      )}
      <View style={{ position: 'absolute', left: 12, right: 12, bottom: bottom + 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable onPress={video.toggleQuality} accessibilityRole="button"
          accessibilityLabel={video.light ? 'Light quality (720p). Switch to original' : 'Original quality. Switch to light'}>
          <Glass style={chip}><Text style={{ color: '#f5f5f7', fontSize: 14, fontWeight: '600' }}>{video.light ? 'Light' : 'Original'}</Text></Glass>
        </Pressable>
        <Glass style={chip}><Text style={{ color: '#f5f5f7', fontSize: 14, fontVariant: ['tabular-nums'] }}>{fmtClock(video.time)} / {fmtClock(video.duration)}</Text></Glass>
        <View style={{ flex: 1 }} />
        <Pressable onPress={video.toggleSound} accessibilityRole="button" accessibilityLabel={video.sound ? 'Turn sound off' : 'Turn sound on'}>
          <Glass style={[chip, { paddingHorizontal: 0, width: 34, justifyContent: 'center' }]}>
            <Icon ios={video.sound ? 'speaker.wave.2.fill' : 'speaker.slash.fill'} android={video.sound ? 'volume_up' : 'volume_off'} size={16} />
          </Glass>
        </Pressable>
        <Pressable onPress={() => view.current?.enterFullscreen()} accessibilityRole="button" accessibilityLabel="Full screen">
          <Glass style={[chip, { paddingHorizontal: 0, width: 34, justifyContent: 'center' }]}>
            <Icon ios="arrow.up.left.and.arrow.down.right" android="fullscreen" size={16} />
          </Glass>
        </Pressable>
      </View>
    </>
  );
}

/** A video on the swipe card: swipes decide as for photos (no zoom); a tap plays or pauses. */
export function VideoSwipeCard({ card, server, headers, onMissing, leaving, onDecide, covered }: {
  card: Card; server: string; headers: Record<string, string>; onMissing: () => void;
  leaving: Parameters<typeof SwipeCard>[0]['leaving']; onDecide: (v: Verdict) => boolean; covered: { top: number; bottom: number };
}) {
  const video = useCardVideo(card, server, headers, onMissing);
  return (
    <SwipeCard leaving={leaving} onDecide={onDecide} zoomable={false} onTap={video.toggle} covered={covered}>
      <VideoCard video={video} poster={mediaUri(server, card.assetId, 'preview')} headers={headers} bottom={covered.bottom} />
    </SwipeCard>
  );
}
