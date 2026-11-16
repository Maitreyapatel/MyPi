import { useEffect, useSyncExternalStore } from 'react';
import type {
  AgentView,
  DaemonEvent,
  QuestionView,
  ResearchSnapshot,
  TaskView,
} from '@mypi/shared';
import { api } from './api.js';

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
}
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('mypi.rail') ?? 'null') as State['rail'] | null;
  } catch {
    return null;
  }
})();
let state: State = {
  connected: false,
  tasks: [],
  snapshots: {},
  activity: {},
  inbox: [],
  rail: { open: saved?.open ?? innerWidth >= 1100, chat: saved?.chat ?? null, back: null },
};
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
export function setRail(patch: Partial<State['rail']>) {
  set({ rail: { ...state.rail, ...patch } });
  try {
    localStorage.setItem('mypi.rail', JSON.stringify({ ...state.rail, back: null }));
  } catch {
    /* private window */
  }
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
/** Load a run's snapshot and keep it fresh while mounted. */
export function useSnapshot(id: string): ResearchSnapshot | undefined {
  useEffect(() => {
    void refreshSnapshot(id);
  }, [id]);
  return useStore((s) => s.snapshots[id]);
}

let source: EventSource | undefined;
let lastSeq = 0;
function handle(event: DaemonEvent) {
  if (typeof event.seq === 'number') lastSeq = Math.max(lastSeq, event.seq);
  for (const listener of eventListeners) listener(event);
  const task = typeof event.task === 'string' ? event.task : undefined;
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
  source?.close();
  source = new EventSource(lastSeq ? `/api/events?since=${lastSeq}` : '/api/events', {
    withCredentials: true,
  });
  source.onopen = () => {
    set({ connected: true });
    void refreshTasks();
    void refreshInbox();
  };
  source.onerror = () => set({ connected: false });
  source.onmessage = (message) => {
    try {
      handle(JSON.parse(message.data as string) as DaemonEvent);
    } catch {
      /* ignore malformed */
    }
  };
}
