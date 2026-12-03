import { useEffect, useRef, useState } from 'react';
import { scanText } from '../../shared/scan.ts';
import type { ScanProgress } from '../../server/flagger.ts';

export const SCAN_CHOICE_KEY = 'declutter-scan-choice'; // the chooser's last ticks

/**
 * Scan now, with live progress: polls the server once a second while a scan runs — also one already running
 * (the daily scan) when the page opens. `onDone` runs after a scan this page started finishes.
 */
export function useScan(onDone?: (ok: boolean) => void) {
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const watching = useRef(false), asking = useRef(false); // seen a scan running / this page's own scan request is open

  const poll = async () => {
    clearTimeout(timer.current);
    try {
      const s = await (await fetch('/api/scan')).json();
      setProgress(s.running);
      if (s.running) { watching.current = true; timer.current = setTimeout(poll, 1000); }
      else if (watching.current && s.last && !asking.current) { // a scan seen running (e.g. after a reload) just ended
        watching.current = false;
        setNote(s.last.error ? 'The scan stopped. Try again later.' : scanText(200, s.last));
        onDone?.(!s.last.error);
      }
    } catch { timer.current = setTimeout(poll, 3000); }
  };
  useEffect(() => { poll(); return () => clearTimeout(timer.current); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (only?: string[], rescore = false) => {
    setStarting(true); setNote(''); asking.current = true; watching.current = false;
    timer.current = setTimeout(poll, 300);
    try {
      const r = await fetch('/api/flag-now', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(only && { only }), ...(rescore && { rescore }) }) });
      setNote(scanText(r.status, await r.json().catch(() => ({}))));
      onDone?.(r.ok);
    } catch { setNote('Can’t reach Declutter right now.'); } finally {
      setStarting(false); asking.current = false; watching.current = false; clearTimeout(timer.current); setProgress(null);
    }
  };
  return { scanning: starting || !!progress, progress, note, setNote, start };
}
