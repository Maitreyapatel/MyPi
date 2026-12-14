import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MemoryStatus, PageTarget } from '@mypi/shared';
import { api } from './api.js';
import { host, setHost, type WebHost } from './host.js';
import { HomePage } from './Home.js';
import { HelpPage } from './Help.js';
import { SettingsPage } from './Settings.js';
import { ResearchHome } from './research/List.js';
import { Workspace } from './research/Workspace.js';
import { InboxPage } from './research/Inbox.js';
import { NewResearch } from './research/NewResearch.js';
import { MemoriesPage } from './memories/Memories.js';
import { TeamPage } from './team/Team.js';
import { TeamRun } from './team/TeamRun.js';
import { NewSession } from './sessions/NewSession.js';
import { SessionPage } from './sessions/Session.js';
import { SessionsPage } from './sessions/Sessions.js';
import { Rail } from './chat/Rail.js';
import { TopBar } from './shell/TopBar.js';
import { KitPage } from './ui/Kit.js';
import { ToastHost } from './ui/Toast.js';
import { currentPage } from './routes.js';
import { connect, initStore, openChat, useStore } from './store.js';
import { watchTheme } from './theme/theme.js';
import './theme/tokens.css';
import './theme/base.css';
import './theme/components.css';
import './shell.css';
import './home.css';
import './memories/memories.css';
import './research/research.css';
import './team/team.css';
import './chat/chat.css';
import './sessions/sessions.css';
import './ui/chart.css';

/** In the cloud, teams and the guides have pages of their own there. */
function Elsewhere({ what, href }: { what: string; href: string }) {
  return (
    <section className="center">
      <p>
        {what} are in MyPi Cloud. <a href={href}>Open {what.toLowerCase()}</a>
      </p>
    </section>
  );
}
function Page({ route, status }: { route: PageTarget; status: MemoryStatus | null }) {
  const embedded = host().embedded;
  if (embedded && (route.page === 'team' || route.page === 'team-run'))
    return <Elsewhere what="Teams" href={embedded.teams} />;
  if (embedded && route.page === 'help') return <Elsewhere what="Guides" href={embedded.docs} />;
  switch (route.page) {
    case 'home':
      return <HomePage />;
    case 'memories':
    case 'project':
    case 'all':
    case 'note':
    case 'search':
    case 'history':
      return <MemoriesPage route={route} />;
    case 'research':
      return <ResearchHome />;
    case 'inbox':
      return <InboxPage />;
    case 'new':
    case 'setup':
      return <NewResearch key={route.page} chat={route.page === 'setup' ? route.chat : null} />;
    case 'run':
      return <Workspace key={route.run} id={route.run} tab={route.tab} item={route.item} />;
    case 'team':
      return <TeamPage />;
    case 'team-run':
      return <TeamRun key={route.uid} uid={route.uid} />;
    case 'settings':
      return <SettingsPage status={status} />;
    case 'sessions':
      return <SessionsPage />;
    case 'new-session':
      return <NewSession />;
    case 'session':
      return <SessionPage key={route.id} id={route.id} />;
    case 'help':
      return <HelpPage page={route.doc ?? null} anchor={route.anchor ?? null} />;
    case 'kit':
      return <KitPage />;
  }
}
function App() {
  const [ready, setReady] = useState<'loading' | 'ok' | 'denied'>('loading');
  const [route, setRoute] = useState<PageTarget>(currentPage);
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const railOpen = useStore((s) => s.rail.open);
  useEffect(() => {
    host()
      .start()
      .then((ok) => {
        setReady(ok ? 'ok' : 'denied');
        if (ok) connect();
      })
      .catch(() => setReady('denied'));
    const onHash = () => setRoute(currentPage());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (ready === 'ok') api<MemoryStatus>('status').then(setStatus, () => {});
    // Opening a setup chat's page continues that conversation in the rail.
    if (route.page === 'setup') openChat(route.chat, true);
  }, [ready, route]);
  if (ready === 'loading') return <p className="center muted">Connecting…</p>;
  if (ready === 'denied')
    return (
      <div className="center">
        <h1>MyPi</h1>
        <p>
          This link has expired. Run <code>mypi ui</code> in a terminal to open a fresh one.
        </p>
      </div>
    );
  return (
    <div className={railOpen ? 'app with-rail' : 'app'}>
      <TopBar route={route} status={status} />
      <div className="frame">
        <main className="main">
          <Page route={route} status={status} />
        </main>
        <Rail page={route} />
      </div>
      <ToastHost />
    </div>
  );
}
/** Show MyPi in `root`, with its data from `pageHost` (this computer, or one through the cloud). */
export function mountMyPi(root: HTMLElement, pageHost: WebHost) {
  setHost(pageHost);
  initStore();
  watchTheme();
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
