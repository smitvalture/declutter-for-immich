import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';

import type { Card } from '../../../server/routes.ts';
import { burstPlan, emptyCategory, isPick, missingAction, selectionFor, shownShot, toggleKeep } from '../../../shared/burst.ts';
import { initial, reduce } from '../../../shared/queue.ts';
import { ApiError } from './api-core';
import { prefs } from './prefs';
import { commitGrid, decideCard, MESSAGES, oneAtATime, preloadUris, queuePath, undoEntry, videoPreload, type Verdict } from './review-core';
import { dropPrepared, prepareVideo } from './video-preload';
import { useSession } from './session';
import { showStats } from './widget';

export type Stats = { pending: number; cards: number; deleted: number; kept: number; later: number; freedBytes: number };
export type Category = { reason: string; cards: number };

// Something changed the queue from another tab (a restore): Review reloads when it is next shown.
let queueChanged = false;
export const markQueueChanged = () => { queueChanged = true; };

const LEAVE_MS = 220; // the card flies off while the request runs, for at least this long
const TOAST_MS = 2200;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

/** Everything the Review tab shows and does: the queue, counts, the category, decisions, undo, pick cards, toasts. */
export function useReview() {
  const { api, server, token } = useSession();
  const headers = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const qc = useQueryClient();
  const stats = useQuery({ queryKey: ['stats'], queryFn: () => api!.get<Stats>('/api/stats'), enabled: !!api });
  const categories = useQuery({ queryKey: ['categories'], enabled: !!api,
    queryFn: () => api!.get<{ items: Category[] }>('/api/categories').then((r) => r.items) });
  const counted = () => Promise.all([qc.invalidateQueries({ queryKey: ['stats'] }), qc.invalidateQueries({ queryKey: ['categories'] })]);

  const [st, dispatch] = useReducer(reduce, initial);
  const [category, setCategory] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState<Verdict | null>(null);
  // Pick cards remember their selection per card, so a new card never flashes the previous one's marks.
  const [picked, setPicked] = useState<{ id: string; keep: Set<string> } | null>(null);
  const [shownPick, setShownPick] = useState<{ id: string; shot: string } | null>(null);
  const reducedMotion = useReducedMotion();
  const gate = useRef(oneAtATime()).current;
  const acting = useRef(false); // a decision or undo is running (read synchronously by the swipe card)
  const loading = useRef(0); // loads in flight: a top-up never doubles a category switch's load

  const load = useCallback(async (reset: boolean) => {
    if (!api || (!reset && loading.current)) return;
    loading.current++;
    try {
      const q = await api.get<{ items: Card[] }>(queuePath(category));
      dispatch({ type: reset ? 'reset' : 'load', cards: q.items });
      setError('');
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) setError(message(e)); // 401: the session signs out
    } finally {
      loading.current--;
      setLoaded(true);
    }
  }, [api, category]);

  useEffect(() => { if (stats.data) showStats(stats.data); }, [stats.data]); // the home-screen widget's numbers
  // A new category: its own queue (one fetch, no flash of the old one). Fewer than 6 left: top up.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load sets state only after its request answers
  useEffect(() => { load(true); }, [load]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- as above
  useEffect(() => { if (loaded && st.cards.length < 6) load(false); }, [st.cards.length, loaded, load]);
  // After a relaunch, Undo still reverses the last decision (the server remembers it).
  useEffect(() => {
    api?.get<{ last: Card | null }>('/api/last').then((r) => { if (r.last) dispatch({ type: 'restoreHistory', card: r.last }); }).catch(() => {});
  }, [api]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), TOAST_MS); return () => clearTimeout(t); }, [toast]);

  useFocusEffect(useCallback(() => {
    if (!queueChanged) return;
    queueChanged = false;
    load(true); counted();
  }, [load])); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = useCallback((c: string) => { setCategory(c); if (c === category) load(true); }, [category, load]);
  // The chosen category emptied: back to All.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the server's counts, once per emptied category
    if (category && loaded && categories.data && !categories.data.some((c) => c.reason === category)) setCategory('');
  }, [categories.data, category, loaded]);

  const card = st.cards[0];
  const next = st.cards.slice(1, 4);
  // Photos load ahead — the other shots of this card, then the next cards — so tapping or deciding shows them at once.
  useEffect(() => {
    const uris = server ? preloadUris(st.cards, server) : [];
    if (uris.length) Image.prefetch(uris, { headers }).catch(() => {});
  }, [card?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The next video gets its player ready once this card has been looked at for a moment (a quick run of swipes
  // doesn't start one per card), so it plays the moment it comes up. Light streams and small videos only.
  const after = st.cards[1];
  useEffect(() => {
    const mode = after && server ? videoPreload(after, prefs.getQuality()) : null;
    if (!mode) { dropPrepared(); return; }
    const t = setTimeout(() => prepareVideo(server!, after.assetId, mode === 'light', headers), 1500);
    return () => clearTimeout(t);
  }, [after?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => dropPrepared, []); // leaving Review (sign-out): release it

  const pickCard = !!card && isPick(card);
  const keep = card && pickCard ? selectionFor(card, picked) : new Set<string>();
  const shown = card ? (pickCard ? shownShot(card, shownPick) : card.assetId) : '';
  const plan = card && pickCard ? burstPlan(card, keep) : null;

  /** Runs one action at a time; true when it finished. Counts refresh afterwards without holding up the next card. */
  const run = (fn: () => Promise<void>) => gate(async () => {
    acting.current = true; setBusy(true);
    let ok = false;
    try { await fn(); ok = true; } catch (e) { setLeaving(null); setError(message(e)); } finally { acting.current = false; setBusy(false); }
    counted();
    return ok;
  });

  /** Starts a decision on the card on screen; false when it can't start (nothing to decide, or one is running).
   * `all`: Delete all on a burst or duplicate card, whatever is ticked. */
  const decide = (action: Verdict, all = false): boolean => {
    if (!card || !api || acting.current) return false;
    const keepNow = all ? new Set<string>() : keep;
    if (plan && action === 'delete' && !all && !plan.canDelete) { setError(MESSAGES.allKept); return false; }
    run(async () => {
      setLeaving(action);
      const started = Date.now();
      const r = await decideCard(api, card, action, keepNow);
      if (!reducedMotion) await wait(Math.max(0, LEAVE_MS - (Date.now() - started)));
      setLeaving(null);
      if (r.kind === 'elsewhere') { dispatch({ type: 'dropped', assetId: card.assetId }); setError(MESSAGES.elsewhere); return; }
      if (r.as === card) dispatch({ type: 'decided', assetId: card.assetId });
      else { dispatch({ type: 'dropped', assetId: card.assetId }); dispatch({ type: 'batchDecided', cards: [r.as] }); } // undo only what was recorded
      setError('');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      if (action === 'later') setToast(MESSAGES.later); else if (r.note) setToast(r.note);
    });
    return true;
  };

  const undo = () => {
    const entry = st.history[st.history.length - 1];
    if (!entry || !api) return;
    return run(async () => {
      const r = await undoEntry(api, entry);
      if (r === 'changed') {
        dispatch({ type: 'forget', entry }); // can't be undone any more: don't let it block earlier undos
        for (const c of 'batch' in entry ? entry.batch : [entry]) dispatch({ type: 'dropped', assetId: c.assetId });
        throw new Error(MESSAGES.changed);
      }
      if (r === 'gone') throw new Error(MESSAGES.gone);
      dispatch({ type: 'undone', entry });
      setError('');
    });
  };

  // Grid commit: one undo step for what the server recorded; gone ones drop; then the one-at-a-time queue reloads.
  const commit = async (del: Card[], kept: Card[]): Promise<boolean> => !!api && !!(await run(async () => {
    const r = await commitGrid(api!, del, kept);
    for (const id of r.gone) dispatch({ type: 'dropped', assetId: id });
    if (r.done.length) dispatch({ type: 'batchDecided', cards: r.done });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setToast(r.toast);
    dispatch({ type: 'reset', cards: (await api!.get<{ items: Card[] }>(queuePath(category))).items });
  }));

  // A missing preview: another shot of a pick card falls back to the main one; the card's own drops the card.
  const dropMissing = (id: string) => {
    if (card && missingAction(card, id) === 'show-main') setShownPick({ id: card.assetId, shot: card.assetId });
    else dispatch({ type: 'dropped', assetId: id });
  };

  // Tapping a photo shows it; its circle (or the pill) switches it between Keep and Delete.
  const show = (id: string) => { if (card) setShownPick({ id: card.assetId, shot: id }); };
  const toggle = (id: string) => {
    if (!card) return;
    setPicked({ id: card.assetId, keep: toggleKeep(keep, id) });
    Haptics.selectionAsync().catch(() => {});
  };

  return {
    card, next, server: server ?? '', headers, category, choose, categories: categories.data ?? [], stats: stats.data,
    error, toast, dismiss: () => { setError(''); setToast(''); }, busy, leaving, decide, undo, commit,
    canUndo: st.history.length > 0, dropMissing, reload: () => { load(true); counted(); }, api,
    caughtUp: loaded && !error && !card && emptyCategory(category, categories.data ?? []) === 'done',
    pick: card && plan ? { keep, shown, plan, show, toggle } : null, shown,
  };
}
export type Review = ReturnType<typeof useReview>;
