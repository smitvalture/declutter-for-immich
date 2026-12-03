import { useEffect, useRef, useState } from 'react';
import { useGesture } from '@use-gesture/react';
import type { Card } from '../../server/routes.ts';
import { clampPan, clampPanView, clampScale, releaseVerdict } from '../../shared/zoomMath.ts';
import { seeker } from './seek.ts';
import { QUALITY_KEY } from './videoQuality.ts';
import { startsLight } from '../../shared/videoQuality.ts';
import { fmtClock } from '../../shared/queue.ts';
import { crossed, tick, zoneOf, type Verdict as Zone } from './haptics.ts';
import { Icon } from './Icon.tsx';

export type Verdict = 'delete' | 'keep' | 'later';
const DOUBLE_TAP_MS = 300;
const SOUND_KEY = 'declutter-sound'; // remembered across cards and visits; off until turned on

export function SwipeCard({ card, showId, leaving, onSwipe, onMissing, onZoomChange, pick }: {
  card: Card; showId?: string; leaving: Verdict | null; onSwipe: (v: Verdict) => void;
  onMissing: (assetId: string) => void; onZoomChange?: (zoomed: boolean) => void;
  pick?: { keep: boolean; onToggle: () => void }; // bursts and duplicates: what happens to the photo on screen
}) {
  const el = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState({ x: 0, y: 0, active: false }); // swipe offset
  const [zoom, setZoom] = useState({ s: 1, x: 0, y: 0, pinching: false }); // view transform
  const pinchStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 });
  const lastTap = useRef(0);
  const multi = useRef(false); // two fingers were down at some point in this drag: it must not decide (C1)
  const zone = useRef<Zone | null>(null); // what letting go would decide right now: a tick when it changes
  const isVideo = card.type === 'VIDEO';
  const video = useRef<HTMLVideoElement>(null);
  const [play, setPlay] = useState({ playing: false, time: 0, dur: 0 });
  const seek = useRef(seeker()).current;
  // Heavy videos start on Jellyfin's light 720p stream, which seeks smoothly away from home; Original is Immich's
  // file. Switching (or falling back after a light-stream error) keeps the position and play/pause.
  const [light, setLight] = useState(() => isVideo && startsLight(card, localStorage.getItem(QUALITY_KEY)));
  const resume = useRef<{ t: number; playing: boolean } | null>(null);
  const switchTo = (toLight: boolean, playing?: boolean) => {
    const v = video.current;
    // A switch still loading keeps the place it was asked from (the new stream starts at 0 until then).
    if (v && !resume.current) resume.current = { t: v.currentTime, playing: playing ?? !v.paused };
    setLight(toLight);
  };
  const fallBack = () => switchTo(false, true);
  useEffect(() => {
    const v = video.current;
    if (!v || !isVideo) return;
    const url = light ? `/media/${card.assetId}/light/master.m3u8` : `/media/${card.assetId}/video`;
    if (!light || v.canPlayType('application/vnd.apple.mpegurl')) { // native HLS: Safari, Android
      v.src = url;
      // A swiped-away video can keep downloading (and keep Jellyfin transcoding) unless told to stop.
      return () => { v.removeAttribute('src'); v.load(); };
    }
    let hls: { destroy(): void } | null = null, gone = false;
    import('hls.js/light').then(({ default: Hls }) => {
      if (gone) return;
      if (!Hls.isSupported()) return fallBack();
      const h = new Hls({ maxBufferLength: 20 });
      h.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fallBack(); });
      h.loadSource(url);
      h.attachMedia(v);
      hls = h;
    }).catch(fallBack);
    return () => { gone = true; hls?.destroy(); };
  }, [light, card.assetId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sound, setSound] = useState(() => localStorage.getItem(SOUND_KEY) === 'on');
  const toggle = () => { const v = video.current; if (v) { if (v.paused) v.play().catch(() => {}); else v.pause(); } };
  // Switched away (another app or tab): pause, and carry on when back if it was playing.
  useEffect(() => {
    if (!isVideo) return;
    let was = false;
    const onVis = () => {
      const v = video.current;
      if (!v) return;
      if (document.hidden) { was = !v.paused; v.pause(); } else if (was) v.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [isVideo]);
  // Full screen shows the video alone with the browser's own controls, turned to match it (Android; an iPhone
  // opens its own player, which turns with the phone). Leaving gives the card's controls and the rotation back.
  const fullScreen = async () => {
    const v = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!v) return;
    if (!v.requestFullscreen) return v.webkitEnterFullscreen?.();
    await v.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await o.lock?.(v.videoWidth > v.videoHeight ? 'landscape' : 'portrait').catch(() => {});
  };
  useEffect(() => {
    if (!isVideo) return;
    const onFs = () => {
      const v = video.current, on = !!v && document.fullscreenElement === v;
      if (v) v.controls = on;
      if (!on) screen.orientation?.unlock?.();
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, [isVideo]);

  // Sound follows the remembered choice. Browsers may refuse to autoplay with sound: then play muted for this card.
  useEffect(() => {
    localStorage.setItem(SOUND_KEY, sound ? 'on' : 'off');
    const v = video.current;
    if (!v) return;
    v.muted = !sound;
    if (sound && v.paused && !v.ended) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  }, [sound, card.assetId]);
  const zoomed = zoom.s > 1;
  useEffect(() => onZoomChange?.(zoomed), [zoomed, onZoomChange]);
  // Zooming lifts the photo out of the card, over the whole app, from where it sits; it stays lifted until the
  // shrink-back animation ends so it never slides under the buttons. The status bar turns black to match.
  const [lifted, setLifted] = useState(false);
  useEffect(() => {
    if (zoomed) { setLifted(true); return; }
    const t = setTimeout(() => { setLifted(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }, 260);
    return () => clearTimeout(t);
  }, [zoomed]);
  const sticky = zoomed && !zoom.pinching;
  useEffect(() => {
    if (!sticky) return;
    const onFs = () => { if (!document.fullscreenElement) reset(); }; // Android back leaves full-screen: close the zoom too
    const onResize = () => setZoom((z) => (z.s > 1 && !z.pinching ? { ...z, ...fit(z.s, z.x, z.y) } : z)); // bars hidden: refit
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('resize', onResize);
    return () => { document.removeEventListener('fullscreenchange', onFs); window.removeEventListener('resize', onResize); };
  }, [sticky]);
  useEffect(() => {
    const meta = document.querySelector('meta[name=theme-color]');
    if (!meta || !lifted) return;
    const was = meta.getAttribute('content') ?? '';
    meta.setAttribute('content', '#000000');
    return () => meta.setAttribute('content', was);
  }, [lifted]);

  const box = () => ({ w: el.current?.offsetWidth || 1, h: el.current?.offsetHeight || 1 });
  const reset = () => setZoom({ s: 1, x: 0, y: 0, pinching: false });
  // Double-tap / wheel zoom pans across the whole screen (pinch keeps the card's limits and springs back).
  const view = () => ({ w: window.innerWidth, h: window.innerHeight });
  const cardRect = () => { const r = el.current!.getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; };
  const fit = (s: number, x: number, y: number) => clampPanView(s, x, y, cardRect(), view());
  // On phones, a double-tap zoom goes full-screen: Android hides the status and gesture bars, like its own viewer.
  const immersive = () => {
    if (!matchMedia('(pointer: coarse)').matches || !document.fullscreenEnabled || document.fullscreenElement) return;
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  };

  // Desktop: 0 or Esc resets zoom.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === '0' || e.key === 'Escape') reset(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useGesture({
    // Two fingers: zoom and pan together; letting go springs back (Smit's choice).
    onPinch: ({ offset: [s], origin: [ox, oy], first, last }) => {
      if (isVideo || leaving) return;
      if (first) pinchStart.current = { x: zoom.x, y: zoom.y, ox, oy };
      if (last) return reset();
      const scale = clampScale(s);
      const p = clampPan(scale, pinchStart.current.x + ox - pinchStart.current.ox, pinchStart.current.y + oy - pinchStart.current.oy, box());
      setZoom({ s: scale, ...p, pinching: true });
    },
    onDrag: ({ movement: [mx, my], delta: [ddx, ddy], first, last, tap, touches, event, xy: [px, py] }) => {
      if (leaving) return;
      // The player bar is never a swipe or a tap-to-pause. Checked on every event, not just `first`: a tap reaches this
      // handler only once, on release, without `first` (use-gesture), and pointer capture keeps the pressed element as target.
      if ((event.target as Element | null)?.closest?.('.vctl')) return;
      if (first) multi.current = false;
      if (touches > 1 || zoom.pinching) multi.current = true;
      if (tap && isVideo) return toggle(); // a tap on a video plays or pauses it
      if (tap) {
        // Double-tap toggles 2x at the tapped point (stays until double-tapped again).
        const now = Date.now();
        if (!isVideo && now - lastTap.current < DOUBLE_TAP_MS) {
          if (zoomed) reset();
          else {
            const r = el.current!.getBoundingClientRect();
            setZoom({ s: 2, ...fit(2, r.left + r.width / 2 - px, r.top + r.height / 2 - py), pinching: false });
            immersive();
          }
          lastTap.current = 0;
        } else lastTap.current = now;
        return;
      }
      // Never swipe with two fingers down or while zoomed: zoom must not decide anything.
      if (multi.current) { zone.current = null; return setDrag({ x: 0, y: 0, active: false }); }
      if (zoomed) {
        event.preventDefault();
        setZoom((z) => ({ ...z, ...fit(z.s, z.x + ddx, z.y + ddy) }));
        return;
      }
      if (last) {
        zone.current = null;
        setDrag({ x: 0, y: 0, active: false });
        const v = releaseVerdict({ mx, my, card: box(), sawMultiTouch: multi.current, zoomed });
        if (v) onSwipe(v);
        return;
      }
      const z = zoneOf(mx, my, box(), zoomed);
      if (crossed(zone.current, z)) { zone.current = z; tick(8); }
      setDrag({ x: mx, y: Math.min(0, my), active: true });
    },
    // Desktop: scroll wheel or trackpad pinch zooms (stays until 0/Esc or double-click).
    onWheel: ({ delta: [, dy], event }) => {
      if (isVideo || leaving) return;
      event.preventDefault();
      setZoom((z) => {
        const s = clampScale(z.s * (1 - dy / 500));
        return s === 1 ? { s: 1, x: 0, y: 0, pinching: false } : { ...z, s, ...fit(s, z.x, z.y) };
      });
    },
  }, {
    target: el,
    eventOptions: { passive: false },
    drag: { filterTaps: true, pointer: { touch: true } },
    // Each pinch starts from the current zoom (1x after the spring-back), not where the last pinch ended (I3).
    pinch: { scaleBounds: { min: 1, max: 5 }, rubberband: false, from: () => [zoom.s, 0] },
  });

  const w = box().w;
  const frac = Math.max(-1, Math.min(1, drag.x / w));
  const upFrac = Math.min(1, -drag.y / (el.current?.offsetHeight || 1));
  const lean: Verdict | null = leaving ?? (zoomed ? null
    : upFrac > 0.12 && Math.abs(drag.y) > Math.abs(drag.x) ? 'later'
    : frac < -0.15 ? 'delete' : frac > 0.15 ? 'keep' : null);
  const transform = leaving === 'later' ? 'translateY(-120%)'
    : leaving ? `translateX(${leaving === 'delete' ? '-120%' : '120%'}) rotate(${leaving === 'delete' ? -14 : 14}deg)`
    : `translate(${drag.x}px, ${drag.y}px) rotate(${frac * 7}deg)`;
  const mediaStyle = { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`, transition: zoom.pinching ? 'none' : undefined };

  return (
    <>
    <div className={`zoom-backdrop${zoomed ? ' on' : ''}`} aria-hidden="true" />
    {zoomed && !zoom.pinching && (
      <button type="button" className="icon-btn zoom-close" aria-label="Close zoom (Esc)" title="Close zoom (Esc)" onClick={reset}>
        <Icon name="close" />
      </button>
    )}
    <div ref={el} style={{ transform }}
      className={`card${lean ? ` lean-${lean}` : ''}${leaving ? ' leaving' : ''}${drag.active ? ' dragging' : ''}${zoomed ? ' zoomed' : ''}${lifted ? ' lifted' : ''}`}>
      {isVideo ? (
        <>
          <video ref={video} key={card.assetId} poster={`/media/${card.assetId}/preview`}
            autoPlay muted loop playsInline draggable={false} onError={() => (light ? fallBack() : onMissing(card.assetId))}
            onPlay={() => setPlay((p) => ({ ...p, playing: true }))} onPause={() => setPlay((p) => ({ ...p, playing: false }))}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget, r = resume.current; v.muted = !sound; setPlay((p) => ({ ...p, dur: v.duration }));
              if (r) { resume.current = null; v.currentTime = r.t; if (r.playing) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); else v.pause(); } // no tap behind a fallback: may need mute
            }}
            onSeeked={(e) => seek.seeked(e.currentTarget)}
            onTimeUpdate={(e) => { const t = e.currentTarget.currentTime; setPlay((p) => ({ ...p, time: t })); }} />
          <div className="vctl">
            <button type="button" aria-label={play.playing ? 'Pause' : 'Play'} onClick={toggle}>
              <Icon name={play.playing ? 'pause' : 'play'} />
            </button>
            <input type="range" aria-label="Position" min={0} max={play.dur || 0} step={0.1} value={Math.min(play.time, play.dur || 0)}
              onChange={(e) => { const t = Number(e.currentTarget.value), v = video.current; setPlay((p) => ({ ...p, time: t })); if (v) seek.to(v, t); }} />
            <span className="vtime">{fmtClock(play.time)} / {fmtClock(play.dur)}</span>
            <button type="button" aria-label="Full screen" onClick={fullScreen}><Icon name="fullscreen" /></button>
          </div>
          {/* settings sit in the top corners, away from the playback bar */}
          <div className="vctl vcorner vcorner-l">
            <button type="button" className="vq" aria-pressed={light} onClick={() => { localStorage.setItem(QUALITY_KEY, light ? 'original' : 'light'); switchTo(!light); }}
              aria-label={light ? 'Light quality (720p). Switch to original' : 'Original quality. Switch to light'}>{light ? 'Light' : 'Original'}</button>
          </div>
          <div className="vctl vcorner vcorner-r">
            <button type="button" aria-label={sound ? 'Turn sound off' : 'Turn sound on'} aria-pressed={sound} onClick={() => setSound((x) => !x)}>
              <Icon name={sound ? 'volume' : 'mute'} />
            </button>
          </div>
        </>
      ) : (
        <img key={card.assetId} className="zoomable" style={mediaStyle} draggable={false} alt=""
          src={`/media/${showId ?? card.assetId}/preview`} onError={() => onMissing(showId ?? card.assetId)} />
        /* Zoom uses the 1440px preview: Immich's full-size images are off and redirect to originals,
           which this app's key may not download. */
      )}
      {pick && !zoomed && (
        <div className="vctl vpick">
          <button type="button" className={pick.keep ? 'vpick-keep' : 'vpick-del'} onClick={pick.onToggle}
            aria-label={pick.keep ? 'Keeping this photo. Switch to delete' : 'Deleting this photo. Switch to keep'}>
            <Icon name={pick.keep ? 'check' : 'delete'} size={18} />{pick.keep ? 'Keeping' : 'Deleting'}
          </button>
        </div>
      )}
      {lean && <div className={`badge badge-${lean}`} aria-hidden="true"><Icon name={({ delete: 'close', keep: 'check', later: 'schedule' } as const)[lean]} size={34} /></div>}
    </div>
    </>
  );
}
