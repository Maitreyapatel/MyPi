import { useEffect, useSyncExternalStore } from 'react';
import type {
  AgentView,
  DaemonEvent,
  HomeView,
  QuestionView,
  ResearchSnapshot,
  TaskView,
  TodayFeed,
} from '@mypi/shared';
import { api } from './api.js';
import { host, remember } from './host.js';
import { feedFromHome } from './today/feed.js';
import { sessionState } from '../../../packages/shared/src/words.js';

/** One app-wide store fed by a single EventSource (browsers allow few connections per host). */
export interface State {
  connected: boolean;
  tasks: TaskView[];
  snapshots: Record<string, ResearchSnapshot>;
  /** Live agent rows, updated by activity events without refetching. */
  activity: Record<string, AgentView>;
  inbox: QuestionView[];
  /** The Ask rail: open or closed, the chat it shows, and the chat to go back to after a handover. */
  rail: { open: boolean; chat: string | null; back: string | null };
  /** Today's data: the page, and the count beside Today in the shell. Null until it loads. */
  today: TodayFeed | null;
}
let state: State = {
  connected: false,
  tasks: [],
  snapshots: {},
  activity: {},
  inbox: [],
  rail: { open: false, chat: null, back: null },
  today: null,
};
/** Read what this host's page remembered (the Ask rail), once the host is set. */
export function initStore() {
  const saved = remember.get<State['rail']>('rail');
  state = {
    ...state,
    // Beside the page where there is room for it; below 1100px it would cover the page.
    rail: {
      open: saved?.open ?? innerWidth >= 1100,
      chat: saved?.chat ?? null,
      back: null,
    },
  };
}
const listeners = new Set<() => void>();
const eventListeners = new Set<(event: DaemonEvent) => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => selector(state),
  );
}
/** How often the rail was closed: what was asked for before that does not open it again. */
let closings = 0;
export const railClosings = () => closings;
export function setRail(patch: Partial<State['rail']>) {
  if (state.rail.open && patch.open === false) closings++;
  set({ rail: { ...state.rail, ...patch } });
  remember.set('rail', { ...state.rail, back: null });
}
export const toggleRail = () => setRail({ open: !state.rail.open });
/** Show a chat in the rail; `handover` keeps the way back to the chat shown before. */
export function openChat(chat: string, handover = false) {
  const { chat: before, back } = state.rail;
  setRail({
    open: true,
    chat,
    back: handover && before !== chat ? before : handover ? back : null,
  });
}
/** Raw daemon events (the Memory page listens for memory changes). */
export function onEvent(listener: (event: DaemonEvent) => void) {
  eventListeners.add(listener);
  return () => void eventListeners.delete(listener);
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const debounce = (key: string, ms: number, fn: () => void) => {
  if (timers.has(key)) return;
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      fn();
    }, ms),
  );
};
export async function refreshTasks() {
  try {
    set({ tasks: (await api<{ tasks: TaskView[] }>('research/list')).tasks });
  } catch {
    /* offline; the next event retries */
  }
}
export async function refreshInbox() {
  try {
    set({
      inbox: (await api<{ questions: QuestionView[] }>('research/questions', { status: 'open' }))
        .questions,
    });
  } catch {
    /* route may be missing on old daemons */
  }
}
export async function refreshSnapshot(id: string) {
  try {
    const snapshot = await api<ResearchSnapshot>('research/snapshot', { task: id });
    const activity = { ...state.activity };
    for (const agent of snapshot.agents) activity[agent.id] = agent;
    set({ snapshots: { ...state.snapshots, [id]: snapshot }, activity });
  } catch {
    /* removed or offline */
  }
}
let today: { feed: TodayFeed | null; since: number } = { feed: null, since: 0 };
/** Items acted on from Today: out of the list until the computer's own list leaves them out. */
const acted = new Set<string>();
const showToday = () => {
  const feed = today.feed;
  set({ today: feed && { ...feed, needs: feed.needs.filter((item) => !acted.has(item.id)) } });
};
/**
 * Read Today again. `lastVisit` (the page sets it) is kept for the reads after. A computer
 * without the `today` route (before 0.28) answers `home` instead. Throws when it cannot.
 */
export async function loadToday(lastVisit?: number) {
  if (lastVisit !== undefined) today = { ...today, since: lastVisit };
  const since = today.since ? { since: today.since } : {};
  const feed = host().can('today')
    ? await api<TodayFeed>('today', since)
    : feedFromHome(await api<HomeView>('home', since));
  // Done is done once the computer's list leaves the item out.
  for (const id of acted) if (!feed.needs.some((item) => item.id === id)) acted.delete(id);
  today = { ...today, feed };
  showToday();
}
export const refreshToday = () => loadToday().catch(() => {});
/** Take an item off Today at once while its action runs; `back` puts it back (it failed). */
export function actOnToday(id: string, back = false) {
  if (back) acted.delete(id);
  else acted.add(id);
  showToday();
}
/** The word each live session last had: Today is read again when one changes. */
const sessionWords = new Map<string, string>();
/** Whether an event changes what Today shows. */
function touchesToday(event: DaemonEvent): boolean {
  const type = event.type;
  if (type === 'sessions.changed') {
    const id = String(event.session);
    const word = sessionState({ state: String(event.state) }).label;
    const before = sessionWords.get(id);
    sessionWords.set(id, word);
    return before !== word;
  }
  if (type === 'sessions.ended') sessionWords.delete(String(event.session));
  return (
    /^research\.(done|kept|failed|state|removed|experiment|question)/.test(type) ||
    // 0.35: a thread with a teammate too (a question for you, a draft that is ready, an answer). 0.36: a goal.
    /^team\.(changed|comment|handoff|thread|goal)$/.test(type) ||
    type.startsWith('sessions.') ||
    type === 'mypi.summary' ||
    type === 'memory.changed' ||
    // 0.33: a project's answer on evidence, or a card's state, changed.
    type === 'evidence.changed'
  );
}
/** Load a run's snapshot and keep it fresh while mounted. */
export function useSnapshot(id: string): ResearchSnapshot | undefined {
  useEffect(() => {
    void refreshSnapshot(id);
  }, [id]);
  return useStore((s) => s.snapshots[id]);
}

let stop: (() => void) | undefined;
let lastSeq = 0;
function handle(event: DaemonEvent) {
  if (typeof event.seq === 'number') lastSeq = Math.max(lastSeq, event.seq);
  for (const listener of eventListeners) listener(event);
  const task = typeof event.task === 'string' ? event.task : undefined;
  if (event.type === 'reset' || touchesToday(event)) debounce('today', 800, refreshToday);
  if (event.type === 'reset') {
    void refreshTasks();
    void refreshInbox();
    for (const id of Object.keys(state.snapshots)) void refreshSnapshot(id);
    return;
  }
  if (event.type === 'research.activity') {
    const agent = event as unknown as AgentView & { agent: string };
    set({ activity: { ...state.activity, [agent.agent]: { ...agent, id: agent.agent } } });
    return;
  }
  if (!event.type.startsWith('research.')) return;
  debounce('tasks', 400, () => void refreshTasks());
  if (event.type.startsWith('research.question')) debounce('inbox', 200, () => void refreshInbox());
  if (task && state.snapshots[task])
    debounce(`snap:${task}`, 500, () => void refreshSnapshot(task));
}
/** Open the shared event stream (call once after the session starts). */
export function connect() {
  stop?.();
  stop = host().events(lastSeq, handle, (connected) => {
    set({ connected });
    if (connected) {
      void refreshTasks();
      void refreshInbox();
      void refreshToday();
    }
  });
}
