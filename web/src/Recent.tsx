import { useEffect, useState } from 'react';
import { fmtBytes } from '../../shared/queue.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';
import { Snackbar } from './Snackbar.tsx';

type Item = { assetId: string; reason: string; at: string; sizeBytes: number; inTrash: boolean; inLibrary?: boolean };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The last 50 deletions, newest first, each restorable while Immich still has it in its trash, or emptied from it for good. */
export function Recent({ titleOf, onRestored, onClose }: {
  titleOf: (reason: string) => string; onRestored: () => void; onClose: () => void;
}) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState('');

  const load = () => fetch('/api/recent').then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((b) => setItems(b.items)).catch(() => setError('Can’t load the list right now.'));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(''), 4000); return () => clearTimeout(t); }, [done]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const restore = async (it: Item) => {
    setWorking(it.assetId);
    try {
      const r = await fetch('/api/undo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assetIds: [it.assetId] }) });
      if (r.ok) { setItems((xs) => xs!.filter((x) => x.assetId !== it.assetId)); onRestored(); setError(''); }
      else if (r.status === 410) setItems((xs) => xs!.map((x) => (x.assetId === it.assetId ? { ...x, inTrash: false } : x)));
      else setError(r.status === 502 ? 'Can’t reach Immich right now.' : 'That one can’t be restored here.');
    } finally {
      setWorking(null);
    }
  };

  // Empty bin: what this list shows as restorable, nothing the person trashed in Immich themselves.
  const binned = (items ?? []).filter((x) => x.inTrash);
  const binBytes = binned.reduce((n, x) => n + x.sizeBytes, 0);
  const emptyBin = async () => {
    setConfirm(false); setWorking('bin');
    try {
      const r = await fetch('/api/deleted/purge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assetIds: binned.map((x) => x.assetId) }) });
      if (r.ok) { setDone(`${(await r.json()).purged.length} deleted for good`); setError(''); }
      else setError(r.status === 502 ? 'Can’t reach Immich right now.' : 'Couldn’t empty the bin.');
    } finally {
      setWorking(null); load();
    }
  };
  const count = `${binned.length} item${binned.length === 1 ? '' : 's'}`;

  return (
    <section className="recent" aria-label="Recently deleted">
      <header className="appbar"><h2>Recently deleted</h2></header>
      <p className="screen-help">Restoring puts the item back in your library and back in the review queue.</p>
      {binned.length > 0 && <button className="text-btn text-danger" disabled={working === 'bin'} onClick={() => setConfirm(true)}
        aria-label={`Empty bin: delete ${count} for good, ${fmtBytes(binBytes)}`}>
        <Icon name="delete" size={20} />{working === 'bin' ? 'Emptying…' : `Empty bin · ${fmtBytes(binBytes)}…`}</button>}
      <Snackbar message={error} error onDismiss={() => setError('')} />
      <Snackbar message={done} error={false} onDismiss={() => setDone('')} />
      <Sheet open={confirm} title={`Delete ${count} for good?`} onClose={() => setConfirm(false)}>
        <p className="why">This frees {fmtBytes(binBytes)} in Immich now instead of when its trash empties. They can’t be restored afterwards. It can’t be undone.</p>
        <div className="sheet-actions">
          <button className="text-btn" onClick={() => setConfirm(false)}>Cancel</button>
          <button className="act act-delete act-small" onClick={emptyBin}><Icon name="delete" size={20} />Empty bin</button>
        </div>
      </Sheet>
      {!items ? <p className="grid-empty">Loading…</p> : !items.length ? <p className="grid-empty">Nothing deleted yet.</p> : (
        <ul className="recent-list">
          {items.map((it) => (
            <li key={it.assetId}>
              <img src={`/media/${it.assetId}/thumb`} alt="" loading="lazy" />
              <div className="recent-meta">
                <strong>{titleOf(it.reason)}</strong>
                <span>{when(it.at)} · {fmtBytes(it.sizeBytes)}</span>
              </div>
              {it.inTrash
                ? <button className="text-btn" disabled={working === it.assetId} onClick={() => restore(it)}><Icon name="restore" size={20} />Restore</button>
                : <span className="purged">{it.inLibrary ? 'Back in your library' : 'Gone from Immich’s trash'}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
