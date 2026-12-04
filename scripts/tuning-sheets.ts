// Tuning sheets for project B: a dry, uncapped scan (writes nothing to the review queue), then an HTML page per
// run showing samples of what each rule would flag, labelled with scores, so the cut-offs can be judged by eye.
// Run inside the container: node scripts/tuning-sheets.ts [/data/tuning]. Exit 2 = Immich still busy.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, readApiKey } from '../server/config.ts';
import { openStore, type NewSuggestion } from '../server/db.ts';
import { BIG_VIDEO_MIN, BURST_MAX_DIST, runFlagging } from '../server/flagger.ts';
import { createImmich } from '../server/immich.ts';
import { startEyes } from '../server/eyes.ts';
import { makeSender, message, vapidKeys } from '../server/push.ts';
import { BLUR_MAX } from '../server/detect.ts';
import { fmtBytes } from '../shared/queue.ts';

/** n items spread evenly over a sorted list (ends included), so samples cover the whole score range. */
export function spread<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  return Array.from({ length: n }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (n - 1))]);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const label: Record<string, (c: NewSuggestion, closed?: number | null) => string> = {
  blurry: (c) => `sharpness ${c.score.toFixed(2)}`,
  burst: (c, closed) => `${c.best ? 'KEEP · ' : ''}${closed != null ? `closed ${closed} · ` : ''}${c.inAlbum ? 'in album · ' : ''}distance ${c.score}`,
  big_video: (c) => fmtBytes(c.sizeBytes),
  dark_video: (c) => `brightness ${c.score.toFixed(1)}`,
  accidental: (c) => `${c.detail} · ${c.score.toFixed(2)}`,
};

async function main() {
  const out = process.argv[2] ?? '/data/tuning';
  const cfg = loadConfig();
  const store = openStore(cfg.dbPath);
  const immich = createImmich({ baseUrl: cfg.immichUrl, apiKey: readApiKey(process.env, cfg.apiKeyFile) });
  const started = Date.now();
  const eyes = startEyes();
  const r = await runFlagging({ store, immich, cap: cfg.dailyCap, today: 'tuning', uncapped: true, dryRun: true, eyes }).finally(() => eyes.stop());
  if (r.skippedBusy) { console.log('Immich is still busy'); process.exit(2); }

  mkdirSync(join(out, 'img'), { recursive: true });
  const byReason = new Map<string, NewSuggestion[]>();
  for (const c of r.candidates) byReason.set(c.reason, [...(byReason.get(c.reason) ?? []), c]);
  const cards = (list: NewSuggestion[]) => new Set(list.map((c) => c.groupId ?? c.assetId)).size;
  const thumb = async (id: string) => {
    try { writeFileSync(join(out, 'img', `${id}.jpg`), Buffer.from(await (await immich.media(id, 'thumb')).arrayBuffer())); } catch {}
    return `img/${encodeURIComponent(id)}.jpg`;
  };
  const tile = async (c: NewSuggestion) =>
    `<figure><img src="${await thumb(c.assetId)}" loading="lazy"><figcaption>${esc(label[c.reason]?.(c, store.shotScore(c.assetId)?.closed) ?? c.reason)}<br>${esc((c.takenAt ?? '').slice(0, 10))}</figcaption></figure>`;

  let html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Declutter tuning sheets</title>
<style>body{font:15px system-ui;background:#2b2c30;color:#eceae6;margin:20px}h2{margin-top:32px}p{color:#a6a6ac}
.grid{display:flex;flex-wrap:wrap;gap:8px}.row{display:flex;gap:8px;margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid #4a4b52}
figure{margin:0;width:160px}img{width:160px;height:160px;object-fit:cover;border-radius:6px;background:#36373c}figcaption{font-size:12px;color:#a6a6ac}</style>
<h1>Declutter tuning sheets</h1><p>Trial scan of the whole library on ${new Date().toISOString().slice(0, 16)} UTC (${Math.round((Date.now() - started) / 60000)} min). Nothing was added to the review queue.</p>
<p>Cards per category: ${[...byReason].map(([k, v]) => `${esc(k)} ${cards(v)}`).join(', ') || 'none'}.</p>
<p>Defaults: blurry below ${BLUR_MAX}, burst distance ≤ ${BURST_MAX_DIST}, big video ≥ ${fmtBytes(BIG_VIDEO_MIN)}.</p>`;

  for (const reason of ['blurry', 'burst', 'old_receipt', 'accidental', 'document', 'big_video', 'dark_video', 'meme', 'screenshot', 'whatsapp', 'short_video', 'duplicate']) {
    const list = byReason.get(reason);
    if (!list?.length) continue;
    html += `<h2>${esc(reason)}: ${cards(list)} cards</h2>`;
    if (reason === 'burst') {
      // Whole groups, from the most alike to the least (the edge of the cut-off is at the end).
      const byGroup = new Map<string, NewSuggestion[]>();
      for (const c of list) byGroup.set(c.groupId!, [...(byGroup.get(c.groupId!) ?? []), c]);
      const groups = [...byGroup.values()].sort((a, b) => a[0].score - b[0].score);
      html += '<p>One row per burst. The last rows are the least alike: are they still the same moment?</p>';
      for (const g of spread(groups, 16)) html += `<div class="row">${(await Promise.all(g.slice(0, 8).map(tile))).join('')}</div>`;
    } else {
      // Sorted by score: for blurry, the last tiles are the borderline ones (closest to the cut-off).
      const sorted = [...list].sort((a, b) => a.score - b.score || b.sizeBytes - a.sizeBytes);
      html += `<p>${sorted.length > 40 ? `40 of ${sorted.length}, spread across the score range, ` : ''}lowest score first.</p>`;
      html += `<div class="grid">${(await Promise.all(spread(sorted, 40).map(tile))).join('')}</div>`;
    }
  }
  writeFileSync(join(out, 'index.html'), html);
  console.log(`tuning sheets written to ${out}:`, [...byReason].map(([k, v]) => `${k}=${cards(v)}`).join(' '));

  const send = makeSender(vapidKeys(store));
  for (const s of store.subs()) await send(s, message('Immich has finished. The tuning sheets are ready: ask Claude to go through them.')).catch(() => {});
}

if (import.meta.main) await main();
