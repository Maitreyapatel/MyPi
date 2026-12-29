// Work (0.29): the runs and the coding sessions of this computer as one list, newest activity
// first, with its filters in the address. From 0.31 its watches too. It took the place of the Research list, the Sessions
// list and the questions' own page (Today has those). A project's page shows the same list with
// the project fixed. The team's runs were its "Team" side until 0.36: the board has them now (board/).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ChatView, PageTarget, SessionView, WatchesView, WatchView } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { href, replacePage } from '../routes.js';
import { onEvent, useStore } from '../store.js';
import { ago } from '../util.js';
import {
  agentsIn,
  filterRows,
  nameProjects,
  projectsIn,
  rowInProject,
  runRow,
  sessionRow,
  watchRow,
  type WorkRow,
} from './list.js';
import { filtered, WorkFilters, WorkRows, type WorkChoice } from './parts.js';

interface Sessions {
  live: SessionView[];
  recent: SessionView[];
  /** Remote use on the computer (0.18: from its own settings; never changed from a page). */
  remote?: { mode: string; typing: boolean } | null;
}
/**
 * This computer's sessions, live and recent, kept up to date. With a project, only its sessions
 * (a computer before 0.29 sends them all, and the list keeps the project's by their folder).
 */
export function useSessions(project?: string) {
  const [list, setList] = useState<Sessions | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    // A computer from before 0.18 has no sessions to show.
    if (!host().can('sessions/list')) return;
    const load = () =>
      api<Sessions>('sessions/list', project ? { project } : {}).then(
        (l) => {
          setList(l);
          setError('');
        },
        (e: Error) => setError(e.message),
      );
    void load();
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!e.type.startsWith('sessions.')) return;
      clearTimeout(soon);
      soon = setTimeout(() => void load(), 400);
    });
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      off();
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, [project]);
  return { list, error };
}
/**
 * This computer's watches (0.31), or a project's, kept up to date. A computer before 0.31, and MyPi
 * Cloud's own lists, have none.
 */
export function useWatches(project?: string): WatchView[] {
  const [list, setList] = useState<WatchView[]>([]);
  useEffect(() => {
    if (!host().can('research/watches')) return;
    const load = () =>
      api<WatchesView>('research/watches', project ? { project } : {}).then(
        (r) => setList(r.watches),
        () => {},
      );
    void load();
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'research.watch' && e.type !== 'reset') return;
      clearTimeout(soon);
      soon = setTimeout(() => void load(), 400);
    });
    // A tick ends with no event unless the watch got worse: read again now and then.
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      off();
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, [project]);
  return list;
}
/** What paired browsers may do with this computer's sessions, in one line. */
function RemoteLine({ remote }: { remote: Sessions['remote'] }) {
  if (!remote) return null;
  if (remote.mode === 'off')
    return <p className="muted small">Remote use is off: only this computer sees its sessions.</p>;
  if (remote.mode === 'view' || !remote.typing)
    return (
      <p className="muted small">
        Paired browsers can watch these sessions. To let them type into and start sessions too, run
        this at the computer: <code>mypi remote sessions on</code>
        {remote.mode === 'view' ? ' (after mypi remote on)' : ''}
      </p>
    );
  return (
    <p className="muted small">
      Paired browsers can watch, type into and start sessions here. Stop it at the computer:{' '}
      <code>mypi remote sessions off</code>
    </p>
  );
}
/**
 * Runs still being talked through with an agent: continue in Ask MyPi, or archive. `repo` keeps
 * only the ones for that folder (a project's page).
 */
