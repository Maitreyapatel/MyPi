import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MemoryStatus, PageTarget } from '@mypi/shared';
import { api } from './api.js';
import { host, setHost, type WebHost } from './host.js';
import { HelpPage } from './Help.js';
import { SettingsPage } from './Settings.js';
import { TodayPage } from './today/Today.js';
import { Workspace } from './research/Workspace.js';
import { NewResearch } from './research/NewResearch.js';
import { StartPage } from './start/Start.js';
import { KnowledgePage } from './memories/Knowledge.js';
import { MemoriesPage } from './memories/Memories.js';
import { ProjectPage } from './project/Project.js';
import { ProjectsPage } from './project/Projects.js';
import { PeoplePage } from './people/People.js';
import { PersonPage } from './people/Person.js';
import { ThreadPage } from './people/Thread.js';
import { YourMyPiPage } from './people/YourMyPi.js';
import { BoardPage } from './board/Board.js';
import { GoalPage } from './board/Goal.js';
import { TeamPage } from './team/Team.js';
import { TeamRun } from './team/TeamRun.js';
import { NewSession } from './sessions/NewSession.js';
import { SessionPage } from './sessions/Session.js';
import { WorkPage } from './work/Work.js';
import { WatchPage } from './watch/Watch.js';
import { AgentsPage, ExpertPage } from './agents/Agents.js';
import { Rail } from './chat/Rail.js';
import { Shell, type ShellFrame } from './shell/Shell.js';
import { pageFrame, setFrame, useLocalModel } from './shell/local.js';
import { KitPage } from './ui/Kit.js';
import { ToastHost } from './ui/Toast.js';
import { currentPage, movedTo } from './routes.js';
import { connect, initStore, openChat } from './store.js';
import { watchTheme } from './theme/theme.js';
import './theme/tokens.css';
import './theme/base.css';
import './theme/components.css';
import './shell/shell.css';
import './today/today.css';
import './work/work.css';
import './project/project.css';
import './memories/memories.css';
import './research/research.css';
import './start/start.css';
import './watch/watch.css';
import './team/team.css';
import './people/people.css';
import './board/board.css';
import './agents/agents.css';
import './chat/chat.css';
import './sessions/sessions.css';
import './evidence/evidence.css';
import './ui/chart.css';

/** Where the page around MyPi keeps teams or the guides (MyPi Cloud), they are pages there. */
function Elsewhere({ what, href }: { what: string; href: string }) {
  return (
    <section className="center">
      <p>
        {what} are in your server’s dashboard. <a href={href}>Open {what.toLowerCase()}</a>
      </p>
    </section>
  );
}
function Page({ route, status }: { route: PageTarget; status: MemoryStatus | null }) {
  const { team, docs } = pageFrame();
  if (team && (route.page === 'team' || route.page === 'team-run' || route.page === 'handbook'))
    return <Elsewhere what="Teams" href={team} />;
  if (docs && route.page === 'help') return <Elsewhere what="Guides" href={docs} />;
  switch (route.page) {
    case 'home':
      return <TodayPage />;
    case 'knowledge':
      return <KnowledgePage />;
    case 'handbook':
    case 'project':
    case 'all':
    case 'note':
    case 'search':
    case 'history':
    case 'import':
      return <MemoriesPage route={route} />;
    case 'projects':
      return <ProjectsPage />;
    case 'project-page':
      return <ProjectPage key={route.scope} route={route} />;
    case 'work':
      return <WorkPage route={route} />;
    case 'board':
      return <BoardPage key={route.show ?? ''} show={route.show} />;
    case 'goal':
      return <GoalPage key={route.goal} id={route.goal} />;
    case 'new':
      return (
        <NewResearch
          key={`new:${route.kind ?? ''}:${route.repo ?? ''}`}
          chat={null}
          kind={route.kind ?? null}
          repo={route.repo ?? null}
        />
      );
    case 'setup':
      return <NewResearch key="setup" chat={route.chat} kind={null} />;
    case 'start':
      return <StartPage key={`start:${route.repo ?? ''}`} repo={route.repo ?? null} />;
    case 'run':
      return (
        <Workspace
          key={route.run}
          id={route.run}
          tab={route.tab}
          item={route.item}
          first={route.first === true}
        />
      );
    case 'watch':
      return <WatchPage key={route.watch} id={route.watch} />;
    // 0.38: Agents, and one expert.
    case 'agents':
      return <AgentsPage key={route.project ?? ''} project={route.project} />;
    case 'expert':
      return <ExpertPage key={route.id} id={route.id} />;
    case 'team':
      return <TeamPage />;
    case 'team-run':
      return <TeamRun key={route.uid} uid={route.uid} />;
    case 'people':
      return <PeoplePage />;
    case 'person':
      return <PersonPage key={route.person} id={route.person} />;
    case 'thread':
      return <ThreadPage key={route.thread} id={route.thread} />;
    case 'your-mypi':
      return <YourMyPiPage tab={route.tab} />;
    case 'settings':
      return <SettingsPage status={status} />;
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
/** The page in the shell, with Ask MyPi beside it. */
function Framed({ route, status }: { route: PageTarget; status: MemoryStatus | null }) {
  const model = useLocalModel(route, status);
  return (
    <Shell model={model} right={<Rail page={route} />}>
      <Page route={route} status={status} />
    </Shell>
  );
}
function App() {
  const [ready, setReady] = useState<'loading' | 'ok' | 'denied'>('loading');
  const [route, setRoute] = useState<PageTarget>(currentPage);
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  useEffect(() => {
    host()
      .start()
      .then((ok) => {
        setReady(ok ? 'ok' : 'denied');
        if (ok) connect();
      })
      .catch(() => setReady('denied'));
    const onHash = () => {
      // An older address that moved: the address bar shows where it leads now.
      const moved = movedTo(location.hash);
      if (moved) history.replaceState(null, '', moved);
      setRoute(currentPage());
    };
    onHash();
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
    <>
      <Framed route={route} status={status} />
      <ToastHost />
    </>
  );
}
export interface MountOptions {
  /** What the page around MyPi adds to its shell (MyPi Cloud: its places and computers). */
  frame?: ShellFrame;
}
export interface Mounted {
  /** Change the frame, for example when a computer goes online or offline. */
  setFrame(frame: ShellFrame): void;
}
/**
 * Show MyPi in `root`, with its data from `pageHost` (this computer, or one through the cloud) and
 * the frame the page around it passes in. A call without options, as in 0.27, still works.
 */
export function mountMyPi(
  root: HTMLElement,
  pageHost: WebHost,
  options: MountOptions = {},
): Mounted {
  setHost(pageHost);
  setFrame(options.frame ?? {});
  initStore();
  watchTheme();
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return { setFrame };
}
