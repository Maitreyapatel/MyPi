import { hasHidden } from './evidence.js';
import { isPlainId } from './agent.js';
import { findSecret, secretInPath } from './secrets.js';
import { unnamed } from './secret-files.js';

/**
 * A team's board (0.36, STEP4, feature `goals`): goals with a check, each owned by one person. This file is the contract
 * of a server, its dashboard and the computers: what a goal is, which column its card is in, and who may do what.
 *
 * | Call | Sends | Answers |
 * |---|---|---|
 * | `GET goals?since=CURSOR&reads=WORD` | | `GoalsAnswer` |
 * | `GET goals/:goal` | | `GoalDetail` |
 * | `POST projects/:id/goals` | `GoalBody` | `GoalDetail` |
 * | `POST goals/:goal/act` | `ActBody` | `GoalDetail` |
 * | `PUT goals/:goal/told` | `ToldBody` | `GoalDetail` |
 * | `PUT goals/:goal/follow` | `{ on }` | `{ ok: true }` |
 * | `DELETE goals/:goal` | | `{ ok: true }` |
 *
 * Nobody moves a card: its column follows from the facts (`columnOf`). A goal holds no code, no output of a command and
 * no number about a person.
 */
export const GOAL_LIMITS = {
  /** Characters of the sentence, of why it is worth doing, of a command, and of a number's name and unit. */
  text: 200,
  why: 300,
  command: 300,
  name: 80,
  unit: 16,
  branch: 200,
  /** Goals in one project, set aside and done ones too. */
  perProject: 2000,
  /** New goals one person may write in an hour, and in a day. */
  perHour: 60,
  perDay: 300,
  /** Lines of "what happened" that are kept of one goal. */
  events: 100,
  /** Without a sign of life for this long, Today asks its owner. */
  quietMs: 14 * 86_400_000,
  /** A done goal stands on the board this long. After that it is in the list of all. */
  doneMs: 14 * 86_400_000,
} as const;
/** Made by the sender, so that a goal sent twice is there once. */
export const GOAL_ID = /^g_[\w-]{16,60}$/;

/**
 * When a goal is done. `command`: it passes. `number`: it is reached; `target` null: any better is better. `look`: a
 * person looks at it, `who`, or whoever wrote the goal.
 *
 * `key`: the name by which MyPi finds and measures this number itself (`packages/research`, goals.ts). Whoever takes the
 * goal has their own MyPi do that, in their own copy: no instructions come from a teammate's computer.
 */
export type GoalCheck =
  | { kind: 'command'; command: string }
  | {
      kind: 'number';
      name: string;
      unit: string;
      direction: 'lower' | 'higher';
      target: number | null;
      now: number | null;
      noise: number | null;
      key?: string;
    }
  | { kind: 'look'; who?: string };
/** Where a goal came from: a person wrote it, MyPi found it by measuring, an agent proposed it, or a run began. */
export const GOAL_FROM = ['person', 'mypi', 'agent', 'run'] as const;
export type GoalFrom = (typeof GOAL_FROM)[number];
export interface GoalBody {
  id: string;
  text: string;
  why?: string;
  check: GoalCheck;
  from?: GoalFrom;
  /** Yours from the start: a run that began, or "I do it myself". */
  take?: boolean;
  /** For a teammate, who then finds it in their Today. */
  offer?: string;
}

/** How a check passed: in a fresh copy (a run), in a session on the owner's computer, or a person looked. */
export type PassedHow = 'fresh' | 'session' | 'look';
export interface GoalPassed {
  how: PassedHow;
  at: number;
  /** Who looked. */
  by?: string;
  /** The commit that holds what passed, once there is one. */
  commit?: string;
  /** Passed this many times, of so many. */
  of?: [number, number];
  value?: number;
}
/**
 * What a run is at, as long as it works. Once it ended only its id is left, with `ended`: its result stands in the project
 * under that id.
 */
