import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Card } from '../../server/routes.ts';
import { fmtBytes, idsOf, idsOfEntry, initial, reduce } from '../../shared/queue.ts';
import { SwipeCard, type Verdict } from './SwipeCard.tsx';
import { Grid } from './Grid.tsx';
import { Recent } from './Recent.tsx';
import { burstOutcome, burstPlan, emptyCategory, isPick, missingAction, selectionFor, shotsOf, shownShot, toggleKeep } from '../../shared/burst.ts';
import { Progress } from './Progress.tsx';
import { Settings } from './Settings.tsx';
import type { Me } from './Gate.tsx';
import { GRID_REASONS, TITLE, summary, titleOf, why } from '../../shared/describe.ts';
import { Sheet } from './Sheet.tsx';
import { tick } from './haptics.ts';
import { entryHistory, tabFromSearch, tabNavigator, urlFor, type Tab } from './nav.ts';
import { withTransition } from './transition.ts';
import { NavBar } from './NavBar.tsx';
import { Snackbar } from './Snackbar.tsx';
import { Icon } from './Icon.tsx';
import { useScan } from './scan.ts';
import { ScanBar, ScanNow } from './ScanBar.tsx';
import { QUALITY_KEY } from './videoQuality.ts';
import { startsLight, warmLight } from '../../shared/videoQuality.ts';

type Stats = { pending: number; cards: number; deleted: number; kept: number; later: number; freedBytes: number };
type Category = { reason: string; cards: number };
const urlCategory = () => new URLSearchParams(location.search).get('c') ?? '';
type Reply = { status: number; body: any };

const STATUS_FOR = { delete: 'deleted', keep: 'kept', later: 'later' } as const;
const LEAVE_MS = 220;

const fmtDate = (iso: string) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(path: string, body?: object): Promise<Reply> {
  const r = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const reply = { status: r.status, body: await r.json().catch(() => ({})) };
  if (r.status === 502) throw new Error('Can’t reach Immich right now. Try again in a moment.');
  if (r.status >= 500 || r.status === 400 || r.status === 403 || r.status === 415) throw new Error(`Something went wrong (error ${r.status}).`);
  return reply;
}

function Key({ children }: { children: string }) {
  return <kbd className="key">{children}</kbd>;
}

