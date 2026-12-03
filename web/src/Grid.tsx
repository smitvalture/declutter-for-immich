import { useEffect, useRef, useState } from 'react';
import type { Card } from '../../server/routes.ts';
import { GRID_MAX, gridLabel } from '../../shared/describe.ts';
import { tick } from './haptics.ts';
import { Icon } from './Icon.tsx';

const LONG_PRESS_MS = 450;

/** Grid review: every tile starts marked for delete; tapping marks it keep. Unmarked = kept forever. */
export function Grid({ reason, busy, onCommit, onClose }: {
  reason: string; busy: boolean;
  onCommit: (deleteCards: Card[], keepCards: Card[]) => void; onClose: () => void;
}) {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [peek, setPeek] = useState<Card | null>(null);
  const press = useRef<{ id: string; timer: number } | null>(null);
  const longPressed = useRef(false);

  useEffect(() => {
    fetch(`/api/queue?reason=${encodeURIComponent(reason)}&limit=${GRID_MAX}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((b) => { setCards(b.items); setKeep(new Set()); setFailed(false); }).catch(() => setFailed(true));
  }, [reason]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (peek) setPeek(null); else onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [peek, onClose]);

  if (failed) return <div className="notice" role="alert">Can’t load these right now. Check that Immich is running, then try again.</div>;
  if (!cards) return <p className="grid-empty">Loading…</p>;
  if (!cards.length) return <p className="grid-empty">Nothing to review here.</p>;

  const toggle = (id: string) => { tick(8); setKeep((k) => { const n = new Set(k); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const down = (c: Card) => {
    longPressed.current = false;
    press.current = { id: c.assetId, timer: window.setTimeout(() => { longPressed.current = true; setPeek(c); }, LONG_PRESS_MS) };
  };
  const up = (c: Card) => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    if (!longPressed.current) toggle(c.assetId);
  };
  const del = cards.filter((c) => !keep.has(c.assetId));
  const kept = cards.filter((c) => keep.has(c.assetId));
  const frees = del.reduce((n, c) => n + (c.freesBytes ?? c.sizeBytes ?? 0), 0);

  return (
    <div className="grid-view">
      <p className="grid-help">Everything is marked to delete. Tap the ones to keep; hold to look closer. The ones you keep won’t be suggested again.</p>
      <div className="grid-tiles">
        {cards.map((c) => (
          <button key={c.assetId} className={`tile${keep.has(c.assetId) ? ' tile-keep' : ''}`}
            aria-pressed={keep.has(c.assetId)} aria-label={keep.has(c.assetId) ? 'Kept, tap to delete' : 'Marked to delete, tap to keep'}
            onPointerDown={() => down(c)} onPointerUp={() => up(c)} onPointerLeave={() => press.current && clearTimeout(press.current.timer)}
            onContextMenu={(e) => e.preventDefault()}>
            <img src={`/media/${c.assetId}/thumb`} alt="" draggable={false} loading="lazy" />
            <span className="tile-badge"><Icon name={keep.has(c.assetId) ? 'check' : 'close'} size={16} /></span>
          </button>
        ))}
      </div>
      <button className={`act grid-fab ${del.length ? 'act-delete' : 'act-keep'}`} disabled={busy} onClick={() => onCommit(del, kept)}>
        <Icon name={del.length ? 'delete' : 'check'} />{gridLabel(del.length, frees)}
      </button>
      {peek && (
        <div className="peek" role="dialog" aria-label="Closer look" onClick={() => setPeek(null)}>
          <button className="icon-btn peek-close" aria-label="Close" onClick={() => setPeek(null)}><Icon name="close" /></button>
          <img src={`/media/${peek.assetId}/preview`} alt="" />
        </div>
      )}
    </div>
  );
}
