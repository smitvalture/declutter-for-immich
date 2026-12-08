// What to tell this phone about photos family added through a share (pure, so it can be tested).
import { uploadText, type UploadGroup } from '../../../shared/share-uploads.ts';

/** seen: the last upload this phone has heard of (null: never checked, so only uploads from now on are news). */
export function uploadsToShow(seen: number | null, reply: { groups: UploadGroup[]; upTo: number }): { show: string[]; seen: number } {
  return { show: seen === null ? [] : reply.groups.map(uploadText), seen: reply.upTo };
}