export function App({ me }: { me: Me }) {
  const [st, dispatch] = useReducer(reduce, initial);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState<Verdict | null>(null);
  const [toast, setToast] = useState('');
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2200); return () => clearTimeout(t); }, [toast]);
  const lock = useRef(false); // synchronous guard: two key presses can't both start before React re-renders
  const [loaded, setLoaded] = useState(false);
  const [category, setCategory] = useState(urlCategory);
  const [categories, setCategories] = useState<Category[]>([]);
  const [view, setView] = useState<'review' | 'grid'>('review'); // inside the Review tab
  const [tab, setTab] = useState<Tab>(() => tabFromSearch(location.search));
  const [info, setInfo] = useState(false); // details sheet
  const scan = useScan((ok) => { if (ok) refresh(); });
  // Burst picks are remembered per card, so a new card never flashes the previous card's selection (B5).
  const [picked, setPicked] = useState<{ id: string; keep: Set<string> } | null>(null);
  const [shownPick, setShownPick] = useState<{ id: string; shot: string } | null>(null); // burst shot on screen
  const queuePath = (c: string) => `/api/queue?limit=12${c ? `&reason=${encodeURIComponent(c)}` : ''}`;

  const refreshStats = async () => {
    const [s, c] = await Promise.all([call('/api/stats'), call('/api/categories')]);
    setStats(s.body);
    setCategories(c.body.items);
  };
  const loading = useRef(0); // loads in flight: a top-up never doubles a category switch's load
  const refresh = useCallback(async (reset = false) => {
    if (!reset && loading.current) return;
    loading.current++;
    try {
      const [q] = await Promise.all([call(queuePath(category)), refreshStats()]);
      dispatch({ type: reset ? 'reset' : 'load', cards: q.body.items });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      loading.current--;
      setLoaded(true);
    }
  }, [category]);

  useEffect(() => { refresh(true); }, [refresh]); // a new category: its own queue (one fetch, no flash of the old one)
  // The next heavy video's light stream starts preparing once this card has been looked at for a moment (a quick run
  // of swipes doesn't start one per card), so it opens moving instead of ~3 s later.
  const next = st.cards[1];
  useEffect(() => {
    if (next?.type !== 'VIDEO' || !startsLight(next, localStorage.getItem(QUALITY_KEY))) return;
    const t = setTimeout(() => warmLight(next.assetId, location.href).catch(() => {}), 1500);
    return () => clearTimeout(t);
  }, [next?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Switching category: new queue, same undo history; remembered in the address (?c=).
  const choose = async (c: string) => {
    setCategory(c);
    setView('review');
    history.replaceState(history.state, '', urlFor(tabFromSearch(location.search), c)); // stay on the current tab
    if (c === category) refresh(true); // same chip again: reload (otherwise the category change reloads)
  };
  // Tabs: Review is the start destination. Other tabs sit one history entry above it, so Android's back gesture
  // returns to Review, then leaves the app — the way native bottom navigation behaves.
  const show = (t: Tab) => withTransition(() => flushSync(() => setTab(t)));
  const tabs = useRef<ReturnType<typeof tabNavigator> | null>(null);
  tabs.current ??= tabNavigator(history, show, tabFromSearch(location.search));
  const go = (t: Tab) => { if (t !== tab) tick(8); tabs.current!.go(t, urlCategory()); };
  useEffect(() => {
    const [first, ...rest] = entryHistory(location.search, history.state);
    if (first) history.replaceState(null, '', first);
    for (const u of rest) history.pushState({ tab: tabFromSearch(u.slice(1)) }, '', u);
    // Back also restores that entry's category (it may have changed while on another tab).
    const onPop = () => { tabs.current!.popped(tabFromSearch(location.search)); setCategory(urlCategory()); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => { document.querySelector('.chip.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [category, categories.length]);
  const gridAllowed = GRID_REASONS.has(category);
  useEffect(() => {
    if (category && loaded && !categories.some((c) => c.reason === category)) choose(''); // category emptied: back to All
  }, [categories]);
  // After a reload, Undo still reverses the last decision (the server remembers it).
  useEffect(() => {
    call('/api/last').then((r) => { if (r.body.last) dispatch({ type: 'restoreHistory', card: r.body.last }); }).catch(() => {});
  }, []);
  useEffect(() => { if (loaded && st.cards.length < 6) refresh(); }, [st.cards.length, loaded, refresh]);

  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
      await refreshStats();
    } catch (e) {
      setLeaving(null);
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  // `all`: Delete all on a burst or duplicate card, whatever is ticked.
  const decide = (action: Verdict, all = false) => run(async () => {
    const card = st.cards[0];
    if (!card) return;
    // Bursts and duplicates: Delete removes the unticked photos and keeps the ticked ones (none ticked: all go); Keep keeps them all.
    const burstBatch = isPick(card) && action !== 'later';
    const plan = burstPlan(card, all ? new Set<string>() : burstKeep);
    if (burstBatch && action === 'delete' && !plan.canDelete) throw new Error('Every photo is marked to keep. Tap one to delete it, or press Keep.');
    setLeaving(action); // the card flies off while the request runs
    const started = Date.now();
    let elsewhere = false, decidedAs: Card = card, note = '';
    if (burstBatch) {
      const body = action === 'delete' ? { deleteIds: plan.deleteIds, keepIds: plan.keepIds } : { deleteIds: [], keepIds: idsOf(card) };
      const r = await call('/api/decide-batch', body);
      if (r.status === 409) throw new Error(r.body.error ?? 'Nothing was changed.');
      const out = burstOutcome(card, body.deleteIds, r.body);
      if (out.decided) decidedAs = out.decided; else elsewhere = true;
      if (out.favouritesKept) note = `${out.favouritesKept} favourite${out.favouritesKept > 1 ? 's' : ''} kept`;
    } else for (const id of idsOf(card)) {
      const r = await call('/api/decide', { assetId: id, action });
      if (r.status === 409 && r.body.status !== STATUS_FOR[action]) elsewhere = true;
    }
    if (!reducedMotion()) await wait(Math.max(0, LEAVE_MS - (Date.now() - started)));
    setLeaving(null);
    if (elsewhere) {
      dispatch({ type: 'dropped', assetId: card.assetId });
      setError('This one was already decided on another device. Check Immich’s Trash if you need it back.');
    } else {
      if (decidedAs === card) dispatch({ type: 'decided', assetId: card.assetId });
      else { dispatch({ type: 'dropped', assetId: card.assetId }); dispatch({ type: 'batchDecided', cards: [decidedAs] }); } // undo only what was recorded
      setError('');
      tick();
      if (action === 'later') setToast('Back in 3 days');
      else if (note) setToast(note);
    }
  });

  const undo = () => run(async () => {
    const entry = st.history[st.history.length - 1];
    if (!entry) return;
    const ids = idsOfEntry(entry);
    const r = await call('/api/undo', { assetIds: ids });
    if (r.status === 409) {
      dispatch({ type: 'forget', entry }); // can't be undone any more: don't let it block earlier undos
      for (const id of ids) dispatch({ type: 'dropped', assetId: id });
      throw new Error('That one changed on another device, so it can’t be undone here.');
    }
    if (r.status === 410 && r.body.gone?.length === ids.length) {
      throw new Error('That item was already emptied from Immich’s Trash, so it can’t come back.');
    }
    dispatch({ type: 'undone', entry });
    setError('');
  });

  // A missing preview: another shot of a burst falls back to the main one; the card's own drops the card (B6).
  const dropMissing = useCallback((assetId: string) => {
    const c = st.cards[0];
    if (c && missingAction(c, assetId) === 'show-main') setShownPick({ id: c.assetId, shot: c.assetId });
    else dispatch({ type: 'dropped', assetId });
  }, [st.cards]);

  // Grid commit: marked → trash, unmarked → kept forever; one undo step.
  const commitGrid = (del: Card[], keep: Card[]) => run(async () => {
    const r = await call('/api/decide-batch', { deleteIds: del.flatMap(idsOf), keepIds: keep.flatMap(idsOf) });
    if (r.status === 409) throw new Error(r.body.error ?? 'Nothing was changed.');
    const recorded = new Set<string>([...r.body.deleted, ...r.body.kept]);
    for (const id of r.body.gone) dispatch({ type: 'dropped', assetId: id });
    const done = [...del, ...keep].filter((c) => recorded.has(c.assetId));
    if (done.length) dispatch({ type: 'batchDecided', cards: done }); // never an empty undo step
    tick();
    const favs = r.body.kept.filter((id: string) => del.some((c) => c.assetId === id)).length;
    setToast(favs ? `${r.body.deleted.length} deleted. ${favs} favourite${favs > 1 ? 's' : ''} kept.` : r.body.deleted.length ? `${r.body.deleted.length} deleted` : 'All kept');
    setView('review');
    dispatch({ type: 'reset', cards: (await call(queuePath(category))).body.items });
  });
  const closeView = useCallback(() => setView('review'), []);
  const toReview = useCallback(() => tabs.current!.go('review', urlCategory()), []);
  const restored = useCallback(() => { setToast('Restored'); refreshStats(); choose(category); }, [category]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (info) return; // the details sheet handles its own keys
      if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); undo(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (k === 'g' && gridAllowed && tab === 'review') { setView((v) => (v === 'grid' ? 'review' : 'grid')); return; }
      if (tab !== 'review' || view !== 'review') return; // grid, progress and deleted handle their own keys
      if (zoomed && (k === 'arrowleft' || k === 'arrowright' || k === 'd' || k === 'k' || k === 's')) return; // zoom must not decide
      if (k === 'arrowleft' || k === 'd') decide('delete');
      else if (k === 'arrowright' || k === 'k') decide('keep');
      else if (k === 's') decide('later');
      else if (k === 'z' || k === 'backspace') undo();
      else if (k === ' ') {
        const v = document.querySelector<HTMLVideoElement>('.card video');
        if (v) { e.preventDefault(); if (v.paused) v.play(); else v.pause(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const card = st.cards[0];
  useEffect(() => setInfo(false), [card?.assetId]);

  const pickCard = !!card && isPick(card);
  const burstKeep = card && pickCard ? selectionFor(card, picked) : new Set<string>();
  const shown = card && pickCard ? shownShot(card, shownPick) : null;
  const plan = card && pickCard ? burstPlan(card, burstKeep) : null;
  // Tapping a photo shows it; its circle (or the pill on the photo) switches it between Keep and Delete.
  const showShot = (id: string) => { if (card) setShownPick({ id: card.assetId, shot: id }); };
  const toggleShot = (id: string) => {
    if (!card) return;
    setPicked({ id: card.assetId, keep: toggleKeep(burstKeep, id) });
    tick(8);
  };
  const outOfCards = loaded && !error && !card;
  const caughtUp = outOfCards && emptyCategory(category, categories) === 'done';
  // Space freed by Delete: for bursts only the unticked shots go.
  const frees = card?.freesBytes ? (plan ? `about ${fmtBytes(card.freesBytes * plan.deleteIds.length / shotsOf(card).length)}` : fmtBytes(card.freesBytes)) : '';
  const upcoming = st.cards.slice(1, 9);
  const copies = card ? idsOf(card).length : 0;

  return (
    <div className="app">
      {tab === 'review' && categories.length > 0 && (
        <div className="topbar">
          <nav className="chips" aria-label="Categories">
            <button className={`chip${category === '' ? ' on' : ''}`} onClick={() => choose('')} aria-pressed={category === ''}>
              {category === '' && <Icon name="check" size={18} />}All
            </button>
            {categories.map((c) => (
              <button key={c.reason} className={`chip${category === c.reason ? ' on' : ''}`} onClick={() => choose(c.reason)} aria-pressed={category === c.reason}>
                {category === c.reason && <Icon name="check" size={18} />}{TITLE[c.reason] ?? c.reason} <span>{c.cards.toLocaleString('en-IN')}</span>
              </button>
            ))}
          </nav>
          {stats && <span className="left-count"><strong>{stats.cards.toLocaleString('en-IN')}</strong> left</span>}
          {gridAllowed && (
            <button className="icon-btn" onClick={() => setView(view === 'grid' ? 'review' : 'grid')} aria-pressed={view === 'grid'}
              aria-label={view === 'grid' ? 'Show one at a time (G)' : 'Show as grid (G)'} title={view === 'grid' ? 'One at a time (G)' : 'Grid (G)'}>
              <Icon name={view === 'grid' ? 'one' : 'grid'} />
            </button>
          )}
        </div>
      )}

      {tab === 'progress' && <Progress titleOf={(r) => TITLE[r] ?? r} onClose={toReview} />}
      {tab === 'settings' && <Settings me={me} titleOf={(r) => TITLE[r] ?? r} onClose={toReview} />}
      {tab === 'deleted' && <Recent titleOf={(r) => TITLE[r] ?? r} onRestored={restored} onClose={toReview} />}
      {tab === 'review' && view === 'grid' && <Grid reason={category} busy={busy} onCommit={commitGrid} onClose={closeView} />}

      {tab === 'review' && view === 'review' && <main className="layout">
        <section className="stage" aria-label="Current item">
          <Snackbar message={error || toast} error={!!error} onDismiss={() => { setError(''); setToast(''); }} />
          {card ? (
            <SwipeCard key={card.assetId} card={card} showId={shown ?? undefined} leaving={leaving} onSwipe={decide} onMissing={dropMissing} onZoomChange={setZoomed}
              pick={shown && plan ? { keep: burstKeep.has(shown), onToggle: () => toggleShot(shown) } : undefined} />
          ) : caughtUp && (
            <div className="empty">
              <span className="empty-icon"><Icon name="check" size={40} /></span>
              <p className="empty-title">All caught up</p>
              <p>New suggestions arrive every day.</p>
              <ScanNow scan={scan} />
              <ScanBar progress={scan.progress} />
              {scan.note && <p role="status">{scan.note}</p>}
            </div>
          )}
        </section>

        <aside className="panel">
          {card && (
            <div className="details">
              <div className="summary-row">
                <div className="summary">
                  <h2>{summary(card)}</h2>
                  {card.date && <span className="date">{new Date(card.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
                </div>
                <button className="icon-btn" aria-label="Details" title="Details" onClick={() => setInfo(true)}><Icon name="info" /></button>
              </div>
              <div className="details-full">
                <p className="why">{why(card.reason, copies + (card.keep?.length ?? 0), card)}</p>
                <p className="meta">
                  {card.camera && <span>{card.camera}</span>}
                  {card.place && <span>{card.place}</span>}
                </p>
                {frees ? <p className="frees">Deleting frees {frees}</p> : null}
              </div>
              {plan && (
                <div className="copies">
                  <div className="copies-row burst-row">
                    {shotsOf(card).map((id) => {
                      const keep = burstKeep.has(id);
                      return (
                        <div key={id} className={`shot ${keep ? 'shot-keep' : 'shot-del'}${id === shown ? ' shot-on' : ''}`}>
                          <button className="shot-img" aria-current={id === shown} aria-label={id === shown ? 'On screen' : 'Show this photo'} onClick={() => showShot(id)}>
                            <img src={`/media/${id}/thumb`} alt="" />
                            {id === card.best && <span className="shot-best">Sharpest</span>}
                            {card.reason !== 'burst' && card.keep?.includes(id) && <span className="shot-best">Best</span>}
                          </button>
                          <button className="shot-badge" role="checkbox" aria-checked={keep} aria-label={keep ? 'Keeping. Switch to delete' : 'Deleting. Switch to keep'}
                            onClick={() => toggleShot(id)}><Icon name={keep ? 'check' : 'delete'} size={14} /></button>
                        </div>
                      );
                    })}
                  </div>
                  <p className="copies-label">{plan.keepIds.length === 0 && !card.keptShots?.length
                    ? `Delete removes all ${plan.deleteIds.length}.` : `Delete removes ${plan.deleteIds.length}, keeps ${plan.keepIds.length}.${card.keptShots?.length ? ` ${card.keptShots.length} shot${card.keptShots.length > 1 ? 's' : ''} kept earlier stay${card.keptShots.length > 1 ? '' : 's'}.` : ' Keep keeps all.'}`}
                    {' '}Tap a photo to see it, its circle to keep or delete it.
                    {plan.keepIds.length > 0 && <button className="copies-delete-all" onClick={() => decide('delete', true)} disabled={busy}>Delete all</button>}</p>
                </div>
              )}
            </div>
          )}
          {card && (
            <Sheet open={info} title={titleOf(card)} onClose={() => setInfo(false)}>
              <p className="why">{why(card.reason, copies + (card.keep?.length ?? 0), card)}</p>
              <dl className="facts">
                {card.date && <><dt>Taken</dt><dd>{fmtDate(card.date)}</dd></>}
                {card.sizeBytes ? <><dt>Size</dt><dd>{fmtBytes(card.sizeBytes)}</dd></> : null}
                {frees ? <><dt>Deleting frees</dt><dd>{frees}</dd></> : null}
                {card.camera && <><dt>Camera</dt><dd>{card.camera}</dd></>}
                {card.place && <><dt>Place</dt><dd>{card.place}</dd></>}
              </dl>
            </Sheet>
          )}

          <div className="controls">
          <div className="actions">
            <button className="act act-delete" onClick={() => decide('delete')} disabled={!card || busy || (plan !== null && !plan.canDelete)}>
              <Icon name="delete" /><span>Delete</span><span className="keys"><Key>←</Key><Key>D</Key></span>
            </button>
            <button className="act act-undo act-round" onClick={undo} disabled={!st.history.length || busy} aria-label="Undo last decision" title="Undo (Z)">
              <Icon name="undo" />
            </button>
            <button className="act act-keep" onClick={() => decide('keep')} disabled={!card || busy}>
              <Icon name="check" /><span>Keep</span><span className="keys"><Key>→</Key><Key>K</Key></span>
            </button>
          </div>
          <p className="hint">Swipe the photo left to delete, right to keep. Deleted items wait 30 days in Immich’s Trash.</p>
          </div>
        </aside>
      </main>}

      {tab !== 'review' || view !== 'review' ? <Snackbar message={error || toast} error={!!error} raised={tab === 'review' && view === 'grid'} onDismiss={() => { setError(''); setToast(''); }} /> : null}
      <NavBar tab={tab} onTab={go} />

      {tab === 'review' && view === 'review' && upcoming.length > 0 && (
        <nav className="strip" aria-label="Up next">
          {upcoming.map((c) => (
            <img key={c.assetId} src={`/media/${c.assetId}/thumb`} alt="" loading="lazy" />
          ))}
        </nav>
      )}
      {/* the next card's still (a video's poster too), so it never opens blank */}
      {st.cards[1] && <img className="preload" src={`/media/${st.cards[1].assetId}/preview`} alt="" />}
    </div>
  );
}
