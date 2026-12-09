// Photos family add to a shared album through the public share pages (share/): who sent them, and the notification's words.
// Shared by the server (which records each upload) and the app (which says so).

/** One album and sender's new uploads. */
export type UploadGroup = { albumName: string; uploader: string; photos: number; videos: number };

/**
 * The sender, from the name the upload service gives a file it stores: `ipp_upload_jane-smith,IMG_0042.jpg` is
 * "Jane Smith", `ipp_upload_IMG_0042.jpg` has no name (''). null: not a file from a share at all.
 */
export function uploaderFrom(fileName: string, prefix = 'ipp_upload_'): string | null {
  if (!fileName.startsWith(prefix)) return null;
  const rest = fileName.slice(prefix.length), end = rest.lastIndexOf(','); // the visitor's own filename never keeps the separator
  if (end < 0) return '';
  const slug = rest.slice(0, end).split(',')[0].replace(/[\p{Cc}\p{Cf}]/gu, ''); // the service keeps letters and digits; this makes sure
  return slug.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').trim().slice(0, 40);
}

const some = (n: number, word: string) => (n === 1 ? `a ${word}` : `${n} ${word}s`);
/** "Mom added 12 photos to Kankotri", "Someone added a photo and a video to Kankotri". */
export function uploadText(g: UploadGroup): string {
  const what = [g.photos && some(g.photos, 'photo'), g.videos && some(g.videos, 'video')].filter(Boolean).join(' and ');
  return `${g.uploader || 'Someone'} added ${what} to ${g.albumName}`;
}
