import type { NewSuggestion, Pass, Reason, Store } from './db.ts';
import { ImmichError, type Asset, type Immich } from './immich.ts';
import type { Eyes } from './eyes.ts';
import {
  BLUR_MAX, DARK_MAX, burstGroups, dHash, previewMetrics, faceSharpness, hamming, isScreenshot, accidentalKind, receiptDue, receiptKind, type ReceiptKind,
  isShortVideo, isWhatsApp, lowDetail, olderThanDays, slowOrUnknownShutter, socialSource, isCollage, isDocumentText,
} from './detect.ts';
import { learnedThreshold } from './learn.ts';
import { localClock } from './schedule.ts';

type Metrics = { sharpness: number; brightness: number };
export type FlagOptions = {
  store: Store;
  immich: Immich;
  cap: number;
  today: string;
  now?: Date;
  uncapped?: boolean;
  dryRun?: boolean;
  rescore?: boolean; // score burst shots again instead of reusing saved scores
  measure?: (a: Asset) => Promise<Metrics>; // blur (centre sharpness) + brightness
  hashOf?: (a: Asset) => Promise<bigint>; // burst fingerprint
  bestOf?: (a: Asset) => Promise<number>; // burst winner score (face-aware sharpness)
  eyes?: Eyes; // counts closed eyes for the burst pick; without it bursts go by sharpness alone
  closedOf?: (a: Asset) => Promise<number | null>; // faces with closed eyes (null: no reading)
  retryDelayMs?: number; // wait before retrying an asset after an Immich 5xx/timeout
  onProgress?: (p: ScanProgress) => void; // which step the scan is on, and how far through it
  accidentalOf?: (a: Asset) => ReturnType<typeof accidentalKind>; // nothing in the frame
  only?: Reason[]; // look for these categories only (Scan now's chooser); everything when absent
};
export type ScanProgress = { step: number; steps: number; label: string; done: number; total: number; labels?: string[] }; // labels: every step, for the checklist
// The categories each step finds (null: always runs). A scan of chosen categories runs only the steps they need.
const STEP_REASONS: Record<string, Reason[] | null> = {
  'Duplicates': ['duplicate'], 'Reading your library': null, 'Old receipts': ['old_receipt'],
  'Screenshots, app saves, collages and short videos': ['screenshot', 'whatsapp', 'social', 'collage', 'short_video'],
  'Big videos': ['big_video'], 'Bursts': ['burst'], 'Sharpest shot of each burst': ['burst'], 'Greeting cards and memes': ['meme'],
  'Documents and notes': ['document'], 'Dark photos': ['dark_photo'], 'Accidental shots': ['accidental'], 'Blurry photos and dark videos': ['blurry', 'dark_video'], 'Saving': null,
};
/** Every category a scan can look for. */
export const SCANNABLE = new Set(Object.values(STEP_REASONS).flatMap((r) => r ?? []));
const STEPS = ['Duplicates', 'Reading your library', 'Old receipts', 'Screenshots, app saves, collages and short videos', 'Big videos',
  'Bursts', 'Sharpest shot of each burst', 'Greeting cards and memes', 'Documents and notes', 'Dark photos', 'Accidental shots', 'Blurry photos and dark videos', 'Saving'];
export type FlagResult = { skippedBusy: boolean; candidates: NewSuggestion[]; added: number; found: number; byReason: Record<string, number> }; // found: before the daily cap; byReason: what was added

/** Card labels: "samsung SM-S938B", "Pune, India" (null when unknown). */
export function detailsOf(a: Asset): { camera: string | null; place: string | null } {
  const make = a.exifInfo?.make?.trim() ?? '', model = a.exifInfo?.model?.trim() ?? '';
  const camera = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim();
  const place = [a.exifInfo?.city, a.exifInfo?.country].filter(Boolean).join(', ');
  return { camera: camera || null, place: place || null };
}