export interface GoalRun {
  /** Its record in the project (`run`), and its live card. */
  uid: string;
  attempt?: number;
  of?: number;
  ended?: true;
}
export interface GoalPull {
  number: number;
  state: 'open' | 'merged' | 'closed';
  head: string;
  /** When its newest commit came. */
  headAt: number;
  /** Its newest commits before that one, as far as they were seen: a check of one of them says nothing of `head`. */
  was?: string[];
}
/** How many of those are kept. */
export const PULL_WAS = 20;
export interface Goal {
  id: string;
  /** The server's id of its project. */
  project: string;
  /** Its number in its team: `mypi board take 12`. */
  n: number;
  text: string;
  why: string | null;
  check: GoalCheck;
  from: GoalFrom;
  author: string;
  owner: string | null;
  /** To whom it is offered. It is theirs once they take it. */
  offered: string | null;
  /** When it was taken by the one who has it now. */
  taken: number | null;
  run: GoalRun | null;
  branch: string | null;
  passed: GoalPassed | null;
  /** The check failed last, at this time, with this number. */
  failed: { at: number; value?: number } | null;
  pull: GoalPull | null;
  done: { at: number; how: 'merged' | 'said'; by?: string } | null;
  /** Set aside: it is not on the board, and comes back when somebody wants it. */
  aside: { at: number; by: string } | null;
  created: number;
  /** The last sign of life: an act, a check, a commit. */
  updated: number;
  /** Grows with every change of any goal on this server. */
  seq: number;
}
/** What happened to a goal, for its page. `who` is null when nobody did it: a merge, a check. */
export interface GoalEvent {
  at: number;
  what:
    | GoalAct
    | 'made'
    | 'run'
    | 'run-ended'
    | 'passed'
    | 'failed'
    | 'number'
    | 'opened'
    | 'merged'
    | 'closed'
    | 'commit'
    | 'left';
  who: string | null;
  /** The person it is about: to whom it was offered. */
  to?: string;
  value?: number;
  pull?: number;
}
export interface GoalDetail extends Goal {
  events: GoalEvent[];
  /** Whether the caller wants to hear when it is done. */
  follows: boolean;
}
export interface GoalsAnswer {
  goals: Goal[];
  /** Goals that were deleted since. */
  gone: string[];
  /** The people named in these goals, by their ids. */
  people: Record<string, string>;
  /** The caller's own: the goals they follow that are done, and that they have not seen since. */
  news: string[];
  cursor: number;
  more: boolean;
  /**
   * Stands for the projects the caller reads, and who is in them. Another one than last time: the list is asked for from its
   * beginning. The caller sends the one they know: `GET goals?since=CURSOR&reads=WORD`.
   */
  reads: string;
  /** Those projects, only when `reads` is not what the caller sent. `leads`: the caller is an owner of it. */
  places?: { id: string; name: string; leads: boolean; people: string[] }[];
  epoch?: string;
}
/** The live event `goal`, to everyone who reads the project. It carries the ids and nothing else. */
export interface GoalEventSent {
  project: string;
  id: string;
}

// ─── The column ─────────────────────────────────────────────────────────────────────────────────

export const GOAL_COLUMNS = ['take', 'work', 'checked', 'done'] as const;
export type GoalColumn = (typeof GOAL_COLUMNS)[number];
/** The run that works on it now, or null. */
export const runNow = ({ run }: Pick<Goal, 'run'>): GoalRun | null =>
  run && !run.ended ? run : null;
/** What is left of a goal's run when it ended. */
export const runEnded = ({ run }: Pick<Goal, 'run'>): GoalRun | null =>
  run && { uid: run.uid, ended: true };
/** Whether MyPi can try it: a command that passes, or a number it knows how to measure by itself. */
export const canTry = ({ check }: Pick<Goal, 'check'>): boolean =>
  check.kind === 'command' || (check.kind === 'number' && !!check.key);
type Facts = Pick<Goal, 'owner' | 'passed' | 'pull' | 'done' | 'aside'>;
/**
 * The pull request holds a commit that nobody checked: it came after the check passed, or the check ran on one from before
 * it. Also when it was closed since.
 */
export const changedSince = ({ passed, pull }: Pick<Goal, 'passed' | 'pull'>): boolean =>
  !!passed &&
  !!pull &&
  pull.state !== 'merged' &&
  pull.head !== passed.commit &&
  (pull.headAt > passed.at || (!!passed.commit && !!pull.was?.includes(passed.commit)));
/**
 * A card that a run got by itself, and that nobody spoke of for two weeks: it leaves the board as a done one does, and
 * nobody is asked about it. Whoever took it over from the run's owner has a goal like any other.
 */
export const lapsed = (goal: Goal, now = Date.now()): boolean =>
  goal.from === 'run' &&
  goal.owner === goal.author &&
  !runNow(goal) &&
  now - goal.updated >= GOAL_LIMITS.quietMs;
