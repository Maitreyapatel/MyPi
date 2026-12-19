// Sessions from anywhere (0.18): what a browser sees of the Pi coding sessions on a computer, and
// the live channel between each Pi session's MyPi extension and the background service. Both are
// contracts between releases: fields are only added, and a page works with a computer two minor
// releases older (it learns the limits from `sessions/list`).

export const SESSIONS_VERSION = 1;
/** A session id: Pi's own, or another agent's with its prefix (`claude:<uuid>`, `codex:<id>`). */
export const SESSION_ID = /^(?:claude:|codex:)?[\w-]{4,80}$/;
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
/** The coding agent a session runs in (0.23). Absent means Pi, as before 0.23. */
export type SessionAgent = 'pi' | 'claude-code' | 'codex';
/**
 * What a page may do with a session (0.23). Absent means all a Pi session offers. A Claude Code
 * or Codex session in a terminal can only be watched; one started from a browser can do more.
 */
export interface SessionCan {
  /** Type into it. */
  send: boolean;
  /** "Send now": deliver a message while it works, rather than after. */
  steer: boolean;
  stop: boolean;
  /** Turn approvals on or off. */
  approvals: boolean;
  /** Continue it from a browser (`canContinue` says whether now). */
  continue: boolean;
}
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
  /**
   * The id of its project on that computer (0.29), with merged projects followed: the `scope` a
   * project's page has. Absent from an older computer, or when the folder is no project yet.
   */
  scope?: string;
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
  /** The agent it runs in (0.23); Pi when absent. */
  agent?: SessionAgent;
  /** What a page may do (0.23); everything when absent. */
  can?: SessionCan;
  /** Continuing it from a browser makes a labelled copy (it may still be open in a terminal). */
  continuesAsCopy?: boolean;
}
/** One agent the new-session form offers, in the `sessions/models` reply (0.23). */
export interface SessionAgentChoice {
  agent: SessionAgent;
  label: string;
  /** Installed, signed in and new enough to start sessions. */
  ready: boolean;
  /** When not ready: the one thing to do (`Sign in to Codex: codex login`). */
  why?: string;
  version?: string;
  /** Model ids as `agent/model` (`claude-code/opus`), with names to show. */
  models: { id: string; name: string }[];
  default: string | null;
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
  /** The agent it runs in (0.23); Pi when absent. A session host speaks for other agents. */
  agent?: SessionAgent;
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
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
/** A tool's output as the page first gets it: its start and end, and where the rest is. */
export interface SessionOutput {
  head: string;
  tail: string;
  /** The whole output's size in bytes; `cut` when head and tail leave some out. */
  bytes: number;
  cut: boolean;
  /** The session file entry holding it, for `sessions/output`. */
  entry: string;
}
/** One thing in a session's history, as the page shows it. */
export type SessionItem =
  | {
      kind: 'user';
      id: string;
      at: number;
      text: string;
      cut?: boolean;
      /** Typed from a browser: its label. */
      from?: string;
    }
  | {
      kind: 'assistant';
      id: string;
      at: number;
      text: string;
      thinking?: string;
      cut?: boolean;
      error?: string;
    }
  | {
      kind: 'tool';
      /** The tool call's id. */
      id: string;
      /** The entry of the message that made the call. */
      entry: string;
      at: number;
      name: string;
      label: string;
      args: string;
      argsCut?: boolean;
      output?: SessionOutput;
      error?: boolean;
      /**
       * The result of a call sent earlier (in an earlier page or batch): the page adds its output
       * to the item with the same id, keeping that item's label and arguments.
       */
      result?: true;
    }
  | { kind: 'marker'; id: string; at: number; text: string };
/** What is in progress in a watched session (not yet in its file). */
export interface SessionLive {
  text?: string;
  thinking?: string;
  tools?: {
    id: string;
    name: string;
    label: string;
    args?: string;
    tail?: string;
    done?: boolean;
    error?: boolean;
  }[];
}
/** A tool call in a few words, the same live and in history: `bash: npm test`, `edit: src/app.ts`. */
export function toolLabel(name: string, args: unknown, max = 100): string {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const detail = a.command ?? a.path ?? a.file_path ?? a.pattern ?? a.query ?? '';
  return plainText(detail ? `${name}: ${String(detail)}` : name)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