type Extra = { score?: number; groupId?: string | null; keepIds?: string[]; best?: boolean; inAlbum?: boolean };
const suggestionOf = (a: Asset, reason: Reason, detail: string, today: string, x: Extra = {}): NewSuggestion => ({
  assetId: a.id, reason, detail, score: x.score ?? 1, groupId: x.groupId ?? null, keepIds: x.keepIds ?? [], best: x.best ?? false, inAlbum: x.inAlbum ?? false,
  sizeBytes: a.exifInfo?.fileSizeInByte ?? 0, batchDate: today, assetType: a.type === 'VIDEO' ? 'VIDEO' : 'IMAGE',
  takenAt: a.localDateTime ?? '', duration: typeof a.duration === 'number' ? a.duration : null, ...detailsOf(a),
});

const NEW_LAG_MS = 10 * 60_000; // a fresh upload gets this long to have its thumbnails made before it becomes a card

/**
 * New photos: every photo or video Immich received since the last check becomes a "New" card, uncapped, waiting until
 * decided. The first check starts at yesterday 00:00 (local). The watermark moves only once the cards are written.
 */
export async function addNewPhotos({ store, immich, now = new Date(), tz }: { store: Store; immich: Immich; now?: Date; tz: string }): Promise<number> {
  const clock = localClock(now, tz);
  const offset = Date.parse(`${clock.date}T${clock.hhmm}:00Z`) - Math.floor(now.getTime() / 60_000) * 60_000; // tz offset
  const today = Date.parse(`${clock.date}T00:00:00Z`) - offset;
  const since = store.getMeta('new_since') ?? new Date(today - 24 * 3600_000).toISOString();
  const until = new Date(now.getTime() - NEW_LAG_MS).toISOString();
  const items: NewSuggestion[] = [];
  for await (const a of immich.searchMetadata({ createdAfter: since, createdBefore: until, isFavorite: false })) {
    if (a.isFavorite || a.isTrashed || store.isKnown(a.id) || store.isKeeper(a.id)) continue;
    items.push(suggestionOf(a, 'new', DETAIL.new, clock.date));
  }
  const added = store.addSuggestions(items);
  store.setMeta('new_since', until);
  return added;
}

const MEME_QUERIES = ['good morning greeting card with flowers and text', 'meme with text'];
const MEME_HITS_PER_QUERY = 200;
const DOC_QUERIES = ['photo of a printed document, bill or form', 'handwritten notes or whiteboard'];
const DOC_HITS_PER_QUERY = 200;
const TICKET_QUERIES = ['train ticket', 'boarding pass', 'parking ticket', 'bill receipt'];
const TICKET_HITS_PER_QUERY = 200;
// Trial run: 'inside of a pocket' found only hands holding things and people (dark pocket shots are dark photos anyway).
const ACCIDENT_QUERIES = ['finger covering the camera lens', 'accidental photo of the floor', 'photo of the ceiling'];
const ACCIDENT_HITS_PER_QUERY = 200;
export const BIG_VIDEO_MIN = 150 * 1024 * 1024;
export const BURST_MAX_DIST = 10;
const BURST_WINDOW_MS = 10_000;
const RETRY_DELAY_MS = 5_000;
const MAX_FAILS_IN_A_ROW = 20; // this many assets failing back to back means Immich is down: abort, write nothing
const DETAIL: Record<Exclude<Reason, 'duplicate'> | 'motion' | 'otp' | 'ticket' | 'screen_recording' | 'accidental_flat', string> = {
  screenshot: 'Screenshot', whatsapp: 'WhatsApp forward', meme: 'Greeting card / meme',
  blurry: 'Looks blurry', short_video: 'Very short video', motion: 'Motion part of a photo you have', dark_video: 'Dark video (pocket?)',
  burst: 'Burst', big_video: 'Big video', old_receipt: 'Old receipt', new: 'New',
  social: 'Saved from a social app', collage: 'Made by Google Photos', dark_photo: 'Dark photo (pocket?)', document: 'Photo of a document',
  otp: 'OTP', ticket: 'Old ticket', screen_recording: 'Screen recording',
  accidental: 'Accidental shot', accidental_flat: 'Nothing in the frame',
};
const KIND_DETAIL: Record<ReceiptKind, string> = { otp: DETAIL.otp, ticket: DETAIL.ticket, receipt: DETAIL.old_receipt };
// Reasons whose cut-off learns from swipes: default, and which side of it gets flagged.
export const LEARNABLE: Record<string, { def: number; dir: 'below' | 'above' }> = {
  blurry: { def: BLUR_MAX, dir: 'below' }, dark_video: { def: DARK_MAX, dir: 'below' }, dark_photo: { def: DARK_MAX, dir: 'below' },
  big_video: { def: BIG_VIDEO_MIN, dir: 'above' }, burst: { def: BURST_MAX_DIST + 1, dir: 'below' }, // 'below': distance < cut
};

