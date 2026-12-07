// The words on each "year in photos" page. Dates come from fixed English names, never the phone's locale.
import type { WrappedPage } from '../server/wrapped.ts';
import { fmtBytes } from './queue.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const n = (x: number) => x.toLocaleString('en-IN');
const items = (x: number) => `${n(x)} photos and videos`;
/** 'YYYY-MM-DD' → 'Sun 17 May'. */
function shortDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1].slice(0, 3)}`;
}
function clock(seconds: number): string {
  const s = Math.floor(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), pad = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export function pageText(p: WrappedPage, year: number): { big: string; label: string; lines: string[] } {
  switch (p.kind) {
    case 'year': return { big: n(p.total), label: `photos and videos in ${year}`, lines: [`${n(p.videos)} videos · ${fmtBytes(p.bytes)}`] };
    case 'month': return { big: MONTHS[Number(p.month.slice(5, 7)) - 1], label: `your biggest month · ${items(p.count)}`, lines: [] };
    case 'day': return { big: shortDate(p.date), label: `your busiest day · ${items(p.count)}`, lines: [] };
    case 'places': return { big: `${n(p.places)} places`, label: 'where you went',
      lines: [...p.top.map((t) => `${t.name} · ${n(t.count)}`), `from the ${n(p.located)} photos with a location`] };
    case 'cameras': return { big: p.top[0].name, label: 'your most-used camera', lines: p.top.map((t) => `${t.name} · ${Math.round(t.share * 100)}%`) };
    case 'video': return { big: clock(p.seconds), label: `your longest video · ${shortDate(p.date)}`, lines: [] };
    case 'cleanup': return p.deleted
      ? { big: fmtBytes(p.freedBytes), label: `freed with Declutter in ${year}`,
        lines: [`${n(p.deleted)} deleted${p.waiting ? ` · ${n(p.waiting)} cards still waiting` : ''}`] }
      : { big: `${n(p.waiting)} cards`, label: 'waiting for you in Declutter', lines: [] };
  }
}
