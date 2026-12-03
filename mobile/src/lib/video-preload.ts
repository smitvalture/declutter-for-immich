// The next card's video, made ready ahead: one player, created paused and muted, loading its stream, then handed to
// the card when it comes up (so it plays at once). At most one is kept; others are released.
import { createVideoPlayer, type VideoPlayer, type VideoSource } from 'expo-video';
import { mediaUri } from './review-core';

let prepared: { assetId: string; light: boolean; player: VideoPlayer } | null = null;

export const videoSource = (server: string, assetId: string, light: boolean, headers: Record<string, string>): VideoSource => (light
  ? { uri: mediaUri(server, assetId, 'light'), headers, contentType: 'hls' }
  : { uri: mediaUri(server, assetId, 'video'), headers });

export function prepareVideo(server: string, assetId: string, light: boolean, headers: Record<string, string>): void {
  if (prepared?.assetId === assetId && prepared.light === light) return;
  dropPrepared();
  const player = createVideoPlayer(videoSource(server, assetId, light, headers));
  player.muted = true;
  player.loop = true;
  player.pause(); // it loads while paused; it must not play unseen
  prepared = { assetId, light, player };
}

/** The prepared player for this card, if it was prepared the same way (it's the caller's to release from now on). */
export function takePrepared(assetId: string, light: boolean): VideoPlayer | null {
  if (prepared?.assetId !== assetId || prepared.light !== light) return null;
  // Failed while waiting: its error event has fired with no card listening. A fresh player shows the error again,
  // so the card's fallback (Light → Original, missing file) still runs.
  if (prepared.player.status === 'error') { dropPrepared(); return null; }
  const { player } = prepared;
  prepared = null;
  player.currentTime = 0; // from the start, whatever it did while waiting
  return player;
}

export function dropPrepared(): void {
  prepared?.player.release();
  prepared = null;
}
