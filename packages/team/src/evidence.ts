import {
  cachedProjectIdentity,
  evidenceChoice,
  EVIDENCE_POSTS,
  getMeta,
  setEvidenceChoice,
  setMeta,
  type EvidencePost,
  type Memory,
} from '@mypi/memory';
import {
  cardStatus,
  errorMessage,
  EVIDENCE_NOT_PUSHED,
  evidenceProblem,
  keyKind,
  localProjectId,
  sha256,
  UserError,
  type CardNow,
  type CardStatus,
  type EvidencePostAnswer,
  type EvidencePostBody,
  type EvidenceStateAnswer,
  type EvidenceV1,
} from '@mypi/shared';
import { TeamError, type TeamApi } from './api.js';
import type { TeamSync } from './sync.js';

/**
 * Evidence on pull requests (0.33, STEP1 E3 and E4): the person's answer for each project, the
 * one function that decides whether anything is sent, and sending.
 *
 * **Nothing leaves the computer until its person said so for that project (T14).** Every path
 * that sends a card calls `sendEvidence`, which asks `maySend` first; `postEvidence`, the one call
 * to the server's posting route, sits behind it. A test reads the source to hold that.
 */

/** `yes`: send by itself ("always"). `ask`: only when the person asks now. `no`: never. */
export type May = 'yes' | 'ask' | 'no';
/** Why nothing may be sent for a project. */
export type Off =
  /** The person said never, for this project or for every project without an answer. */
  | 'never'
  /** The project does not sync to a MyPi server, or this computer is signed out of it. */
  | 'no-server'
  /** Its key is no git address (no remote), so it has no pull requests. */
  | 'no-repository'
  /** Its server does not post cards (it lists no `evidence-post`). */
  | 'not-offered';

/** A project's answer and what it means here (`evidence/choice`). */
export interface EvidenceChoice {
  /** The local project id, its name, and its key such as `github.com/acme/api`. */
  project: string | null;
  name: string | null;
  /** This project's own answer; null when the person was never asked. */
  choice: EvidencePost | null;
  /** The `evidence-post` setting: the answer for projects without one of their own. */
  default: EvidencePost;
  /** The one-time question is open: posting is possible here and the person never answered. */
  open: boolean;
  /** The project syncs to a MyPi server this computer is signed in to. */
  connected: boolean;
  /** That server posts cards. */
  offered: boolean;
  may: May;
  off: Off | null;
}

/** The server's last known state of a card of this person, for one project and branch. */
export interface Posted {
  /** `refused`: the server said no, in `message`; `retry` when that passes by itself. */
  state: 'posted' | 'waiting' | 'refused';
  status: CardStatus | null;
  pr: number | null;
  url: string | null;
  /** The server turned it partial after a push, and no card was sent since. */
  marked: boolean;
  /** The pull request's newest commit, when the server said. */
  head: string | null;
  message?: string;
  retry?: boolean;
  at: number;
}
/** What this computer keeps for one project and branch. */
export interface Kept {
  project: string;
  branch: string;
  /** Where the card was built, so a refresh can build it again: a folder, or a run. */
  cwd: string | null;
  run: string | null;
  /** The hash of what was sent last (the record without `made`, and the code it was judged on). */
  sent: string | null;
  sentAt: number | null;
  /** Built after "ask each time" and not sent: its hash, waiting for the person's yes. */
  ready: string | null;
  /** The word, as this computer judged the card it built last. */
  status: CardStatus;
  posted: Posted | null;
  /** The pull request head of a marked card that was refreshed already (each marking once). */
  refreshed: string | null;
  /** When the server's state was last read. */
  checked: number | null;
  at: number;
}

/** Why `sendEvidence` sent nothing. */
export type Held =
  | Off
  /** The one-time question is open: the person answers it first (`mypi evidence`). */
  | 'question'
  /** "Ask each time": only the person's own act sends. */
  | 'ask'
  /** There is no evidence of the work. */
  | 'nothing'
  /** The card says "none": MyPi never posts one by itself. */
  | 'none'
  /** The card was judged against the record alone, or names no branch: no code to show for. */
  | 'no-code'
  /** The record is not one a server takes (`message` says why). */
  | 'not-valid';
