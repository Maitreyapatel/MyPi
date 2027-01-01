// The shell's model for this app: the local page (`mypi ui`), and a computer's page in MyPi Cloud.
// From the store (runs, Today, the connection, Ask MyPi), the status (learning with no model), the
// memory map's projects, the page open now, and the frame the page around it passes in.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { MemoryMap, MemoryStatus, PageTarget, ScopeView } from '@mypi/shared';
import { runState, type StateWord } from '../../../../packages/shared/src/words.js';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent, toggleRail, useStore, type State } from '../store.js';
import { inATeam } from '../sync.js';
import { projectsNeeding, sessionsAtWork } from '../today/feed.js';
import { useCloud } from '../useCloud.js';
import type { ShellCurrent, ShellFrame, ShellLink, ShellModel, ShellProject } from './model.js';

let frame: ShellFrame = {};
const frameListeners = new Set<() => void>();
/** Set what the page around MyPi adds (see `ShellFrame`); the shell follows at once. */
export function setFrame(next: ShellFrame) {
  frame = next;
  for (const listener of frameListeners) listener();
}
/** What the page around MyPi added: nothing on this computer. */
export const pageFrame = (): ShellFrame => frame;
const useFrame = () =>
  useSyncExternalStore((listener) => {
    frameListeners.add(listener);
    return () => frameListeners.delete(listener);
  }, pageFrame);

/** The rail lists this many projects; ones with work going on, or open, are never left out. */
const MOST = 8;
/** Which place, and which project, a page belongs to. */
export function currentOf(route: PageTarget): ShellCurrent {
  switch (route.page) {
    case 'home':
      return { place: 'today' };
    case 'project-page':
      // A project's page, at any of its tabs: its line in the rail is the open one.
      return { project: href({ page: 'project-page', scope: route.scope }) };
    case 'knowledge':
    case 'handbook':
    case 'project':
    case 'all':
    case 'note':
    case 'search':
    case 'history':
      return { place: 'knowledge' };
    case 'work':
      // The list of both, or of the runs (of any kind) or the sessions alone. The watches (0.31)
      // have no line of their own under Work.
      return {
        place: 'work',
        ...(route.kind &&
          route.kind !== 'watches' && { work: route.kind === 'sessions' ? 'sessions' : 'runs' }),
      };
    // 0.36: the board of your teams, and a goal on it.
    case 'board':
    case 'goal':
      return { place: 'work', work: 'board' };
    // A watch (0.31): Work lists it.
    case 'watch':
      return { place: 'work' };
    case 'new':
    case 'setup':
    // 0.32: the first-run page starts a run.
    case 'start':
    case 'run':
    // A result the team shared (0.29): the board leads to it.
    case 'team-run':
      return { place: 'work', work: 'runs' };
    case 'new-session':
    case 'session':
      return { place: 'work', work: 'sessions' };
    default:
      // The list of projects is under Projects in the rail. People, Team, Settings and Help are at
      // its foot; the kit is nowhere.
      return {};
  }
}
/**
 * Each project's state, as its dot says it: something on Today that needs the person there, or a
 * run that waits for them, wins over a run at work. Nothing going on gives no word.
 */
