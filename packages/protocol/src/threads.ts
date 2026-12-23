import { isAgentTime, isPlainId, isPlainText } from './agent.js';
import { hasHidden } from './evidence.js';
import { keyKind, LIMITS, PERSONAL_KEYS, UID } from './records.js';
import { findSecret, secretInPath } from './secrets.js';

/**
 * Threads (0.35, STEP3 A5, feature `threads`): what one person of a team asks another, through
 * their MyPis, and the answers. This file is the words both sides share: what goes over the wire,
 * its sizes, and which move of a thread is allowed. It is pure: no network, no storage.
 *
 * A thread is between two people, whatever else a server holds: the `asker`, who started it, and
 * the `owner`, whose MyPi was asked. Nobody else sees it, the team's owner included.
 *
 * | Route (`/v1` for computers, `/app/api` for the dashboard) | Body | Answer |
 * | --- | --- | --- |
 * | `GET teams/:team/agents` | | `TeamAgentsAnswer` |
 * | `PUT teams/:team/agent` | `TeamAgentBody` | `TeamAgentAnswer` |
 * | `POST teams/:team/threads` | `ThreadBody` | `ThreadDetail` |
 * | `GET threads?since=` | | `ThreadsAnswer` |
 * | `GET threads/:thread` | | `ThreadDetail` |
 * | `POST threads/:thread/messages` | `MessageBody` | `ThreadDetail` |
 * | `POST threads/:thread/claim` | `ClaimBody` | `ClaimAnswer` |
 * | `POST threads/:thread/state` | `StateBody` | `ThreadDetail` |
 * | `POST threads/:thread/seen` | `SeenBody` | `SeenAnswer` |
 * | `DELETE threads/:thread/messages/:message` | | `ThreadDetail` |
 * | `DELETE threads/:thread` | | `{ ok: true }` |
 */
export const THREAD_LIMITS = {
  /** Characters of one message, of a title, and of a project's name in a source. */
  text: 4000,
  title: 120,
  project: 200,
  /** Characters of a file's path in a source. A quoted note is as long as a note may be. */
  path: 300,
  note: LIMITS.noteText,
  /** Sources under one message. */
  sources: 20,
  /** Messages in one thread. */
  messages: 200,
  /** New threads one person may start in an hour, and in a day. */
  perHour: 30,
  perDay: 300,
  /** How long a computer holds a thread it is answering. It may ask again before that. */
  claimMs: 6 * 60_000,
} as const;

/** `ask`: a question. `work`: something to get done, as a pull request. */
export const THREAD_KINDS = ['ask', 'work'] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];
/**
 * Where a thread is. `waiting`: for the owner's computer. `passed`: to its person. `answered`.
 * Only for work: `working` (a run is at it), `checked` (its check passed), `proposed` (a pull
 * request is open; the message with its address moves it there, the one thing a MyPi writes about
 * work), `declined` ("Not now"), `failed`. `closed` is the end.
 */
export const THREAD_STATES = [
  'waiting',
  'passed',
  'answered',
  'working',
  'checked',
  'proposed',
  'declined',
  'failed',
  'closed',
] as const;
export type ThreadState = (typeof THREAD_STATES)[number];
/** Who wrote a message: the person, or their MyPi. */
export const THREAD_VIAS = ['person', 'mypi'] as const;
export type ThreadVia = (typeof THREAD_VIAS)[number];

/** Ids are made by the sender, so a message sent twice is there once. */
export const THREAD_ID = /^th_[\w-]{16,60}$/;
export const MESSAGE_ID = /^tm_[\w-]{16,60}$/;
/** The id of a thread's first message, which comes with the thread and has no id of its own. */
export const firstMessageId = (thread: string) => `tm_${thread.slice(3)}`;
/** What a thread is called: the first line of its first message that says something. */
export function threadTitle(text: string): string {
  const line =
    text
      .split('\n')
      .map((part) => part.replace(/\s+/g, ' ').trim())
      .find((part) => part) ?? '';
  if (line.length <= THREAD_LIMITS.title) return line;
  let title = '';
  // Whole characters only: one outside the first 65,536 is two units long.
  for (const letter of line) {
    if (title.length + letter.length > THREAD_LIMITS.title - 1) break;
    title += letter;
  }
  return `${title.trimEnd()}…`;
}