export type EvidenceSent =
  | { state: 'posted'; status: CardStatus; pr: number; url: string; same: boolean }
  | { state: 'waiting'; same: boolean }
  | { state: 'refused'; message: string; retry: boolean; same: boolean }
  | { state: 'held'; why: Held; message?: string };

const STORE = 'evidence.posts';
/** Entries kept at most; the oldest go first. */
const KEEP = 300;

const isPost = (value: unknown): value is EvidencePost =>
  (EVIDENCE_POSTS as readonly unknown[]).includes(value);
/** The answer for projects without one of their own (the `evidence-post` setting). */
export function defaultPost(memory: Memory): EvidencePost {
  const value = (memory.settings() as { evidencePost?: unknown }).evidencePost;
  return isPost(value) ? value : 'ask';
}
/** The local project a record is about: its repository's, when that is a git address. */
export function projectOf(e: EvidenceV1 | null): string | null {
  return e?.repo && keyKind(e.repo) === 'address' ? localProjectId(e.repo) : null;
}

function decide(sync: TeamSync, project: string | null): EvidenceChoice {
  const { memory } = sync.options;
  const choice = project ? evidenceChoice(memory.db, project) : null;
  const fallback = defaultPost(memory);
  const post = choice ?? fallback;
  const team = project ? sync.teamOf(project) : null;
  const connected = !!team && !!sync.api;
  const offered = connected && sync.features.has('evidence-post');
  const off: Off | null =
    post === 'never'
      ? 'never'
      : !connected
        ? 'no-server'
        : keyKind(String(team!.remote)) !== 'address'
          ? 'no-repository'
          : !offered
            ? 'not-offered'
            : null;
  const may: May = off ? 'no' : post === 'always' ? 'yes' : 'ask';
  return {
    project,
    name: team ? String(team.name) : null,
    choice,
    default: fallback,
    open: may === 'ask' && choice === null,
    connected,
    offered,
    may,
    off,
  };
}
/**
 * **The one function that decides** whether evidence of a project may leave this computer:
 * `no` when the person said never (for it, or for every project without an answer), when the
 * project has no team server or is no repository, or when its server does not post cards; `yes`
 * after "always"; else `ask`, which only the person's own act turns into a post.
 */
export function maySend(sync: TeamSync, project: string | null): May {
  return decide(sync, project).may;
}
/** A project's answer and what it means here, for the routes and pages. */
export function evidenceChoiceOf(sync: TeamSync, project: string | null): EvidenceChoice {
  return decide(sync, project);
}

/** What this computer keeps of what it sent, by project and branch. */
export function keptPosts(memory: Memory): Record<string, Kept> {
  return getMeta<Record<string, Kept>>(memory.db, STORE) ?? {};
}
const keyOf = (project: string, branch: string) => `${project} ${branch}`;
export function keptPost(memory: Memory, project: string, branch: string): Kept | null {
  return keptPosts(memory)[keyOf(project, branch)] ?? null;
}
/** Change what is kept for one project and branch (made when there is none). */
export function keepPost(
  memory: Memory,
  project: string,
  branch: string,
  change: Partial<Kept>,
): Kept {
  const all = keptPosts(memory);
  const key = keyOf(project, branch);
  const next: Kept = {
    project,
    branch,
    cwd: null,
    run: null,
    sent: null,
    sentAt: null,
    ready: null,
    status: 'none',
    posted: null,
    refreshed: null,
    checked: null,
    ...all[key],
    ...change,
    at: Date.now(),
  };
  all[key] = next;
  const keys = Object.keys(all);
  if (keys.length > KEEP)
    for (const old of keys.sort((a, b) => all[a]!.at - all[b]!.at).slice(0, keys.length - KEEP))
      delete all[old];
  setMeta(memory.db, STORE, all);
  return next;
}

/** The code a card was judged on, as the server takes it. */
const nowBody = (now: CardNow & { by: 'computer' }): EvidencePostBody['now'] => ({
  head: now.head,
  files: now.files,
  total: now.total,
});
/**
 * What identifies a card's content: the record without the time it was made, and the code it
 * was judged on. The same work built twice has the same hash; a new check or edit changes it.
 */
