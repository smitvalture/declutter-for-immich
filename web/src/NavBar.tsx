import { Icon, type IconName } from './Icon.tsx';
import type { Tab } from './nav.ts';

const ITEMS: [Tab, IconName, string][] = [['review', 'review', 'Review'], ['progress', 'chart', 'Progress'], ['deleted', 'delete', 'Deleted'], ['settings', 'settings', 'Settings']];

/** Floating pill navigation bar (Material 3 Expressive, as in Google Photos). */
export function NavBar({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <nav className="navbar" aria-label="Main">
      {ITEMS.map(([t, icon, label]) => (
        <button key={t} type="button" className={`nav-item${tab === t ? ' on' : ''}`} aria-current={tab === t ? 'page' : undefined} onClick={() => onTab(t)}>
          <span className="nav-ind"><Icon name={icon} /></span>
          <span className="nav-label">{label}</span>
        </button>
      ))}
    </nav>
  );
}