/** The column a goal's card is in, or null when it was set aside. The only place that says so. */
export function columnOf(goal: Facts): GoalColumn | null {
  if (goal.aside) return null;
  if (goal.done) return 'done';
  if (goal.owner === null) return 'take';
  return goal.passed && !changedSince(goal) ? 'checked' : 'work';
}

// ─── Who may do what ────────────────────────────────────────────────────────────────────────────

/**
 * `take`: it is yours. `offer`: hand it over; it stays yours until they take it. `refuse`: not me. `free`: give it back.
 * `aside`: off the board; `back`: on it again. `done`: its owner says so; `again`: open once more. `good`, `not-good`: who
 * was to look has looked. `edit`: other words or another check.
 */
export const GOAL_ACTS = [
  'take',
  'offer',
  'refuse',
  'free',
  'aside',
  'back',
  'done',
  'again',
  'good',
  'not-good',
  'edit',
] as const;
export type GoalAct = (typeof GOAL_ACTS)[number];
export interface ActBody {
  act: GoalAct;
  /** For `offer`: to whom. */
  to?: string;
  /** For `edit`. */
  text?: string;
  why?: string | null;
  check?: GoalCheck;
  /** For `good`: the newest commit of its pull request that they saw. When another came since, nothing is done. */
  saw?: string;
}
/** Who asks: a reader of the goal's project. `leads`: an owner of that project. */
export interface GoalPerson {
  id: string;
  leads: boolean;
}
/** Who looks at it, when that is its check. */
export const lookerOf = ({ check, author }: Pick<Goal, 'check' | 'author'>): string | null =>
  check.kind === 'look' ? (check.who ?? author) : null;
/**
 * Whether a reader of the project may do this to a goal now. `looks`: whether the one who is to look can still read the
 * project; when not, an owner of the project looks.
 */
export function mayAct(
  act: GoalAct | 'delete',
  goal: Goal,
  person: GoalPerson,
  looks = true,
): boolean {
  const mine = goal.owner === person.id;
  const free = goal.owner === null;
  const wrote = goal.author === person.id;
  const live = !goal.aside && !goal.done;
  switch (act) {
    case 'take':
      return live && !mine && (free || goal.offered === person.id);
    case 'offer':
      return live && (mine || (free && wrote));
    case 'refuse':
      return live && goal.offered === person.id;
    case 'free':
    case 'done':
      return live && mine;
    case 'aside':
      return live && (mine || person.leads || (free && wrote));
    case 'back':
      return !!goal.aside && (mine || wrote || person.leads);
    case 'again':
      return !goal.aside && !!goal.done && (mine || wrote || person.leads);
    case 'good':
    case 'not-good':
      return (
        live &&
        !free &&
        (looks ? lookerOf(goal) === person.id : person.leads && goal.check.kind === 'look')
      );
    case 'edit':
      return live && free && wrote;
    case 'delete':
      return person.leads || (free && wrote);
  }
}
/** All that a reader may do to it now, in the order of `GOAL_ACTS`. */
export const actsOn = (goal: Goal, person: GoalPerson, looks = true): GoalAct[] =>
  GOAL_ACTS.filter((act) => mayAct(act, goal, person, looks));

/**
 * What the owner's own computer says of a goal they took: only about this goal's check. Nothing else that ran is ever
 * told, and never what a command printed. Each field that is there replaces what the server has; null takes it away.
 */
export interface ToldBody {
  run?: GoalRun | null;
  branch?: string | null;
  /** `ago`: how long ago, in ms, since a computer's clock may be wrong. */
  passed?:
    | (Omit<GoalPassed, 'at' | 'by' | 'how'> & { how: 'fresh' | 'session'; ago: number })
    | null;
  failed?: { ago: number; value?: number } | null;
}
/** The `code` of a refusal: the goal is not as the sender saw it. They look at it again. */
export const GOAL_CODES = { movedOn: 'moved-on' } as const;

// ─── What a body may hold ───────────────────────────────────────────────────────────────────────