// Pick up to `cap` cards, taking one of each reason in turn so a day mixes clutter types.
// A group (duplicates, bursts) is one card: its members stay together and count once.
function mixed(all: NewSuggestion[], cap: number): NewSuggestion[] {
  const byReason = new Map<string, NewSuggestion[]>();
  for (const c of all) byReason.set(c.reason, [...(byReason.get(c.reason) ?? []), c]);
  const units = [...byReason.values()].map((list) => {
    const groups = new Map<string, NewSuggestion[]>();
    for (const c of list) groups.set(c.groupId ?? c.assetId, [...(groups.get(c.groupId ?? c.assetId) ?? []), c]);
    return [...groups.values()];
  });
  const out: NewSuggestion[] = [];
  let cards = 0;
  for (let i = 0; cards < cap && units.some((u) => i < u.length); i++) {
    for (const u of units) if (u[i] && cards < cap) { out.push(...u[i]); cards++; }
  }
  return out;
}

export async function runFlagging(o: FlagOptions): Promise<FlagResult> {
  const { store, immich, today } = o;
  const now = o.now ?? new Date();
  if (await immich.queuesBusy()) return { skippedBusy: true, candidates: [], added: 0, found: 0, byReason: {} };

  const preview = async (a: Asset) => Buffer.from(await (await immich.media(a.id, 'preview')).arrayBuffer());
  const measure = o.measure ?? (async (a: Asset) => previewMetrics(await preview(a))); // one decode (B11)
  const hashFresh = o.hashOf ?? (async (a: Asset) => dHash(Buffer.from(await (await immich.media(a.id, 'thumb')).arrayBuffer())));
  const accidentalOf = o.accidentalOf ?? (async (a: Asset) => accidentalKind(await preview(a)));
  const bestFresh = o.bestOf ?? (async (a: Asset) => faceSharpness(await preview(a), await immich.faces(a.id)));
  const eyes = o.eyes;
  const closedFresh = o.closedOf ?? (eyes ? async (a: Asset) => eyes.closedEyes(await preview(a), await immich.faces(a.id)) : async () => null);
  // Burst shots left over by the daily cap come back every scan: reuse their scores (saved even on a dry run).
  // ponytail: an edited photo keeps its old score until a rescore.
  const saved = (a: Asset) => (o.rescore ? undefined : store.shotScore(a.id));
  const hashOf = async (a: Asset) => {
    const s = saved(a)?.hash;
    if (s != null) return s;
    const hash = await hashFresh(a); store.saveShotScore(a.id, { hash }); return hash;
  };
  const bestOf = async (a: Asset) => {
    const s = saved(a)?.best;
    if (s != null) return s;
    const best = await bestFresh(a); store.saveShotScore(a.id, { best }); return best;
  };
  const closedOf = async (a: Asset) => {
    const s = saved(a)?.closed;
    if (s != null) return s;
    const closed = await closedFresh(a);
    if (closed !== null) store.saveShotScore(a.id, { closed }); // no reading: ask again next scan
    return closed;
  };

  const th = store.thresholds();
  const blurMax = th.blurry ?? BLUR_MAX, darkMax = th.dark_video ?? DARK_MAX, darkPhotoMax = th.dark_photo ?? DARK_MAX;
  const bigMin = th.big_video ?? BIG_VIDEO_MIN, burstDist = (th.burst ?? BURST_MAX_DIST + 1) - 1; // distances are whole bits

  const candidates: NewSuggestion[] = [];
  const scanned = new Set<string>(); // evaluated this run by the v1 rules (suggested or not)
  const passScans: { assetId: string; pass: Pass }[] = []; // evaluated this run by a v2 pass
  const keepers = new Set<string>(); // kept copies of duplicate groups: never suggested for any reason
  const inDuplicates = new Set<string>(); // members of Immich duplicate groups: never part of a burst

  const waiting = new Set<string>(); // tickets before their trip (+ a week): no step may suggest them yet
  const unusable = (a: Asset) => waiting.has(a.id) || a.isFavorite || a.isTrashed || keepers.has(a.id) || scanned.has(a.id) || store.isKnown(a.id);
  const seen = (a: Asset) => unusable(a) || store.isScanned(a.id);
  const fresh = (a: Asset, pass: Pass) => !unusable(a) && !store.isScannedFor(a.id, pass);
  const suggest = (a: Asset, reason: Reason, detail: string, x: Extra = {}) => {
    candidates.push(suggestionOf(a, reason, detail, today, x));
    scanned.add(a.id);
  };
  // A single unreadable asset (Immich 4xx, undecodable image) is skipped for good. A 5xx/timeout is retried once,
  // then the asset is left unrecorded so the next run tries it again; many failures in a row abort the run.
  // `fn` returns false when the answer isn't final yet (e.g. no OCR text): the pass is not recorded.
  const skipped = new Set<string>();
  let failsInARow = 0;
  const transient = (e: any) => (e instanceof ImmichError && e.status >= 500) || e?.name === 'TimeoutError';
  const perAsset = async (a: Asset, fn: () => Promise<boolean | void>, pass?: Pass) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const final = await fn();
        failsInARow = 0;
        if (pass && final !== false) passScans.push({ assetId: a.id, pass });
        return;
      } catch (e) {
        if (!transient(e)) {
          failsInARow = 0;
          if (pass) passScans.push({ assetId: a.id, pass }); else scanned.add(a.id);
          return;
        }
        if (attempt === 2) {
          if (++failsInARow >= MAX_FAILS_IN_A_ROW) throw e;
          skipped.add(a.id);
          return;
        }
        await new Promise((r) => setTimeout(r, o.retryDelayMs ?? RETRY_DELAY_MS));
      }
    }
  };
  const faceless = async (a: Asset) => (await immich.faceCount(a.id)) === 0;

  const want = (r: Reason) => !o.only || o.only.includes(r);
  const runs = (label: string) => !STEP_REASONS[label] || STEP_REASONS[label]!.some(want);
  const active = STEPS.filter(runs);
  const report = (n: number, done = 0, total = 0) => {
    const step = active.indexOf(STEPS[n - 1]) + 1;
    if (step) o.onProgress?.({ step, steps: active.length, label: STEPS[n - 1], done, total, labels: active });
  };
  const on = (n: number) => runs(STEPS[n - 1]);

  // 1. Duplicates (high confidence): keep Immich's pick plus any favorite.
  report(1);
  const groups = await immich.duplicates();
  for (const g of groups) { for (const id of g.suggestedKeepAssetIds) keepers.add(id); for (const a of g.assets) inDuplicates.add(a.id); }
  for (const g of on(1) ? groups : []) {
    const keep = new Set(g.suggestedKeepAssetIds.length ? g.suggestedKeepAssetIds
      : [g.assets.reduce((b, a) => ((a.exifInfo?.fileSizeInByte ?? 0) > (b.exifInfo?.fileSizeInByte ?? 0) ? a : b)).id]);
    for (const a of g.assets) {
      // Not `seen`: an asset scanned clean earlier can still gain a better duplicate later.
      if (!keep.has(a.id) && !unusable(a)) suggest(a, 'duplicate', `Duplicate — keeping the best of ${g.assets.length}`, { groupId: g.duplicateId, keepIds: [...keep] });
    }
  }

  const all: Asset[] = [];
  report(2);
  for await (const a of immich.searchMetadata({ isFavorite: false })) { all.push(a); if (all.length % 250 === 0) report(2, 0, 0); }
  const notInAlbum = new Set<string>();
  for await (const a of immich.searchMetadata({ isFavorite: false, isNotInAlbum: true })) notInAlbum.add(a.id);

  // 2. Old receipts / OTPs / tickets, each once it has done its job (an OTP after a day, a ticket a week after its trip,
  // a receipt after six months). Checked before plain screenshots. `pending`: relabel its waiting screenshot card.
  const receiptCheck = async (a: Asset, pending: boolean): Promise<boolean | void> => {
    const taken = a.localDateTime ? new Date(a.localDateTime) : null;
    if (!taken || !Number.isFinite(taken.getTime())) return;
    if (!notInAlbum.has(a.id) || !(await faceless(a))) return;
    const text = await immich.ocrText(a.id);
    if (!text.length) return false; // not read yet (or OCR off): look again next run
    const r = receiptDue(text, taken);
    if (!r) return;
    if (r.due > now) { // ponytail: re-reads OCR of waiting receipts each run; store the due date if that gets slow
      if (r.kind === 'ticket') waiting.add(a.id); // held back from every other step until its trip is past
      return false;
    }
    if (!want('old_receipt')) return false; // due, but not chosen in this scan: the next full scan suggests it
    if (pending) { if (!o.dryRun) store.relabel(a.id, 'old_receipt', KIND_DETAIL[r.kind], 'screenshot'); }
    else suggest(a, 'old_receipt', KIND_DETAIL[r.kind]);
  };
  // Also when only steps that could otherwise suggest a ticket run (screenshots, accidental, blurry).
  const holdTickets = on(3) || on(4) || on(11) || on(12);
  for (const [i, a] of (holdTickets ? all : []).entries()) {
    report(3, i, all.length);
    // Stills only: Immich reads no text from screen recordings, so they would be asked again every run.
    if (!isScreenshot(a) || a.type !== 'IMAGE' || store.isScannedFor(a.id, 'old_receipt') || a.isFavorite || a.isTrashed) continue;
    const pendingScreenshot = store.statusOf(a.id) === 'pending' || store.statusOf(a.id) === 'later'; // snoozed ones too (B9)
    if (!pendingScreenshot && unusable(a)) continue;
    await perAsset(a, () => receiptCheck(a, pendingScreenshot), 'old_receipt');
  }
  // Camera photos of tickets and bills: smart-search hits, the same check.
  const ticketHits = new Set<string>();
  for (const q of holdTickets ? TICKET_QUERIES : []) {
    for (const a of await immich.smartSearch(q, TICKET_HITS_PER_QUERY)) {
      if (ticketHits.has(a.id) || unusable(a) || store.isScannedFor(a.id, 'old_receipt') || a.type !== 'IMAGE' || isScreenshot(a) || !a.exifInfo?.make) continue;
      ticketHits.add(a.id);
      await perAsset(a, () => receiptCheck(a, false), 'old_receipt');
    }
  }

  // 3. Filename rules (high confidence; only favorites are protected).
  // Samsung motion photos export as name.jpg + name.MP4: a short clip with a same-name still is just its motion.
  const base = (a: Asset) => a.originalFileName.replace(/\.[^.]+$/, '').toLowerCase();
  const stills = new Set(all.filter((a) => a.type === 'IMAGE').map(base));
  const leftover = new Set<string>();
  // (also when only blurry/dark was chosen: it decides which photos are left for that check)
  for (const [i, a] of (on(4) || on(12) ? all : []).entries()) {
    report(4, i, all.length);
    // App saves and collages came later than the other rules: checked once for every photo, even ones scanned before.
    const src = socialSource(a), collage = isCollage(a);
    if ((src || collage) && !unusable(a) && !store.isScannedFor(a.id, 'apps')) {
      if (src && want('social')) suggest(a, 'social', `Saved from ${src}`);
      else if (collage && want('collage')) suggest(a, 'collage', DETAIL.collage);
      if (want('social') && want('collage')) passScans.push({ assetId: a.id, pass: 'apps' });
    }
    if (src || collage || seen(a)) continue;
    if (isScreenshot(a)) {
      if (want('screenshot') && a.type !== 'VIDEO') suggest(a, 'screenshot', DETAIL.screenshot);
      // A screen recording can be a family video call: albums and faces stay protected.
      else if (want('screenshot')) await perAsset(a, async () => { if (notInAlbum.has(a.id) && await faceless(a)) suggest(a, 'screenshot', DETAIL.screen_recording); });
    }
    else if (isWhatsApp(a)) { if (want('whatsapp')) suggest(a, 'whatsapp', DETAIL.whatsapp); }
    else if (isShortVideo(a) && stills.has(base(a))) { if (want('short_video')) suggest(a, 'short_video', DETAIL.motion); }
    else if (isShortVideo(a)) { if (want('short_video')) await perAsset(a, async () => { if (await faceless(a)) suggest(a, 'short_video', DETAIL.short_video); }); }
    else leftover.add(a.id);
  }

  // 4. Big videos: a conscious review sorted by size (no album/face rule; favourites excluded).
  for (const [i, a] of (on(5) ? all : []).entries()) {
    report(5, i, all.length);
    if (a.type !== 'VIDEO' || !fresh(a, 'big_video')) continue;
    await perAsset(a, async () => {
      const size = a.exifInfo?.fileSizeInByte ?? 0;
      if (size >= bigMin) suggest(a, 'big_video', DETAIL.big_video, { score: size });
    }, 'big_video');
  }

  // 5. Bursts: shots taken seconds apart that look alike; the sharpest is pre-marked to keep.
  // New shots, plus older never-suggested shots taken within the window of one: a burst whose shots were imported
  // on different days is still found (B10). Only groups with a new shot are suggested.
  const shots: { id: string; t: number; hash: bigint }[] = [];
  const byId = new Map(all.map((a) => [a.id, a]));
  const timeOf = (a: Asset) => (a.localDateTime ? Date.parse(a.localDateTime) : NaN);
  const photos = all.filter((a) => a.type === 'IMAGE' && !inDuplicates.has(a.id) && Number.isFinite(timeOf(a)) && !unusable(a));
  const newShots = new Set(on(6) ? photos.filter((a) => fresh(a, 'burst')).map((a) => a.id) : []); // none: the burst steps do nothing
  const newTimes = photos.filter((a) => newShots.has(a.id)).map(timeOf).sort((x, y) => x - y);
  const nearNew = (t: number) => { // binary search: a new shot within the burst window of t
    let lo = 0, hi = newTimes.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (Math.abs(newTimes[m] - t) <= BURST_WINDOW_MS) return true; if (newTimes[m] < t) lo = m + 1; else hi = m - 1; }
    return false;
  };
  for (const [i, a] of photos.entries()) {
    report(6, i, photos.length);
    const t = timeOf(a);
    if (!newShots.has(a.id) && (store.statusOf(a.id) !== null || !nearNew(t))) continue; // old: only unsuggested neighbours
    await perAsset(a, async () => {
      const hash = await hashOf(a);
      if (!lowDetail(hash)) shots.push({ id: a.id, t, hash }); // flat frames match anything
    }, 'burst');
  }
  const hashes = new Map(shots.map((x) => [x.id, x.hash]));
  // A shot where Immich found a face beats one where it found none: the first is scored on its sharpest face, the
  // other on the centre of the frame, and the two don't compare (a busy background outscores a sharp face; a face
  // Immich missed is usually blurred or turned away). Then fewest faces with closed eyes, then the sharpest. Eyes
  // count only when every shot has a reading (a failed check isn't "eyes open"); otherwise sharpness decides.
  const pickBest = async (members: Asset[]) => {
    const scores = new Map<string, { faced: boolean; closed: number | null; sharp: number }>();
    for (const a of members) {
      await perAsset(a, async () => { scores.set(a.id, { faced: !(await faceless(a)), closed: await closedOf(a), sharp: await bestOf(a) }); });
    }
    const byEyes = members.every((a) => scores.get(a.id)?.closed != null);
    const rank = (a: Asset) => { const s = scores.get(a.id); return [s?.faced ? 0 : 1, byEyes ? s!.closed! : 0, -(s?.sharp ?? 0)]; }; // lower wins
    return members.reduce((b, a) => {
      const x = rank(a), y = rank(b), i = x.findIndex((v, k) => v !== y[k]);
      return i >= 0 && x[i] < y[i] ? a : b;
    });
  };
  const found = burstGroups(shots, BURST_WINDOW_MS, burstDist);
  for (const [gi, ids] of found.entries()) {
    report(7, gi, found.length);
    const members = ids.map((id) => byId.get(id)!).filter((a) => !unusable(a));
    if (members.length < 2 || !members.some((a) => newShots.has(a.id))) continue;
    const best = await pickBest(members);
    const dist = Math.max(...ids.map((id) => hamming(hashes.get(ids[0])!, hashes.get(id)!))); // as grouped: from the first shot
    for (const a of members) {
      suggest(a, 'burst', DETAIL.burst, { score: dist, groupId: `burst:${members[0].id}`, best: a === best, inAlbum: !notInAlbum.has(a.id) });
    }
  }
  // Bursts already waiting are picked again with today's scoring, so a pick made by an older scorer never sticks.
  // Scores are saved, so after the first time this asks Immich only for face counts.
  const picks: [string, string][] = [];
  const waitingBursts = on(7) ? [...store.pendingBursts()] : [];
  for (const [gi, [groupId, ids]] of waitingBursts.entries()) {
    report(7, gi, waitingBursts.length);
    const members = ids.map((id) => byId.get(id)).filter((a): a is Asset => !!a && !a.isTrashed);
    if (members.length >= 2) picks.push([groupId, (await pickBest(members)).id]);
  }

  // Medium confidence below: no favorites, no album photos, no faces.
  // 6. Greeting cards / memes: smart search has no score, so require "not a camera photo".
  for (const [qi, q] of (on(8) ? MEME_QUERIES : []).entries()) {
    report(8, qi, MEME_QUERIES.length);
    for (const a of await immich.smartSearch(q, MEME_HITS_PER_QUERY)) {
      // Stills only: videos and Snapchat saves have no camera make either, and matched as memes (tuning sheets).
      if (seen(a) || a.exifInfo?.make || a.type !== 'IMAGE' || /^snapchat-/i.test(a.originalFileName)) continue;
      await perAsset(a, async () => { if (await faceless(a)) suggest(a, 'meme', DETAIL.meme); });
    }
  }

  // 7. Photos of documents, bills and notes: smart-search hits that are camera photos full of text, without faces.
  for (const [qi, q] of (on(9) ? DOC_QUERIES : []).entries()) {
    report(9, qi, DOC_QUERIES.length);
    for (const a of await immich.smartSearch(q, DOC_HITS_PER_QUERY)) {
      if (unusable(a) || store.isScannedFor(a.id, 'document') || a.type !== 'IMAGE' || isScreenshot(a) || !a.exifInfo?.make) continue;
      await perAsset(a, async () => {
        if (!(await faceless(a))) return;
        const text = await immich.ocrText(a.id);
        if (!text.length) return false; // not read yet: look again next run
        if (receiptKind(text)) return receiptCheck(a, false); // a ticket or receipt: wins, on its own timing
        if (isDocumentText(text)) suggest(a, 'document', DETAIL.document);
      }, 'document');
    }
  }

  // 8. Dark photos: nearly black stills outside albums, without faces. Checked once for every photo (its own record).
  const measured = new Map<string, Promise<Metrics>>();
  const measureOnce = (a: Asset) => { // a failed measurement is not kept: the retry measures again
    if (!measured.has(a.id)) measured.set(a.id, measure(a).catch((e) => { measured.delete(a.id); throw e; }));
    return measured.get(a.id)!;
  };
  for (const [i, a] of (on(10) ? all : []).entries()) {
    report(10, i, all.length);
    if (a.type !== 'IMAGE' || !notInAlbum.has(a.id) || unusable(a) || store.isScannedFor(a.id, 'dark_photo') || isScreenshot(a) || !slowOrUnknownShutter(a)) continue;
    await perAsset(a, async () => {
      if ((await measureOnce(a)).brightness < darkPhotoMax && await faceless(a)) suggest(a, 'dark_photo', DETAIL.dark_photo, { score: (await measureOnce(a)).brightness });
    }, 'dark_photo');
  }

  // 9. Accidental shots: smart-search hits (finger over the lens, floor, ceiling) whose frame has nothing in it.
  const accidentHits = new Set<string>();
  for (const [qi, q] of (on(11) ? ACCIDENT_QUERIES : []).entries()) {
    report(11, qi, ACCIDENT_QUERIES.length);
    for (const a of await immich.smartSearch(q, ACCIDENT_HITS_PER_QUERY)) {
      if (accidentHits.has(a.id) || a.type !== 'IMAGE' || !notInAlbum.has(a.id) || unusable(a) || store.isScannedFor(a.id, 'accidental') || isScreenshot(a)) continue;
      accidentHits.add(a.id);
      await perAsset(a, async () => {
        if (!(await faceless(a))) return;
        const hit = await accidentalOf(a);
        if (hit) suggest(a, 'accidental', DETAIL[`accidental_${hit.kind}`], { score: hit.score });
      }, 'accidental');
    }
  }

  // 10. Dark videos and blurry photos (centre sharpness, slow or unknown shutter), outside albums.
  for (const [i, a] of (on(12) ? all : []).entries()) {
    report(12, i, all.length);
    if (!leftover.has(a.id) || !notInAlbum.has(a.id) || seen(a) || skipped.has(a.id)) continue; // skipped: Immich failed on it this run
    leftover.delete(a.id);
    await perAsset(a, async () => {
      if (!(await faceless(a))) return;
      if (a.type === 'IMAGE' && !slowOrUnknownShutter(a)) return;
      const m = await measureOnce(a);
      if (a.type === 'VIDEO' && m.brightness < darkMax) { if (want('dark_video')) suggest(a, 'dark_video', DETAIL.dark_video, { score: m.brightness }); }
      else if (a.type === 'IMAGE' && m.brightness < darkPhotoMax) return; // a dark photo: the step above decides
      else if (a.type === 'IMAGE' && want('blurry') && m.sharpness < blurMax) suggest(a, 'blurry', DETAIL.blurry, { score: m.sharpness });
    });
    scanned.add(a.id);
  }
  // Whatever is left lives in an album: nothing medium-confidence applies to it.
  for (const id of leftover) scanned.add(id);
  // An Immich outage above throws before this point: nothing is written.

  report(STEPS.length);
  const chosen = o.uncapped ? candidates : mixed(candidates, o.cap);
  const chosenIds = new Set(chosen.map((c) => c.assetId));
  const notChosen = new Set(candidates.filter((c) => !chosenIds.has(c.assetId)).map((c) => c.assetId));
  // Candidates not chosen today stay unscanned (for every pass), so tomorrow's run finds them again.
  // Assets Immich failed on are left unrecorded too, so they are tried again.
  // A scan of chosen categories looked at photos only for those: it marks none as checked, so a full scan still does.
  const scannedIds = o.only ? [] : [...scanned].filter((id) => !notChosen.has(id) && !skipped.has(id));
  const passIds = passScans.filter((p) => !notChosen.has(p.assetId) && !skipped.has(p.assetId));
  const byReason: Record<string, number> = {};
  for (const c of chosen) byReason[c.reason] = (byReason[c.reason] ?? 0) + 1;
  if (o.dryRun) return { skippedBusy: false, candidates: chosen, added: 0, found: candidates.length, byReason };
  const added = store.commitRun(chosen, scannedIds, passIds, picks);

  // Learn from swipes: tighten a reason's cut-off when Smit keeps most of its suggestions.
  for (const [reason, { def, dir }] of Object.entries(LEARNABLE)) {
    const t = learnedThreshold(store.decisionsFor(reason), dir, th[reason] ?? def, def);
    if (t !== null) store.setThreshold(reason, t);
  }
  return { skippedBusy: false, candidates: chosen, added, found: candidates.length, byReason };
}
