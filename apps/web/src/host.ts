// Where the page gets its data. On the computer (`mypi ui`): the local background service. In the
// cloud: that computer's MyPi through the server, signed by this browser's paired key. The pages
// only ever talk to the host.
import type { DaemonEvent } from '@mypi/shared';

export interface WebHost {
  kind: 'local' | 'remote';
  /** Begin: true when the page may go on (local: the one-time link was still good). */
  start(): Promise<boolean>;
  /** Call a daemon route, e.g. call('memory/list', { all: true }); failures throw ApiError. */
  call(route: string, body: unknown): Promise<unknown>;
  /**
   * Live events, starting after `since` (a sequence number, 0 for now); `onState` says when the
   * page is connected. Returns a function that stops them.
   */
  events(
    since: number,
    onEvent: (event: DaemonEvent) => void,
    onState: (connected: boolean) => void,
  ): () => void;
  /** Whether this host offers a route (the cloud leaves out what only the computer may do). */
  can(route: string): boolean;
  /** Whether a setting can be changed from here. */
  canSet(setting: string): boolean;
  /** A storage key of this host's own (several computers share the cloud's origin). */
  storageKey(name: string): string;
  /** The computer's name, when the page is not on it. */
  computer?: string;
  /**
   * One feed other than the events (0.18: `session`). `args` is read again on every
   * (re)subscription, so the page resumes from what it has. Missing on older cloud pages: the
   * page then reads the session again every few seconds instead.
   */
  feed?(
    topic: string,
    args: () => Record<string, unknown>,
    onEvent: (event: Record<string, unknown>) => void,
    onState: (connected: boolean) => void,
  ): () => void;
  /**
   * Shown inside another app's navigation (MyPi Cloud's sidebar): no top bar of its own, and its
   * Team and Help pages are the other app's (`teams` and `docs` are where they live there).
   */
  embedded?: { teams: string; docs: string };
}
let current: WebHost | undefined;
export const setHost = (host: WebHost) => void (current = host);
export function host(): WebHost {
  if (!current) throw new Error('The page has no host yet.');
  return current;
}
/** localStorage that is never essential: a private window or a full disk just forgets. */
export const remember = {
  get<T>(name: string): T | null {
    try {
      return JSON.parse(localStorage.getItem(host().storageKey(name)) ?? 'null') as T | null;
    } catch {
      return null;
    }
  },
  set(name: string, value: unknown) {
    try {
      localStorage.setItem(host().storageKey(name), JSON.stringify(value));
    } catch {
      /* private window */
    }
  },
};