const COMMIT = /^[0-9a-f]{7,64}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, names: readonly string[]) =>
  Object.keys(value).every((key) => names.includes(key));
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e15;
const isAgo = (value: unknown) => isNumber(value) && value >= 0;
/** One line of plain words. */
function lineProblem(value: unknown, most: number, what: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return `${what} is empty.`;
  if (value.length > most) return `${what} has more than ${most} characters.`;
  if (hasHidden(value)) return `${what} holds a line break or a character that cannot be seen.`;
  const secret = findSecret(value);
  return secret ? `Not sent: ${what.toLowerCase()} seems to contain ${secret}.` : null;
}
export function checkProblem(check: unknown): string | null {
  const odd = 'Say when it is done: a command, a number, or that someone looks at it.';
  if (!isObject(check)) return odd;
  if (check.kind === 'look')
    return only(check, ['kind', 'who']) && (check.who === undefined || isPlainId(check.who))
      ? null
      : odd;
  if (check.kind === 'command')
    return only(check, ['kind', 'command'])
      ? lineProblem(check.command, GOAL_LIMITS.command, 'The command')
      : odd;
  if (check.kind !== 'number') return odd;
  const { name, unit, direction, target, now, noise, key } = check;
  if (!only(check, ['kind', 'name', 'unit', 'direction', 'target', 'now', 'noise', 'key']))
    return odd;
  if (direction !== 'lower' && direction !== 'higher')
    return 'Say whether lower or higher is better.';
  if (![target, now, noise].every((value) => value === null || isNumber(value)))
    return 'A number of the goal is not valid.';
  if (typeof unit !== 'string' || unit.length > GOAL_LIMITS.unit || hasHidden(unit))
    return 'The unit is not valid.';
  if (key !== undefined && !(typeof key === 'string' && /^[a-z0-9][a-z0-9-]{0,60}$/.test(key)))
    return 'The name of the measure is not valid.';
  return lineProblem(name, GOAL_LIMITS.name, 'The name of the number');
}
const whyProblem = (why: unknown) =>
  why === undefined || why === null ? null : lineProblem(why, GOAL_LIMITS.why, 'The reason');
/** Why a goal cannot be put on a board with this body, in one sentence, or null. */
export function goalProblem(body: unknown): string | null {
  if (!isObject(body) || !only(body, ['id', 'text', 'why', 'check', 'from', 'take', 'offer']))
    return 'A new goal is { id, text, why, check, from, take, offer }.';
  if (typeof body.id !== 'string' || !GOAL_ID.test(body.id))
    return 'The id of the goal is not valid.';
  if (body.from !== undefined && !(GOAL_FROM as readonly unknown[]).includes(body.from))
    return 'Say where the goal came from.';
  if (body.take !== undefined && typeof body.take !== 'boolean')
    return 'Say whether it is yours: true or false.';
  if (body.offer !== undefined && !isPlainId(body.offer)) return 'Say which teammate it is for.';
  if (body.take && body.offer !== undefined) return 'It is yours, or for a teammate. Not both.';
  return (
    lineProblem(body.text, GOAL_LIMITS.text, 'The goal') ??
    whyProblem(body.why) ??
    checkProblem(body.check)
  );
}
export function actProblem(body: unknown): string | null {
  if (!isObject(body) || !only(body, ['act', 'to', 'text', 'why', 'check', 'saw']))
    return 'Send { act, to, text, why, check, saw }.';
  if (!(GOAL_ACTS as readonly unknown[]).includes(body.act))
    return 'There is no such thing to do with a goal.';
  if (
    body.saw !== undefined &&
    !(body.act === 'good' && typeof body.saw === 'string' && COMMIT.test(body.saw))
  )
    return 'Say which commit you saw.';
  if (
    (body.act === 'offer') !== (body.to !== undefined) ||
    (body.to !== undefined && !isPlainId(body.to))
  )
    return 'Say which teammate it is for.';
  if (body.act !== 'edit')
    return body.text === undefined && body.why === undefined && body.check === undefined
      ? null
      : 'Only "edit" changes the words.';
  if (body.text === undefined && body.why === undefined && body.check === undefined)
    return 'Nothing is changed.';
  return (
    (body.text === undefined ? null : lineProblem(body.text, GOAL_LIMITS.text, 'The goal')) ??
    whyProblem(body.why) ??
    (body.check === undefined ? null : checkProblem(body.check))
  );
}
/** Why what a computer tells cannot be taken, or null. */
export function toldProblem(body: unknown): string | null {
  const odd = 'What this computer says of the goal is not valid.';
  if (
    !isObject(body) ||
    !Object.keys(body).length ||
    !only(body, ['run', 'branch', 'passed', 'failed'])
  )
    return odd;
  const { run, branch, passed, failed } = body;
  if (run !== undefined && run !== null) {
    if (!isObject(run) || !only(run, ['uid', 'attempt', 'of', 'ended'])) return odd;
    if (typeof run.uid !== 'string' || !/^[\w:.-]{1,160}$/.test(run.uid)) return odd;
    if (run.ended !== undefined && run.ended !== true) return odd;
    if (
      ![run.attempt, run.of].every((n) => n === undefined || (isAgo(n) && Number.isSafeInteger(n)))
    )
      return odd;
  }
  if (branch !== undefined && branch !== null) {
    if (
      typeof branch !== 'string' ||
      !branch ||
      branch.length > GOAL_LIMITS.branch ||
      hasHidden(branch)
    )
      return odd;
    if (secretInPath(branch)) return 'Not sent: the name of the branch seems to contain a secret.';
  }
  if (passed !== undefined && passed !== null) {
    if (!isObject(passed) || !only(passed, ['how', 'ago', 'commit', 'of', 'value'])) return odd;
    if ((passed.how !== 'fresh' && passed.how !== 'session') || !isAgo(passed.ago)) return odd;
    if (
      passed.commit !== undefined &&
      !(typeof passed.commit === 'string' && COMMIT.test(passed.commit))
    )
      return odd;
    if (passed.value !== undefined && !isNumber(passed.value)) return odd;
    const of = passed.of;
    const times =
      Array.isArray(of) &&
      of.length === 2 &&
      of.every((n) => Number.isInteger(n) && n > 0 && n < 100);
    if (of !== undefined && !(times && (of as number[])[0]! <= (of as number[])[1]!)) return odd;
  }
  if (failed !== undefined && failed !== null) {
    if (!isObject(failed) || !only(failed, ['ago', 'value']) || !isAgo(failed.ago)) return odd;
    if (failed.value !== undefined && !isNumber(failed.value)) return odd;
  }
  return null;
}

