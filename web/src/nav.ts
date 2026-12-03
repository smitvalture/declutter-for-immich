// The app's tabs live in the address (?tab=), next to the category (?c=), so Android's back gesture,
// home-screen shortcuts and reloads all land where they should.
export type Tab = 'review' | 'progress' | 'deleted' | 'settings';
const TABS: Tab[] = ['review', 'progress', 'deleted', 'settings'];

export function tabFromSearch(search: string): Tab {
  const t = new URLSearchParams(search).get('tab') as Tab | null;
  return t && TABS.includes(t) ? t : 'review';
}

export function urlFor(tab: Tab, category: string): string {
  const q = new URLSearchParams();
  if (tab !== 'review') q.set('tab', tab);
  if (category) q.set('c', category);
  const s = q.toString();
  return s ? `/?${s}` : '/';
}

/**
 * First load: the URLs to put in history (replace the first, push the rest), so back from a shortcut lands on Review.
 * A reload keeps its history entry (state.tab is ours), so nothing is added then.
 */
export function entryHistory(search: string, state: { tab?: Tab } | null = null): string[] {
  if (state?.tab) return [];
  const tab = tabFromSearch(search), c = new URLSearchParams(search).get('c') ?? '';
  return tab === 'review' ? [urlFor('review', c)] : [urlFor('review', c), urlFor(tab, c)];
}

type Hist = { state: any; back(): void; pushState(s: any, t: string, url: string): void; replaceState(s: any, t: string, url: string): void };

/**
 * Tab switching with native bottom-nav history: other tabs sit one entry above Review; going to Review is a back.
 * The current tab and a pending back are tracked here, synchronously, so fast taps or a held Esc can't go back twice
 * (out of the app) or push two entries before React re-renders.
 */
export function tabNavigator(h: Hist, show: (t: Tab) => void, start: Tab) {
  let current = start, backPending = false;
  return {
    go(t: Tab, category: string) {
      if (t === current || backPending) return;
      if (t === 'review') {
        if (h.state?.tab) { backPending = true; h.back(); return; } // popped() shows Review
        h.replaceState(null, '', urlFor('review', category)); // nothing of ours behind us: stay in the app
        current = 'review'; show('review'); return;
      }
      if (current === 'review') h.pushState({ tab: t }, '', urlFor(t, category));
      else h.replaceState({ tab: t }, '', urlFor(t, category));
      current = t; show(t);
    },
    popped(t: Tab) { backPending = false; current = t; show(t); },
  };
}