export function BeingSetUp({ repo }: { repo?: string | null }) {
  const [chats, setChats] = useState<ChatView[]>([]);
  const load = () =>
    api<{ chats: ChatView[] }>('chat/list', { scope: 'setup' }).then(
      (r) => setChats(r.chats),
      () => {},
    );
  useEffect(() => void load(), []);
  const shown = repo === undefined ? chats : chats.filter((c) => c.ref === repo);
  if (!shown.length) return null;
  return (
    <section className="work-setup" aria-labelledby="work-setup">
      <h2 id="work-setup">Being set up</h2>
      <ul>
        {shown.map((c) => (
          <li key={c.id}>
            <span className="work-setup-main">
              <strong>{c.title}</strong>
              <span className="small muted">
                {[c.ref?.split('/').pop(), ago(c.updated)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="row">
              <a className="button small" href={href({ page: 'setup', chat: c.id })}>
                Continue
              </a>
              {host().can('chat/archive') && (
                <button
                  className="small"
                  onClick={() => void api('chat/archive', { chat: c.id }).then(load)}
                >
                  Archive
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
/** The buttons that start work: a run, a session. Each shows where its host allows it. */
export function StartButtons() {
  const run = host().can('research/launch');
  const session = host().can('sessions/new');
  if (!run && !session) return null;
  return (
    <span className="row">
      {session && (
        <a className="button" href={href({ page: 'new-session' })}>
          New session
        </a>
      )}
      {run && (
        <a className="button primary" href={href({ page: 'new' })}>
          New run
        </a>
      )}
    </span>
  );
}
/**
 * The list with its filters. `scope` fixes it to one project (its page's Work tab, with the
 * project's folder as `root`): no project filter then.
 */
export function WorkList({
  choice,
  onChoice,
  scope,
  root = null,
  empty,
}: {
  choice: WorkChoice;
  onChoice: (next: WorkChoice) => void;
  scope?: string;
  root?: string | null;
  /** Said when there is no run and no session at all. */
  empty: ReactNode;
}) {
  const tasks = useStore((s) => s.tasks);
  const { list, error } = useSessions(scope);
  const watches = useWatches(scope);
  const all = useMemo(() => {
    const rows: WorkRow[] = nameProjects([
      ...tasks.map((task) => runRow(task)),
      ...[...(list?.live ?? []), ...(list?.recent ?? [])].map(sessionRow),
      ...watches.map(watchRow),
    ]);
    return scope ? rows.filter((row) => rowInProject(row, { scope, root })) : rows;
  }, [tasks, list, watches, scope, root]);
  const rows = filterRows(all, choice);
  // Sessions are still on their way.
  const loading = !list && host().can('sessions/list');
  return (
    <>
      {/* With nothing to filter, and nothing chosen, there are no filters to show. */}
      {(all.length > 0 || filtered(choice)) && (
        <WorkFilters
          choice={choice}
          onChange={onChoice}
          agents={agentsIn(all)}
          {...(!scope && { projects: projectsIn(all) })}
          watches={watches.length > 0}
        />
      )}
      {error && <p className="notice error">{error}</p>}
      {rows.length > 0 ? (
        <WorkRows rows={rows} fixed={!!scope} />
      ) : loading ? (
        <p className="muted">Loading…</p>
      ) : filtered(choice) ? (
        <p className="muted">Nothing matches these filters.</p>
      ) : (
        empty
      )}
      {choice.kind === 'sessions' && <RemoteLine remote={list?.remote} />}
      {!host().can('sessions/list') && (
        <p className="muted small">
          Update MyPi on {host().computer ?? 'this computer'} to see its sessions here:{' '}
          <code>mypi upgrade</code>
        </p>
      )}
    </>
  );
}
/** What the page is called with one kind chosen: as the rail calls it. */
const WORK_HEAD: Partial<Record<string, string>> = {
  runs: 'Research runs',
  sessions: 'Sessions',
};
export function WorkPage({ route }: { route: Extract<PageTarget, { page: 'work' }> }) {
  const { page: _page, ...choice } = route;
  return (
    <section className="work">
      <header className="row spread work-head">
        {/* The two lists the rail names are called there as here. */}
        <h1>{WORK_HEAD[choice.kind ?? ''] ?? 'Work'}</h1>
        <StartButtons />
      </header>
      <BeingSetUp />
      <WorkList
        choice={choice}
        onChoice={(next) => replacePage({ page: 'work', ...next })}
        empty={
          <div className="empty">
            <p>No runs or sessions yet.</p>
            <p>
              Give MyPi a goal and a check, and agents work on it in private worktrees. Or open a
              session and work with an agent yourself.
            </p>
            <p className="small">
              In a repository: <code>mypi research setup &quot;make the tests faster&quot;</code>
            </p>
          </div>
        }
      />
    </section>
  );
}