/**
 * What an answer came from. A shared note is quoted, with its project's name and when it was
 * learned. `own` is one of the person's own notes, `page` their page: they carry nothing else, so
 * a private note's words or id cannot be put there by mistake. `file` is a path in the project.
 */
export type ThreadSource =
  | { kind: 'note'; uid: string; project: string; text: string; at: number }
  | { kind: 'own' }
  | { kind: 'page' }
  | { kind: 'file'; path: string };
export interface ThreadMessage {
  id: string;
  /** The person who wrote it, or whose MyPi did. */
  author: string;
  via: ThreadVia;
  text: string;
  sources: ThreadSource[];
  at: number;
}
export interface Thread {
  id: string;
  team: string;
  asker: string;
  owner: string;
  askerName: string;
  ownerName: string;
  kind: ThreadKind;
  /** The key of the project it is about, as the asker named it, or null. */
  project: string | null;
  title: string;
  state: ThreadState;
  created: number;
  updated: number;
  /**
   * The number of its last change among the caller's own: every change of a thread has one for each of
   * the two, and they say nothing of each other. The same on all of the caller's computers and the
   * dashboard, as the cursor of `GET threads` is, which only grows.
   */
  seq: number;
  /**
   * The `seq` up to which the caller has looked, 0 if never. It is the caller's own: the other person
   * never learns it. It is the same on all their computers and the dashboard.
   */
  seen: number;
}
export interface ThreadDetail extends Thread {
  messages: ThreadMessage[];
}
/**
 * Start a thread with `to`, a person of the team. `project` is a project's key. The asker may name
 * one they cannot read, so a server never says whether it knows it.
 */
export interface ThreadBody {
  id: string;
  to: string;
  kind: ThreadKind;
  text: string;
  project?: string;
}
export interface MessageBody {
  id: string;
  text: string;
  via: ThreadVia;
  sources?: ThreadSource[];
}
/**
 * The rules this computer would answer by. `stamp`: the newest `at` of all of them and the page.
 * `rules`: the print of all of them (`rulesPrint`), those taken back included.
 *
 * The server refuses a claim whose print is not the one it works out itself, with `old-rules`: from
 * the caller's own records of kind `agent` in their `me:` project, each as its uid, `data.at` and
 * `deleted`, the deleted ones included. When it holds no such record at all (a team edition, or a
 * person whose computers do not sync notes about them), it compares with the print that came last
 * with the newest stamp in `TeamAgentBody`. A computer that is refused syncs and asks again.
 */
export interface ClaimBody {
  stamp: number;
  rules: string;
}
/** `reads`: the server's ids of the projects of this team that the asker can read. */
export interface ClaimAnswer {
  until: number;
  reads: string[];
}
/**
 * Move a thread. `from` is the state the sender saw: when the thread has moved on since, nothing
 * changes and the refusal's code is `moved-on`.
 */
export interface StateBody {
  from: ThreadState;
  state: ThreadState;
}
/**
 * "I have looked at the thread as it was at `seq`." A number past the thread's own counts as that one.
 * It never goes back, and it is no change of the thread: `updated` and `seq` stay, and `GET threads`
 * does not list the thread for it. The live event goes to the caller's own computers only. They read
 * the thread again when `GET threads` has nothing new of it.
 */
export interface SeenBody {
  seq: number;
}
export interface SeenAnswer {
  seen: number;
}
/** Why a body is not a `SeenBody`, or null. */
export const seenProblem = (body: unknown): string | null => {
  const seq = fields(body, ['seq'])?.seq;
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0
    ? null
    : 'Say up to which change you looked: { seq }.';
};
/** The threads that changed since a cursor, on either side, and the cursor to send next time. */
export interface ThreadsAnswer {
  threads: ThreadDetail[];
  /** Threads that were deleted since, when the server knows. */
  gone?: string[];
  cursor: number;
  more: boolean;
  /** The server's data epoch (see InfoResponse.epoch): a new one starts the cursor again. */
  epoch?: string;
}
/**
 * Your own switch for one team, with the stamp and the print of your rules (as in `ClaimBody`). The
 * newest stamp stays, with the print that came with it: a body with an older one changes neither.
 */
