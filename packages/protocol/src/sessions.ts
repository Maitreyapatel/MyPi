// Sessions from anywhere (0.18): what a browser sees of the Pi coding sessions on a computer, and
// the live channel between each Pi session's MyPi extension and the background service. Both are
// contracts between releases: fields are only added, and a page works with a computer two minor
// releases older (it learns the limits from `sessions/list`).

export const SESSIONS_VERSION = 1;
/** What a session is doing now. */
export type SessionState =
  | 'idle'
  | 'thinking'
  | 'tool'
  | 'waiting'
  | 'compacting'
  | 'failed'
  | 'starting'
  | 'ended';
/** Where a session runs: a terminal `mypi`, a session started from a browser, or Pi elsewhere. */
export type SessionVia = 'terminal' | 'dashboard' | 'other';
/** What a live session waits for. */
export interface SessionWaiting {
  kind: 'approval' | 'dialog' | 'terminal';
  title: string;
}
/** One session as the Sessions page lists it. */
export interface SessionView {
  v: number;
  id: string;
  title: string;
  project: { name: string; root: string | null } | null;
  cwd: string | null;
  live: boolean;
  state: SessionState;
  /** The tool running now, in a few words (`bash: npm test`). */
  tool?: string;
  waiting?: SessionWaiting;
  via: SessionVia;
  /** Pi's mode in that process: `tui`, `rpc`, `json` or `print`. */
  mode?: string;
  model?: string;
  started: number;
  activity: number;
  /** Ask before commands and file changes. */
  approvals: boolean;
  /** Alert this person when it finishes, fails or waits. */
  notify: boolean;
  /** Messages waiting to be delivered when the current turn allows. */
  queued: number;
  /** Who started it from a browser (a browser's label). */
  startedBy?: string;
  /** Also open in another Pi process (two writers would mix up its history). */
  alsoOpen?: boolean;
  /** For a dashboard session: the command that continues it in a terminal. */
  terminal?: string;
  /** Whether it can be continued from a browser now. */
  canContinue: boolean;
  /** Why it ended (`stopped unexpectedly`, `idle`, …). */
  ended?: string;
}
/** Sizes and counts a page should expect (sent with `sessions/list`). */
export const SESSION_LIMITS = {
  /** One message typed from a browser. */
  text: 16 * 1024,
  /** Items in one page of history. */
  page: 200,
  /** One `sessions/output` part. */
  outputPart: 1024 * 1024,
  /** Sessions started from browsers that may run at once on one memory. */
  running: 3,
  /** Sessions a memory may start from browsers each day. */
  perDay: 20,
  /** Messages a session takes from browsers each minute. */
  sendsPerMinute: 30,
  /** Browsers watching one session at once. */
  watchers: 4,
} as const;
/** The live channel's version (frame `hello.v`); kept for two minor releases. */
export const LIVE_CHANNEL_VERSION = 1;
/** The kind in `Upgrade:` for a Pi session's channel, and for a session host's. */
export const LIVE_CHANNEL = 'mypi-live';
export const HOST_CHANNEL = 'mypi-host';
/** What a Pi session says first on its channel. */
export interface LiveHello {
  type: 'hello';
  v: number;
  session: string;
  /** Its session file (once Pi has written one). */
  file: string | null;
  cwd: string;
  mode: string;
  pid: number;
  model: string | null;
  /** Why it started: `startup`, `new`, `resume`, `fork` or `reload`. */
  reason: string;
  via: SessionVia;
  /** The session host that runs it (dashboard sessions). */
  host: string | null;
  /** Whether Pi loaded this project's own extensions and settings. */
  trusted: boolean;
  version: string;
}
/** A state change, sent always (a few a second at most). */
export interface LiveStateFrame {
  type: 'state';
  state: SessionState;
  tool?: string;
  waiting?: SessionWaiting;
  queued: number;
}
/** Remove characters that steer a terminal (escape codes, C1 controls); keep newlines and tabs. */
export const plainText = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
