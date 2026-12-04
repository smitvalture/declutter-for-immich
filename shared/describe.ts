// Plain-language words for each card: titles, why it was suggested, and the one-line summary under the photo.
import type { Card } from '../server/routes.ts';
import { fmtBytes } from './queue.ts';

export const TITLE: Record<string, string> = {
  duplicate: 'Duplicate', screenshot: 'Screenshot', whatsapp: 'WhatsApp file', meme: 'Greeting card or meme',
  blurry: 'Blurry', short_video: 'Very short video', dark_video: 'Dark video',
  burst: 'Burst', big_video: 'Big video', old_receipt: 'Old receipt', new: 'New',
  social: 'App saves', collage: 'Collage or frame', dark_photo: 'Dark photo', document: 'Document',
  accidental: 'Accidental shot',
};

export const fmtLength = (ms?: number | null) => {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
};

export const why = (reason: string, total: number, card?: Card): string => ({
  burst: `${total} shots taken seconds apart. The shot with everyone's eyes open (then the sharpest) is marked to keep; tap any shot to change.`,
  big_video: card ? `${fmtBytes(card.sizeBytes ?? 0)}${card.duration ? `, ${fmtLength(card.duration)} long` : ''}.` : '',
  old_receipt: 'An old receipt, ticket or one-time code.',
  duplicate: `One of ${total} near-identical shots. The best one stays in your library.`,
  screenshot: 'A screenshot, not a camera photo.',
  whatsapp: 'Saved from WhatsApp.',
  meme: 'Looks like a forwarded greeting card or meme.',
  blurry: 'Looks out of focus.',
  short_video: 'Under 3 seconds, possibly recorded by accident.',
  dark_video: 'Mostly dark, possibly recorded in a pocket.',
  new: 'Added to your library recently.',
  social: card?.detail ? `${card.detail}.` : 'Saved from a social app.',
  collage: 'Made by Google Photos from other photos.',
  dark_photo: 'Almost black, probably taken by accident.',
  document: 'A photo of a paper, bill or notes. Keep it if you still need it.',
  accidental: card?.detail && card.detail !== 'Accidental shot' ? `${card.detail}, probably taken by accident.` : 'Probably taken by accident.',
}[reason] ?? '');

/** The card's name: for receipts and screenshots its kind (OTP, Old ticket, Screen recording), else its category. */
export const titleOf = (card: { reason: string; detail: string }): string =>
  ((card.reason === 'old_receipt' || card.reason === 'screenshot') && card.detail) || (TITLE[card.reason] ?? card.detail);

/** The line under the photo: the reason and the one fact that matters most for deciding. */
export function summary(card: Card): string {
  const title = titleOf(card);
  const fact = card.reason === 'burst' ? `${1 + (card.group?.length ?? 0)} shots`
    : card.reason === 'big_video' ? `${fmtBytes(card.sizeBytes ?? 0)}${card.duration ? `, ${fmtLength(card.duration)}` : ''}`
    : card.freesBytes ? `frees ${fmtBytes(card.freesBytes)}` : '';
  return fact ? `${title} · ${fact}` : title;
}

/** The grid's floating button. */
export const gridLabel = (deleteCount: number, freesBytes: number): string =>
  deleteCount ? `Delete ${deleteCount} · frees ${fmtBytes(freesBytes)}` : 'Keep all';

/** Categories reviewed as a grid of thumbnails (quick to judge at a glance), and how many tiles one grid shows. */
export const GRID_REASONS: ReadonlySet<string> = new Set(['screenshot', 'whatsapp', 'meme', 'short_video', 'old_receipt', 'social', 'collage', 'dark_photo', 'document', 'accidental']);
export const GRID_MAX = 30;