export interface TeamAgentBody {
  on: boolean;
  answers: boolean;
  code: boolean;
  work: boolean;
  stamp: number;
  rules: string;
}
/** The stamp the server has now: a computer with an older one syncs first. */
export interface TeamAgentAnswer {
  stamp: number;
}
/** What a teammate may know of someone's MyPi: whether it is on, and what it takes. */
export interface TeamAgent {
  id: string;
  name: string;
  on: boolean;
  answers: boolean;
  work: boolean;
}
export interface TeamAgentsAnswer {
  people: TeamAgent[];
}
/** The live event `thread`, to the thread's two people only. It carries the id and nothing else. */
export interface ThreadEvent {
  id: string;
}
/**
 * The `code` of a refusal a computer acts on by itself. `old-rules`: its rules are not the person's
 * newest (see `ClaimBody`), so it syncs and asks again. `claimed`: another of their computers has it.
 * `moved-on`: the thread is no longer in the state the sender saw, or what its asker reads has changed
 * since it was claimed: an answer is begun again, with a new claim. `off`: that MyPi is not on.
 * `CLOCK_AHEAD` is one more, for a stamp from the future.
 */
export const THREAD_CODES = {
  oldRules: 'old-rules',
  claimed: 'claimed',
  movedOn: 'moved-on',
  off: 'off',
} as const;

/**
 * Who may make a move. `asker` and `owner`: that person, from any page or terminal. `computer`: the
 * owner's own computer, for what only it can do or know, also after its person pressed a button
 * there. A call from a computer (`/v1`) by the owner is both `owner` and `computer`; the dashboard
 * is `owner` only.
 */
export type ThreadActor = 'asker' | 'owner' | 'computer';
export interface ThreadMove {
  from: ThreadState;
  to: ThreadState;
  by: readonly ThreadActor[];
  /** Only for this kind of thread. Left out: for both. */
  kind?: ThreadKind;
}
/** Every move a thread may make. What is not here is refused. */
export const THREAD_MOVES: readonly ThreadMove[] = [
  // The owner's computer answers a question by itself, or passes it to its person. Work always
  // goes to the person, and so does what the computer could not do.
  { from: 'waiting', to: 'answered', by: ['owner', 'computer'], kind: 'ask' },
  { from: 'waiting', to: 'answered', by: ['owner'], kind: 'work' },
  { from: 'waiting', to: 'passed', by: ['computer'] },
  { from: 'passed', to: 'answered', by: ['owner'] },
  // An answer taken back: it waits for its person again.
  { from: 'answered', to: 'passed', by: ['owner'] },
  // The asker writes again.
  { from: 'passed', to: 'waiting', by: ['asker'] },
  { from: 'answered', to: 'waiting', by: ['asker'] },
  { from: 'proposed', to: 'waiting', by: ['asker'], kind: 'work' },
  { from: 'declined', to: 'waiting', by: ['asker'], kind: 'work' },
  { from: 'failed', to: 'waiting', by: ['asker'], kind: 'work' },
  // The person says "Not now", also about work that is done but not proposed yet.
  { from: 'waiting', to: 'declined', by: ['owner'], kind: 'work' },
  { from: 'passed', to: 'declined', by: ['owner'], kind: 'work' },
  { from: 'checked', to: 'declined', by: ['owner'], kind: 'work' },
  // They press Start on their computer: the first time, after "Not now", or for another try.
  { from: 'passed', to: 'working', by: ['computer'], kind: 'work' },
  { from: 'declined', to: 'working', by: ['computer'], kind: 'work' },
  { from: 'failed', to: 'working', by: ['computer'], kind: 'work' },
  { from: 'checked', to: 'working', by: ['computer'], kind: 'work' },
  { from: 'working', to: 'checked', by: ['computer'], kind: 'work' },
  { from: 'working', to: 'failed', by: ['computer'], kind: 'work' },
  // They stopped the run: that is "Not now", said by the computer that knows of it.
  { from: 'working', to: 'declined', by: ['computer'], kind: 'work' },
  { from: 'checked', to: 'proposed', by: ['computer'], kind: 'work' },
  // Either person may end it, wherever it is. A closed thread stays closed.
  ...THREAD_STATES.filter((state) => state !== 'closed').map(
    (from): ThreadMove => ({
      from,
      to: 'closed',
      by: ['asker', 'owner'],
      ...(['waiting', 'passed', 'answered'].includes(from) ? {} : { kind: 'work' as const }),
    }),
  ),
];
/** Whether a thread of this kind may go from one state to another, for a caller who is `by`. */
export const mayMove = (
  kind: ThreadKind,
  from: ThreadState,
  to: ThreadState,
  by: ThreadActor | readonly ThreadActor[],
): boolean => {
  const actors = typeof by === 'string' ? [by] : by;
  return THREAD_MOVES.some(
    (move) =>
      move.from === from &&
      move.to === to &&
      (!move.kind || move.kind === kind) &&
      move.by.some((actor) => actors.includes(actor)),
  );
};

