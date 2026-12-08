// The upload service's message for each file family add through a share, and the check that it's real.
import type { Immich } from './immich.ts';
import { uploaderFrom } from '../shared/share-uploads.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FRESH_MS = 30 * 60_000;

/**
 * The parts of the upload service's notification (`ipp.upload.notifyUrl`) used here: a new file in an album share.
 * The album's name is only shown once verifyUpload has found its photo, which a stranger can't name.
 */
export function readHook(body: any): { assetId: string; albumName: string } | null {
  const d = body?.data;
  if (d?.event !== 'upload' || d.asset?.status !== 'created' || d.share?.type !== 'album') return null;
  if (typeof d.asset.id !== 'string' || !UUID.test(d.asset.id) || typeof d.share.title !== 'string') return null;
  // Controls and direction marks out, so a name can't hide or reorder the notification's words
  const albumName = d.share.title.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80);
  return albumName ? { assetId: d.asset.id, albumName } : null;
}

/** The photo really came in through a share, just now, into this person's library: who sent it, and whether it's a video. */
export async function verifyUpload(immich: Pick<Immich, 'asset'>, ownerId: string, assetId: string, now: Date) {
  let a;
  try { a = await immich.asset(assetId); } catch (e: any) {
    if (e?.status >= 400 && e.status < 500) return null; // no such photo (or not this person's to see)
    throw e;
  }
  const uploader = uploaderFrom(a.originalFileName);
  const age = now.getTime() - Date.parse(a.createdAt ?? '');
  if (a.ownerId !== ownerId || a.isTrashed || uploader === null || !(age >= -60_000 && age <= FRESH_MS)) return null;
  return { uploader, video: a.type === 'VIDEO' };
}
