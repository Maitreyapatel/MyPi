import { useState } from 'react';
import type { MemoryStatus, PageTarget } from '@mypi/shared';
import { live } from '../research/List.js';
import { section } from '../routes.js';
import { host } from '../host.js';
import { toggleRail, useStore } from '../store.js';
import { Logo } from '../ui/Logo.js';

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
/** The bar across the top: pages, what is running, settings, Ask MyPi. */
export function TopBar({ route, status }: { route: PageTarget; status: MemoryStatus | null }) {
  const connected = useStore((s) => s.connected);
  const questions = useStore((s) => s.inbox.length);
  const running = useStore((s) => s.tasks.filter(live).length);
  const rail = useStore((s) => s.rail.open);
  const [menu, setMenu] = useState(false);
  const here = section(route);
  const embedded = !!host().embedded;
  const link = (key: string, label: string, badge = 0) => (
    <a href={`#/${key}`} aria-current={here === key ? 'page' : undefined}>
      {label}
      {badge > 0 && (
        <span className="count warn" title="Questions waiting for you">
          {badge}
        </span>
      )}
    </a>
  );
  return (
    <header className={embedded ? 'top top-embedded' : 'top'}>
      {!embedded && (
        <>
          <a className="brand" href="#/" aria-label="MyPi home">
            <Logo />
            MyPi
          </a>
          <nav
            aria-label="Pages"
            className={menu ? 'open' : undefined}
            onClick={() => setMenu(false)}
          >
            {link('memories', 'Memories')}
            {link('research', 'Research', questions)}
            {link('sessions', 'Sessions')}
            {link('team', 'Team')}
            {link('help', 'Help')}
          </nav>
        </>
      )}
      <div className="top-right">
        {running > 0 && (
          <a className="chip warn" href="#/research">
            {running} running
          </a>
        )}
        {!connected && <span className="chip warn">reconnecting…</span>}
        {status?.extraction.enabled && !status.extraction.model && (
          <a className="chip warn" href="#/settings" title="MyPi learns notes with a model">
            no model for learning
          </a>
        )}
        {!embedded && (
          <a
            className="button icon-btn"
            href="#/settings"
            aria-label="Settings"
            aria-current={route.page === 'settings' ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1" strokeLinecap="round" />
              <circle cx="15" cy="6" r="2" />
              <circle cx="9" cy="12" r="2" />
              <circle cx="17" cy="18" r="2" />
            </svg>
          </a>
        )}
        <button className="primary" aria-pressed={rail} onClick={toggleRail}>
          Ask MyPi <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        {!embedded && (
          <button className="icon-btn menu" aria-label="Menu" onClick={() => setMenu(!menu)}>
            ☰
          </button>
        )}
      </div>
    </header>
  );
}