const has = <T>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);
/** The plain object in `value` when it has only these fields, else null. */
function fields(value: unknown, names: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.keys(value).every((key) => names.includes(key))
    ? (value as Record<string, unknown>)
    : null;
}
function textProblem(text: unknown): string | null {
  if (typeof text !== 'string' || !text.trim()) return 'Write a message first.';
  if (text.length > THREAD_LIMITS.text)
    return `A message has at most ${THREAD_LIMITS.text.toLocaleString('en-US')} characters.`;
  if (!isPlainText(text, THREAD_LIMITS.text))
    return 'The message holds a control character or one that hides text.';
  const secret = findSecret(text);
  return secret ? `Not sent: it seems to contain ${secret}.` : null;
}
/** Why one source cannot be sent, or null. */
export function sourceProblem(value: unknown): string | null {
  const bad = 'A source of the message is not valid.';
  const kind = (value as { kind?: unknown } | null | undefined)?.kind;
  if (kind === 'own' || kind === 'page')
    return fields(value, ['kind']) ? null : `A source of kind "${kind}" says nothing else.`;
  if (kind === 'file') {
    const source = fields(value, ['kind', 'path']);
    const path = source?.path;
    if (typeof path !== 'string' || !path || path.length > THREAD_LIMITS.path) return bad;
    if (hasHidden(path) || path.startsWith('/') || path.split('/').includes('..')) return bad;
    const secret = secretInPath(path);
    return secret ? `Not sent: a file's path seems to contain ${secret}.` : null;
  }
  const source = kind === 'note' ? fields(value, ['kind', 'uid', 'project', 'text', 'at']) : null;
  if (!source) return bad;
  const { uid, project, text, at } = source;
  if (typeof uid !== 'string' || !UID.test(uid) || !isAgentTime(at)) return bad;
  if (typeof project !== 'string' || !project.trim() || project.length > THREAD_LIMITS.project)
    return bad;
  if (typeof text !== 'string' || !text.trim() || hasHidden(project)) return bad;
  if (!isPlainText(text, THREAD_LIMITS.note)) return bad;
  const secret = findSecret(text) ?? findSecret(project);
  return secret ? `Not sent: a source seems to contain ${secret}.` : null;
}
/**
 * Why a message cannot be sent, in one sentence, or null. `by`, when the caller knows it, is whose
 * message it is: only the owner's say where they come from.
 */
export function messageProblem(body: unknown, by?: 'asker' | 'owner'): string | null {
  const message = fields(body, ['id', 'text', 'via', 'sources']);
  if (!message) return 'A message is { id, text, via, sources }.';
  if (typeof message.id !== 'string' || !MESSAGE_ID.test(message.id))
    return 'The message id is not valid.';
  if (!has(THREAD_VIAS, message.via)) return 'Say who wrote it: person or mypi.';
  const problem = textProblem(message.text);
  if (problem) return problem;
  if (message.sources === undefined) return null;
  if (!Array.isArray(message.sources) || message.sources.length > THREAD_LIMITS.sources)
    return `A message names at most ${THREAD_LIMITS.sources} sources.`;
  if (by === 'asker' && message.sources.length) return 'Only an answer names its sources.';
  for (const source of message.sources) {
    const wrong = sourceProblem(source);
    if (wrong) return wrong;
  }
  return null;
}
/** Why a thread cannot be started with this body, in one sentence, or null. */
export function threadBodyProblem(body: unknown): string | null {
  const thread = fields(body, ['id', 'to', 'kind', 'text', 'project']);
  if (!thread) return 'A new thread is { id, to, kind, text, project }.';
  if (typeof thread.id !== 'string' || !THREAD_ID.test(thread.id))
    return 'The thread id is not valid.';
  if (!isPlainId(thread.to)) return 'Say which teammate it is for.';
  if (!has(THREAD_KINDS, thread.kind)) return 'A thread is to ask or to request work.';
  if (thread.project !== undefined) {
    const kind = typeof thread.project === 'string' ? keyKind(thread.project) : null;
    if (!kind || PERSONAL_KEYS.includes(kind) || secretInPath(thread.project as string))
      return 'That is not a project a thread can be about.';
  }
  return textProblem(thread.text);
}