export function evidenceHash(e: EvidenceV1, now: CardNow): string {
  return sha256(
    JSON.stringify({ e: { ...e, made: 0 }, now: now.by === 'computer' ? nowBody(now) : now }),
  );
}

export interface SendInput {
  evidence: EvidenceV1 | null;
  now: CardNow;
  /** `person`: the person asks now (`mypi evidence`, a page). `refresh`: MyPi by itself. */
  by: 'person' | 'refresh';
  /** The pull request the person named. */
  pr?: number;
  /** Where it was built, so a refresh can build it again. */
  from?: { cwd?: string | null; run?: string | null };
  /** Send even when the same was sent: the server marked the card partial since. */
  again?: boolean;
}
/**
 * Send one card to the project's server, which posts it on the branch's pull request (or keeps
 * it until one opens). It asks `maySend` first, and runs `evidenceProblem` again. The same
 * content is not sent twice; a refusal that passes by itself (not pushed yet, the server out of
 * reach) is tried again at the next refresh, any other only when something changed or the
 * person asks again.
 */
export async function sendEvidence(sync: TeamSync, input: SendInput): Promise<EvidenceSent> {
  const e = input.evidence;
  if (!e) return { state: 'held', why: 'nothing' };
  const project = projectOf(e);
  const may = maySend(sync, project);
  if (may === 'no') return { state: 'held', why: decide(sync, project).off ?? 'no-server' };
  if (may === 'ask' && input.by !== 'person') return { state: 'held', why: 'ask' };
  if (input.by === 'person' && decide(sync, project).open)
    return { state: 'held', why: 'question' };
  const status = cardStatus(e, input.now).status;
  // MyPi never posts a "none" card by itself: only the person's own act may (STEP1 E4).
  if (input.by !== 'person' && status === 'none') return { state: 'held', why: 'none' };
  if (input.now.by !== 'computer' || !e.branch) return { state: 'held', why: 'no-code' };
  const problem = evidenceProblem(e);
  if (problem) return { state: 'held', why: 'not-valid', message: problem };

  // One send at a time for a branch: the person's and a refresh never cross.
  const branch = e.branch;
  const now = input.now;
  const key = keyOf(project!, branch);
  const before = sending.get(key) ?? Promise.resolve();
  const turn = before.then(() => send(sync, input, { e, branch, now, project: project!, status }));
  const tail = turn.catch(() => undefined);
  sending.set(key, tail);
  void tail.then(() => sending.get(key) === tail && sending.delete(key));
  return turn;
}
const sending = new Map<string, Promise<unknown>>();
interface Sending {
  e: EvidenceV1;
  branch: string;
  now: CardNow & { by: 'computer' };
  project: string;
  status: CardStatus;
}
async function send(sync: TeamSync, input: SendInput, card: Sending): Promise<EvidenceSent> {
  const { memory } = sync.options;
  const { e, branch, now, project, status } = card;
  // Asked again at its turn: the answer may have changed while it waited.
  const may = maySend(sync, project);
  if (may === 'no') return { state: 'held', why: decide(sync, project).off ?? 'no-server' };
  if (may === 'ask' && input.by !== 'person') return { state: 'held', why: 'ask' };
  const team = sync.teamOf(project);
  const api = sync.api;
  if (!team || !api) return { state: 'held', why: 'no-server' };
  const hash = evidenceHash(e, now);
  const kept = keptPost(memory, project, branch);
  const last = kept?.posted;
  const same = kept?.sent === hash && !input.again && !last?.marked;
  if (same && last) {
    if (last.state === 'posted' && last.pr !== null && last.url !== null)
      return { state: 'posted', status: last.status ?? status, pr: last.pr, url: last.url, same };
    if (last.state === 'waiting') return { state: 'waiting', same };
    if (input.by === 'refresh' && !last.retry)
      return { state: 'refused', message: last.message ?? '', retry: false, same };
  }
  const from = {
    cwd: input.from?.cwd ?? kept?.cwd ?? null,
    run: input.from?.run ?? kept?.run ?? null,
  };
  let posted: Posted;
  let sent: EvidenceSent;
  try {
    const answer = await postEvidence(api, String(team.id), {
      evidence: e,
      now: nowBody(now),
      ...(input.pr ? { pr: input.pr } : {}),
    });
    posted =
      answer.state === 'posted'
        ? {
            state: 'posted',
            status: answer.status,
            pr: answer.pr,
            url: answer.url,
            marked: false,
            head: null,
            at: Date.now(),
          }
        : {
            state: 'waiting',
            status: null,
            pr: null,
            url: null,
            marked: false,
            head: null,
            at: Date.now(),
          };
    sent =
      answer.state === 'posted'
        ? { state: 'posted', status: answer.status, pr: answer.pr, url: answer.url, same: false }
        : { state: 'waiting', same: false };
  } catch (error) {
    const status = error instanceof TeamError ? error.status : 0;
    const code = error instanceof TeamError ? error.code : undefined;
    // Not pushed yet, the server out of reach or busy: each passes by itself.
    const retry = code === EVIDENCE_NOT_PUSHED || status === 0 || status === 429 || status >= 500;
    const message = errorMessage(error);
    posted = {
      state: 'refused',
      status: null,
      pr: last?.pr ?? null,
      url: last?.url ?? null,
      marked: false,
      head: null,
      message,
      retry,
      at: Date.now(),
    };
    sent = { state: 'refused', message, retry, same: false };
  }
  keepPost(memory, project, branch, {
    ...from,
    sent: hash,
    sentAt: Date.now(),
    ready: null,
    status,
    posted,
  });
  sync.options.emit('evidence.changed', { project, branch });
  return sent;
}