// ─── The heads-up (feature `files`) ─────────────────────────────────────────────────────────────

/**
 * Names of files that somebody's agent is about to change, so that a teammate's agent hears of it before it changes the
 * same one. Only with that person's yes for the project, and only to people who said yes there too.
 *
 * | Call | Sends | Answers |
 * |---|---|---|
 * | `GET files` | | `FilesAnswer` |
 * | `PUT projects/:id/files/yes` | `{ on }` | `{ ok: true }` |
 * | `POST projects/:id/files` | `FilesBody` | `{ ok: true }` |
 */
export const FILE_LIMITS = {
  path: 300,
  /** Names in one call, and of one person in one project. */
  perCall: 100,
  perPerson: 1000,
  /** A name goes when the file was not touched for so long. */
  keepMs: 3 * 86_400_000,
} as const;
export interface FileTouch {
  path: string;
  /** How long ago, in ms. */
  ago: number;
}
export interface FilesBody {
  files: FileTouch[];
  /** The goal they are for, when there is one. */
  goal?: string;
}
export interface FilesAnswer {
  /** The caller's projects where they said yes, and how many others did. */
  yes: { project: string; others: number }[];
  /** Files that teammates' agents changed there. Never the caller's own. */
  files: { project: string; path: string; user: string; ago: number; goal: string | null }[];
  people: Record<string, string>;
  /** From which day this server takes names, in words, while it does not yet: it has a board, and no feature `files`. */
  from?: string;
}
/** Why the name of a file never leaves the computer, or null. The same rule holds on the server. */
export function filePathProblem(path: unknown): string | null {
  if (typeof path !== 'string' || !path || path.length > FILE_LIMITS.path)
    return 'The name of a file is not valid.';
  if (
    hasHidden(path) ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    return 'The name of a file is not valid.';
  if (unnamed(path)) return 'A file that may hold secrets is not named.';
  const secret = secretInPath(path);
  return secret ? `The name of a file seems to contain ${secret}.` : null;
}
export function filesProblem(body: unknown): string | null {
  if (
    !isObject(body) ||
    !only(body, ['files', 'goal']) ||
    !Array.isArray(body.files) ||
    !body.files.length
  )
    return 'Send { files: [{ path, ago }], goal }.';
  if (body.files.length > FILE_LIMITS.perCall)
    return `Send at most ${FILE_LIMITS.perCall} files at once.`;
  if (body.goal !== undefined && !(typeof body.goal === 'string' && GOAL_ID.test(body.goal)))
    return 'The id of the goal is not valid.';
  for (const file of body.files as unknown[]) {
    if (!isObject(file) || !only(file, ['path', 'ago']) || !isAgo(file.ago))
      return 'Send { files: [{ path, ago }], goal }.';
    const problem = filePathProblem(file.path);
    if (problem) return problem;
  }
  return null;
}
