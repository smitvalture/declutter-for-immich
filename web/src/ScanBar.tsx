import { useState } from 'react';
import type { ScanProgress } from '../../server/flagger.ts';
import { SCAN_CHOICE_KEY, type useScan } from './scan.ts';
import { checklist, onlyFor, scanShare, SCAN_GROUPS } from '../../shared/scan.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

const savedChoice = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(SCAN_CHOICE_KEY) ?? 'null'); if (Array.isArray(v) && v.length) return v; } catch {}
  return SCAN_GROUPS.map((g) => g.key);
};

/** Scan now: pick what to look for (remembered), then watch it run. */
export function ScanNow({ scan, before }: { scan: ReturnType<typeof useScan>; before?: () => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(savedChoice);
  const [rescore, setRescore] = useState(false); // one-off: off again next time
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const go = () => {
    localStorage.setItem(SCAN_CHOICE_KEY, JSON.stringify(picked));
    setOpen(false); before?.(); scan.start(onlyFor(picked), rescore && picked.includes('bursts')); setRescore(false);
  };
  return (
    <>
      <button className="act act-tonal act-small" disabled={scan.scanning} onClick={() => setOpen(true)}>
        <Icon name="scan" size={20} />{scan.scanning ? 'Scanning…' : 'Scan now'}
      </button>
      <Sheet open={open} title="What to look for" onClose={() => setOpen(false)}>
        <div className="scan-choose">
          <button type="button" className="scan-all" onClick={() => setPicked(picked.length === SCAN_GROUPS.length ? [] : SCAN_GROUPS.map((g) => g.key))}>
            {picked.length === SCAN_GROUPS.length ? 'Clear all' : 'Select all'}
          </button>
          {SCAN_GROUPS.map((g) => (
            <label key={g.key} className="scan-pick">
              <input type="checkbox" checked={picked.includes(g.key)} onChange={() => toggle(g.key)} />{g.label}
            </label>
          ))}
          {picked.includes('bursts') && (
            <label className="scan-pick scan-rescore">
              <input type="checkbox" checked={rescore} onChange={() => setRescore(!rescore)} />
              <span>Score bursts again<small>Slower. Only needed if you edited photos in Immich.</small></span>
            </label>
          )}
          <button className="act act-keep" disabled={!picked.length} onClick={go}><Icon name="scan" size={20} />
            {picked.length === SCAN_GROUPS.length ? 'Scan everything' : `Scan ${picked.length} ${picked.length === 1 ? 'category' : 'categories'}`}</button>
        </div>
      </Sheet>
    </>
  );
}

/** The running scan: a bar, and every step ticked off as it goes (the current one with its count). */
export function ScanBar({ progress }: { progress: ScanProgress | null }) {
  if (!progress) return null;
  return (
    <div className="scanbar" role="status" aria-label={`Scanning, step ${progress.step} of ${progress.steps}: ${progress.label}`}>
      <progress max={1} value={scanShare(progress)} aria-hidden="true" />
      <ol className="scanlist">
        {checklist(progress).map((s) => (
          <li key={s.label} className={`scan-${s.state}`}>
            <span className="scan-mark" aria-hidden="true">{s.state === 'done' ? <Icon name="check" size={16} /> : null}</span>
            <span>{s.label}</span>
            {s.state === 'now' && progress.total > 0 && (
              <span className="scan-count">{progress.done.toLocaleString('en-IN')} of {progress.total.toLocaleString('en-IN')}</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
