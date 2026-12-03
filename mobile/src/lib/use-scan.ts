import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { ScanProgress } from '../../../server/flagger.ts';
import { scanText } from '../../../shared/scan.ts';
import { ApiError } from './api-core';
import { useSession } from './session';

const SCAN_WAIT_MS = 60 * 60 * 1000; // Scan now answers when the scan ends; a full scan can take many minutes

/**
 * Scan now with live progress, as the web app does: polls /api/scan once a second while a scan runs — also one
 * already running (the daily scan) when the screen opens; quiet while the app is in the background.
 * `onDone` runs after a scan finishes (true when it worked).
 */
export function useScan(onDone?: (ok: boolean) => void) {
  const { api } = useSession();
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const watching = useRef(false), asking = useRef(false); // seen a scan running / this screen's own request is open
  const mounted = useRef(true);
  const startedAt = useRef(0); // this screen's own Scan now: only a result finished after it counts as its result

  /** Asks once how scanning stands (and keeps asking every second while a scan runs): running, just ended, or neither. */
  const poll = async (): Promise<'running' | 'ended' | 'none'> => {
    clearTimeout(timer.current);
    if (!api || !mounted.current || AppState.currentState !== 'active') return 'none';
    try {
      const s = await api.get<{ running: ScanProgress | null; last: { added: number; skippedBusy: boolean; finishedAt: string; error?: string } | null }>('/api/scan');
      setProgress(s.running);
      if (!mounted.current) return 'none';
      if (s.running) { watching.current = true; timer.current = setTimeout(poll, 1000); }
      else if (watching.current && s.last && !asking.current && Date.parse(s.last.finishedAt) >= startedAt.current) { // a scan seen running just ended
        watching.current = false;
        setNote(s.last.error ? 'The scan stopped. Try again later.' : scanText(200, s.last));
        onDone?.(!s.last.error);
        return 'ended';
      }
      return s.running ? 'running' : 'none';
    } catch { if (mounted.current) timer.current = setTimeout(poll, 3000); return 'none'; }
  };
  useEffect(() => {
    mounted.current = true;
    poll();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') poll(); else clearTimeout(timer.current); });
    return () => { mounted.current = false; sub.remove(); clearTimeout(timer.current); };
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (only?: string[], rescore = false) => {
    if (!api) return;
    setStarting(true); setNote(''); asking.current = true; watching.current = false; startedAt.current = Date.now() - 1000;
    timer.current = setTimeout(poll, 300);
    try {
      const r = await api.post<{ skippedBusy?: boolean; added?: number }>('/api/flag-now', { ...(only && { only }), ...(rescore && { rescore }) }, { timeoutMs: SCAN_WAIT_MS });
      setNote(scanText(200, r));
      onDone?.(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        // The long request gave up (the phone slept, the network blinked) but the scan may still be running: go back to
        // watching it; the poll reports how it ended. Only if nothing is running does the error show.
        setStarting(false); asking.current = false; watching.current = true;
        if ((await poll()) === 'none' && mounted.current) setNote('Can’t reach Declutter right now.'); // neither running nor finished: it never started
        return;
      }
      setNote(e instanceof ApiError && e.status === 409 ? scanText(409, {}) : scanText(500, {}));
    }
    setStarting(false); asking.current = false; watching.current = false; clearTimeout(timer.current); setProgress(null);
  };
  return { scanning: starting || !!progress, progress, note, start };
}
export type Scan = ReturnType<typeof useScan>;
