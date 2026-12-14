// The shell's model for this app: the local page (`mypi ui`), and a computer's page in MyPi Cloud.
// From the store (runs, Today, the connection, Ask MyPi), the status (learning with no model), the
// memory map's projects, the page open now, and the frame the page around it passes in.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { MemoryMap, MemoryStatus, PageTarget, ScopeView } from '@mypi/shared';
import { runState, type StateWord } from '../../../../packages/shared/src/words.js';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent, toggleRail, useStore, type State } from '../store.js';
import { projectsNeeding, sessionsAtWork } from '../today/feed.js';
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
    case 'project':
      return { place: 'knowledge', project: href({ page: 'project', scope: route.scope }) };
    case 'memories':
    case 'all':
    case 'note':
    case 'search':
    case 'history':
      return { place: 'knowledge' };
    case 'research':
    case 'inbox':
    case 'new':
    case 'setup':
    case 'run':
      return { place: 'work', work: 'runs' };
    case 'sessions':
    case 'new-session':
    case 'session':
      return { place: 'work', work: 'sessions' };
    default:
      // Team, Settings and Help are at the foot of the rail; the kit is nowhere.
      return {};
  }
}
export interface LocalParts {
  state: Pick<State, 'tasks' | 'inbox' | 'connected' | 'rail' | 'today'>;
  status: MemoryStatus | null;
  /** The memory map's projects, most recent first; null until it has loaded. */
  projects: Pick<ScopeView, 'scope' | 'name'>[] | null;
  route: PageTarget;
  frame: ShellFrame;
}
/** The shell's model from what this app knows. Pure: the store's parts come in as they are. */
export function localModel({ state, status, projects, route, frame }: LocalParts): ShellModel {
  const current = currentOf(route);
  // A project's dot: something on Today that needs the person there, or a run that waits for
  // them, wins over a run at work.
  const work = new Map<string, StateWord>();
  for (const task of state.tasks) {
    const word = runState(task).label;
    if (!task.project || (word !== 'running' && word !== 'needs you')) continue;
    if (work.get(task.project) !== 'needs you') work.set(task.project, word);
  }
  const needing = projectsNeeding(state.today);
  const all = (projects ?? []).map((p): ShellProject => {
    const state: StateWord | undefined =
      needing.scopes.has(p.scope) || needing.names.has(p.name) ? 'needs you' : work.get(p.scope);
    return {
      name: p.name,
      href: href({ page: 'project', scope: p.scope }),
      ...(state && { state }),
    };
  });
  const kept = (p: ShellProject) => !!p.state || p.href === current.project;
  const room = Math.max(0, MOST - all.filter(kept).length);
  const recent = new Set(all.filter((p) => !kept(p)).slice(0, room));
  const shown = all.filter((p) => kept(p) || recent.has(p));
  // Runs at work, and the live sessions at work or waiting (from Today).
  const running =
    state.tasks.filter((t) => runState({ state: t.state }).label === 'running').length +
    sessionsAtWork(state.today);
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
      work: { runs: '#/research', sessions: '#/sessions' },
      knowledge: { href: '#/memories' },
      ...(frame.places ? { more: frame.places } : {}),
    },
    projects: shown,
    ...(shown.length < all.length ? { allProjects: '#/memories' } : {}),
    footer: {
      ...(frame.footer?.computers ? { computers: frame.footer.computers } : {}),
      // Where the page around MyPi keeps teams and guides, they open there.
      team: link('Team', frame.team ?? '#/team', !frame.team && /^team/.test(page)),
      settings: link('Settings', '#/settings', page === 'settings'),
      docs: link('Help', frame.docs ?? '#/help', !frame.docs && page === 'help'),
      ...(frame.footer?.other ? { other: frame.footer.other } : {}),
      ...(frame.footer?.account ? { account: frame.footer.account } : {}),
    },
    chips: {
      ...(running ? { running } : {}),
      ...(!state.connected ? { reconnecting: true } : {}),
      ...(status?.extraction.enabled && !status.extraction.model
        ? { noModel: { href: '#/settings' } }
        : {}),
    },
    current,
    onAsk: toggleRail,
    asking: state.rail.open,
  };
}
/** The memory map's projects, read again a moment after notes change. */
function useProjects() {
  const [projects, setProjects] = useState<ScopeView[] | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void api<MemoryMap>('memory/map').then(
        (map) => setProjects(map.projects),
        () => {},
      );
    load();
    const off = onEvent((e) => {
      if (!e.type.startsWith('memory.')) return;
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
  const frame = useFrame();
  return localModel({
    state: { tasks, inbox, connected, rail, today },
    status,
    projects,
    route,
    frame,
  });
}