export function projectStates(state: Pick<State, 'tasks' | 'today'>) {
  const work = new Map<string, StateWord>();
  for (const task of state.tasks) {
    const word = runState(task).label;
    if (!task.project || (word !== 'running' && word !== 'needs you')) continue;
    if (work.get(task.project) !== 'needs you') work.set(task.project, word);
  }
  const needing = projectsNeeding(state.today);
  return (p: Pick<ScopeView, 'scope' | 'name'>): StateWord | undefined =>
    needing.scopes.has(p.scope) || needing.names.has(p.name) ? 'needs you' : work.get(p.scope);
}
export interface LocalParts {
  state: Pick<State, 'tasks' | 'inbox' | 'connected' | 'rail' | 'today'>;
  status: MemoryStatus | null;
  /** The memory map's projects, most recent first; null until it has loaded. */
  projects: Pick<ScopeView, 'scope' | 'name'>[] | null;
  /**
   * The projects the map keeps out of its list (a temporary folder, or runs and no notes yet).
   * The rail shows one only while work goes on in it, or while its page is open.
   */
  hidden?: Pick<ScopeView, 'scope' | 'name'>[];
  route: PageTarget;
  frame: ShellFrame;
  /** You are in a team, so there are people (0.35). */
  inTeam?: boolean;
  /** That team's server has a board (0.36). */
  hasBoard?: boolean;
}
/** The pages of Agents (0.38). Your MyPi stays in People too, where it was. */
const AGENTS: readonly PageTarget['page'][] = ['agents', 'expert'];
/** The pages about people: their place in the rail is People. */
const PEOPLE: readonly PageTarget['page'][] = ['people', 'person', 'thread', 'your-mypi'];
/** The shell's model from what this app knows. Pure: the store's parts come in as they are. */
export function localModel({
  state,
  status,
  projects,
  hidden = [],
  route,
  frame,
  inTeam = false,
  hasBoard = false,
}: LocalParts): ShellModel {
  const current = currentOf(route);
  const stateOf = projectStates(state);
  const line = (p: Pick<ScopeView, 'scope' | 'name'>): ShellProject => {
    const state = stateOf(p);
    return {
      name: p.name,
      href: href({ page: 'project-page', scope: p.scope }),
      ...(state && { state }),
    };
  };
  const kept = (p: ShellProject) => !!p.state || p.href === current.project;
  const all = (projects ?? []).map(line);
  const aside = hidden.map(line);
  const room = Math.max(0, MOST - [...all, ...aside].filter(kept).length);
  const recent = new Set(all.filter((p) => !kept(p)).slice(0, room));
  const shown = [...all.filter((p) => kept(p) || recent.has(p)), ...aside.filter(kept)];
  // Runs at work, and the live sessions at work or waiting (from Today).
  const running =
    state.tasks.filter(
      (t) => runState({ state: t.state, resumeAt: t.resumeAt ?? null }).label === 'running',
    ).length + sessionsAtWork(state.today);
  const page = route.page;
  const link = (label: string, at: string, on: boolean): ShellLink => ({
    label,
    href: at,
    ...(on ? { current: true } : {}),
  });
  return {
    brand: frame.brand ?? { href: '#/' },
    places: {
      // What Today lists; the open questions until it has loaded.
      today: { href: '#/', needs: state.today ? state.today.needs.length : state.inbox.length },
      work: {
        href: href({ page: 'work' }),
        ...(inTeam && (hasBoard || frame.board)
          ? { board: frame.board ?? href({ page: 'board' }) }
          : inTeam
            ? { results: href({ page: 'board', show: 'results' }) }
            : {}),
        runs: href({ page: 'work', kind: 'runs' }),
        sessions: href({ page: 'work', kind: 'sessions' }),
      },
      knowledge: { href: href({ page: 'knowledge' }) },
      // 0.38: Agents, with Your MyPi on top and the experts below; then the places of the page around MyPi.
      more: [
        link(
          'Agents',
          frame.agents ?? href({ page: 'agents' }),
          !frame.agents && AGENTS.includes(page),
        ),
        ...(frame.places ?? []),
      ],
    },
    projects: shown,
    // The list of every project, where the rail does not show them all.
    ...(shown.length < all.length + aside.length
      ? { allProjects: href({ page: 'projects' }) }
      : {}),
    footer: {
      ...(frame.footer?.computers ? { computers: frame.footer.computers } : {}),
      // Where the page around MyPi keeps people, teams and guides, they open there.
      ...(inTeam || PEOPLE.includes(page)
        ? {
            people: link(
              'People',
              frame.people ?? href({ page: 'people' }),
              !frame.people && PEOPLE.includes(page),
            ),
          }
        : {}),
      team: link('Team', frame.team ?? '#/team', !frame.team && page === 'team'),
      settings: link('Settings', '#/settings', page === 'settings'),
      docs: link('Help', frame.docs ?? '#/help', !frame.docs && page === 'help'),
      ...(frame.footer?.other ? { other: frame.footer.other } : {}),
      ...(frame.footer?.account ? { account: frame.footer.account } : {}),
    },
    chips: {
      ...(running ? { running } : {}),
      ...(!state.connected ? { reconnecting: true } : {}),
      // Only while sessions wait to be learned from (0.32): learning is optional, and Claude Code
      // or Codex can do a run's work without Pi's model.
      ...(status?.extraction.enabled && !status.extraction.model && status.extraction.pending > 0
        ? { noModel: { href: '#/settings' } }
        : {}),
    },
    current,
    onAsk: toggleRail,
    asking: state.rail.open,
  };
}
/** The memory map's projects, and the ones it keeps out of sight, read again after a change. */
function useProjects() {
  const [projects, setProjects] = useState<Pick<MemoryMap, 'projects' | 'hidden'> | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void api<MemoryMap>('memory/map').then(
        (map) => setProjects({ projects: map.projects, hidden: map.hidden }),
        () => {},
      );
    load();
    const off = onEvent((e) => {
      // A run's first event too: a project with runs and no notes yet joins the map then.
      if (!e.type.startsWith('memory.') && e.type !== 'research.state') return;
      clearTimeout(timer);
      timer = setTimeout(load, 1500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
  return projects;
}
/** The model for the page open now, kept up to date. */
export function useLocalModel(route: PageTarget, status: MemoryStatus | null): ShellModel {
  const tasks = useStore((s) => s.tasks);
  const inbox = useStore((s) => s.inbox);
  const connected = useStore((s) => s.connected);
  const rail = useStore((s) => s.rail);
  const today = useStore((s) => s.today);
  const projects = useProjects();
  const { cloud } = useCloud();
  const frame = useFrame();
  return localModel({
    state: { tasks, inbox, connected, rail, today },
    status,
    projects: projects?.projects ?? null,
    hidden: projects?.hidden ?? [],
    route,
    frame,
    inTeam: !!cloud?.server && inATeam(cloud),
    hasBoard: !!cloud?.board,
  });
}