/**
 * The one call to the server's posting route. Call it only from `sendEvidence`, behind
 * `maySend`: a test reads the source and fails on any other caller.
 */
async function postEvidence(
  api: TeamApi,
  team: string,
  body: EvidencePostBody,
): Promise<EvidencePostAnswer> {
  const answer = await api.post<EvidencePostAnswer>(
    `projects/${encodeURIComponent(team)}/evidence`,
    body,
  );
  if (answer?.state === 'waiting') return { state: 'waiting' };
  if (
    answer?.state === 'posted' &&
    ['complete', 'partial', 'none'].includes(answer.status) &&
    Number.isInteger(answer.pr) &&
    typeof answer.url === 'string'
  )
    return { state: 'posted', status: answer.status, pr: answer.pr, url: answer.url };
  throw new TeamError(502, 'The server answered in a way this MyPi does not read.');
}

/** The server's card of this person for a branch (reading only). Null when it cannot say. */
export async function evidenceState(
  sync: TeamSync,
  project: string,
  branch: string,
): Promise<EvidenceStateAnswer | null> {
  const team = sync.teamOf(project);
  if (!team || !sync.api || !sync.features.has('evidence-post')) return null;
  try {
    const answer = await sync.api.get<EvidenceStateAnswer>(
      `projects/${encodeURIComponent(String(team.id))}/evidence?branch=${encodeURIComponent(branch)}`,
    );
    return answer && typeof answer.state === 'string' ? answer : null;
  } catch (error) {
    if (error instanceof TeamError && error.status === 404)
      return {
        state: 'none',
        status: null,
        why: [],
        pr: null,
        url: null,
        head: null,
        marked: false,
      };
    return null;
  }
}

/** A project named in a body: its id, or the project of a folder. */
export function projectIn(memory: Memory, b: Record<string, unknown>): string {
  if (typeof b.project === 'string' && b.project) return b.project;
  if (typeof b.cwd === 'string' && b.cwd) return cachedProjectIdentity(b.cwd).id;
  throw new UserError('Say which project: give a folder in it.', undefined, 'BAD_REQUEST');
}
/** Keep the person's answer for a project. */
export function chooseEvidence(sync: TeamSync, project: string, post: unknown) {
  if (!isPost(post))
    throw new UserError(`"${String(post)}" is not an answer.`, 'Use always, ask or never.');
  setEvidenceChoice(sync.options.memory.db, project, post);
  sync.options.emit('evidence.changed', { project });
  return decide(sync, project);
}
