// A team's board (0.36, STEP4) as data: what its pages say of what the server or the background service answers. The
// column of a card, its line and what may be done with it come with it: none of that is worked out here. Pure, with
// types and words by relative path, so MyPi Cloud's own pages can say the same.
import type {
  GoalAct,
  GoalBody,
  GoalCheck,
  GoalColumn,
} from '../../../../packages/protocol/src/goals.js';
import {
  doneWhen,
  goalNumber,
  type BoardView,
  type GoalCard,
  type GoalPage,
  type HeadsUp,
  type LinePart,
} from '../../../../packages/protocol/src/goal-words.js';
import { attemptResult, readableNumber } from '../../../../packages/shared/src/words.js';
import type { WorkRow } from '../work/list.js';

export type { BoardView, GoalAct, GoalCard, GoalCheck, GoalColumn, GoalPage, HeadsUp };

/** The sizes of the protocol, which a test holds equal: a goal's sentence, why, a command, a number's name and unit. */
export const LIMIT = { text: 200, why: 300, command: 300, name: 80, unit: 16 } as const;

/** The columns, in the order of the board, and what an empty one says. */
export const COLUMNS: readonly { column: GoalColumn; label: string; none: string }[] = [
  { column: 'take', label: 'To take', none: 'Nothing to take now.' },
  { column: 'work', label: 'At work', none: 'Nobody works on a goal now.' },
  { column: 'checked', label: 'Checked', none: 'No check has passed yet.' },
  { column: 'done', label: 'Done', none: 'Nothing in the last two weeks.' },
];
/** "3 at work, 2 to take". `more`: runs at work that have no goal. */
export function boardLine(cards: Pick<GoalCard, 'column'>[], more = 0): string {
  const n = (column: GoalColumn) => cards.filter((card) => card.column === column).length;
  return `${n('work') + more} at work, ${n('take')} to take`;
}
/** Runs at work that no goal on the board stands for: those of a computer from before 0.36. */
export const loose = (runs: WorkRow[], cards: Pick<GoalCard, 'run'>[]): WorkRow[] => {
  const known = new Set(cards.map((card) => `team:${card.run?.uid ?? ''}`));
  return runs.filter((run) => !known.has(run.id));
};

/** A day as a card says it: "today", "on Friday" within a week, else "on Dec 3". */
export function onDay(at: number, now = Date.now()): string {
  const start = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  const day = new Date(at);
  return days < 7
    ? `on ${day.toLocaleDateString('en-US', { weekday: 'long' })}`
    : `on ${day.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}`;
}
/** When a line of "what happened" was: the time today, else the day before it. */
export function when(at: number, now = Date.now()): string {
  const day = new Date(at);
  const time = day.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (day.toDateString() === new Date(now).toDateString()) return time;
  return `${day.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}, ${time}`;
}

/** Under the sentence of a goal: who has it, or where it came from. `ago`: how a time is said. */
export function goalHead(goal: GoalPage, ago: (at: number) => string): string {
  const who = goal.owner === goal.me ? 'You' : goal.ownerName;
  if (goal.aside) return 'Set aside, so it is not on the board';
  if (goal.owner && goal.taken) return `${who} took it ${ago(goal.taken)}`;
  if (goal.owner) return `${who === 'You' ? 'You have' : `${who} has`} it`;
  const author = goal.author === goal.me ? 'you' : goal.authorName;
  return goal.from === 'mypi'
    ? `Found by MyPi, put here by ${author} ${ago(goal.created)}`
    : `Written by ${author} ${ago(goal.created)}`;
}
type NumberCheck = Extract<GoalCheck, { kind: 'number' }>;
/** "under 30 s", "over 80%", or that any better is better. */
export const target = ({ direction, target: to, unit }: NumberCheck) =>
  to === null
    ? `${direction} is better`
    : `${direction === 'lower' ? 'under' : 'over'} ${goalNumber(to, unit)}`;
/** A number that was measured, with its noise: "41 s ± 2". */
export const measured = (value: number, unit: string, noise: number | null = null) =>
  `${goalNumber(value, unit)}${noise ? ` ± ${goalNumber(noise, '')}` : ''}`;
/** Where the number of a goal is, and where it began: "366 KB now, 412 KB at the start". */
export function numbersNow({
  check,
  passed,
  failed,
}: Pick<GoalCard, 'check' | 'passed' | 'failed'>) {
  if (check.kind !== 'number') return '';
  const now = passed?.value ?? failed?.value;
  if (now === undefined || now === check.now)
    return check.now === null ? '' : `${measured(check.now, check.unit, check.noise)} now`;
  const start = check.now === null ? '' : `, ${goalNumber(check.now, check.unit)} at the start`;
  return `${goalNumber(now, check.unit)} now${start}`;
}

// ─── The run of a goal ──────────────────────────────────────────────────────────────────────────

/** A run at work, as its live card says it (packages/team, runs.ts). An older computer says less. */
export interface RunCard {
  metric?: string | null;
  direction?: string | null;
  baseline?: number | null;
  steer?: boolean;
  used?: string[];
  recent?: { n: number; status: string; metric: number | null; hypothesis: string }[];
}
export interface GoalRunNow {
  uid: string;
  /** Whose it is, by name; "You" for your own. */
  by: string;
  mine: boolean;
  /** The server's id of its project. */
  project: string;
  card: RunCard;
}
export interface Idea {
  n: number;
  text: string;
  /** What became of it, in the words a run's page uses, and the number it came to. */
  word: string;
  tone: 'good' | 'plain';
  value: string;
}
/** What the run tried, the newest first. An idea that is tried now has no result yet. */
export function ideas({ card }: Pick<GoalRunNow, 'card'>, check: GoalCheck): Idea[] {
  const list = Array.isArray(card.recent) ? card.recent : [];
  // What each one had to beat: the last that was kept before it, as far as the ten that are here say.
  let best = typeof card.baseline === 'number' ? card.baseline : null;
  return list
    .map((one): Idea => {
      const { n, status, metric, hypothesis } = one;
      const delta = metric === null || best === null ? null : metric - best;
      if (status === 'kept' && metric !== null) best = metric;
      const word = attemptResult({ status, delta }, card.direction).label;
      return {
        n,
        text: hypothesis || `Attempt ${n}`,
        word: word === 'running' ? 'trying it now' : word,
        tone: word === 'kept' ? 'good' : 'plain',
        value:
          metric === null || word === 'running' || word === 'broke'
            ? ''
            : check.kind === 'number'
              ? goalNumber(metric, check.unit)
              : (readableNumber(metric) ?? ''),
      };
    })
    .reverse();
}

// ─── A goal that is written ─────────────────────────────────────────────────────────────────────

/** The form of a goal as it stands: every field as text, also those of a check that is not chosen. */
export interface Draft {
  text: string;
  why: string;
  kind: GoalCheck['kind'];
  /** Who looks at it: an id, or whoever writes the goal. */
  who: string;
  command: string;
  name: string;
  unit: string;
  direction: 'lower' | 'higher';
  target: string;
  now: string;
  /** What the form does not show, and a change must not lose: how a number was measured. */
  kept: Pick<NumberCheck, 'noise' | 'key'> & { now: number | null };
  /** Whose it is: anyone's to take, yours, or a teammate's to accept (their id). */
  whose: string;
}
export const ANYONE = '';
export const MINE = 'me';
export const emptyDraft = (): Draft => ({
  text: '',
  why: '',
  kind: 'look',
  who: '',
  command: '',
  name: '',
  unit: '',
  direction: 'lower',
  target: '',
  now: '',
  kept: { noise: null, now: null },
  whose: ANYONE,
});
/** A goal's words and check as a form, to change them. */
export function draftOf(goal: Pick<GoalPage, 'text' | 'why' | 'check'>): Draft {
  const { check } = goal;
  const draft = { ...emptyDraft(), text: goal.text, why: goal.why ?? '', kind: check.kind };
  if (check.kind === 'look') return { ...draft, who: check.who ?? '' };
  if (check.kind === 'command') return { ...draft, command: check.command };
  const { name, unit, direction, target: to, now, noise, key } = check;
  return {
    ...draft,
    name,
    unit,
    direction,
    target: to === null ? '' : String(to),
    now: now === null ? '' : String(now),
    kept: { noise, now, ...(key ? { key } : {}) },
  };
}
/** A number as people type one: "1,240", "0.5". Null when there is none, NaN when it is no number. */
export function typedNumber(text: string): number | null {
  const plain = text.replace(/[\s,_]/g, '');
  return plain ? (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : NaN) : null;
}
export type NewGoal = Omit<GoalBody, 'id' | 'from'>;
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** What the form sends, or why it cannot go yet. The server judges it again. */
export function goalFrom(draft: Draft, me: string): { goal: NewGoal } | { problem: string } {
  const text = oneLine(draft.text);
  if (!text) return { problem: 'Say in one sentence what is wanted.' };
  const check = checkFrom(draft, me);
  if (typeof check === 'string') return { problem: check };
  const why = oneLine(draft.why);
  return {
    goal: {
      text,
      ...(why ? { why } : {}),
      check,
      ...(draft.whose === MINE ? { take: true } : draft.whose ? { offer: draft.whose } : {}),
    },
  };
}
function checkFrom(draft: Draft, me: string): GoalCheck | string {
  if (draft.kind === 'look')
    return { kind: 'look', ...(draft.who && draft.who !== me ? { who: draft.who } : {}) };
  if (draft.kind === 'command') {
    const command = draft.command.trim();
    return command ? { kind: 'command', command } : 'Write the command that has to pass.';
  }
  const name = draft.name.trim();
  if (!name) return 'Say what is measured.';
  const [to, now] = [typedNumber(draft.target), typedNumber(draft.now)];
  if (Number.isNaN(to) || Number.isNaN(now)) return 'Write the number in figures, such as 30.';
  const { kept } = draft;
  return {
    kind: 'number',
    name,
    unit: draft.unit.trim(),
    direction: draft.direction,
    target: to,
    now,
    // The noise is of the number that was measured: another one has none.
    noise: now === kept.now ? kept.noise : null,
    ...(kept.key ? { key: kept.key } : {}),
  };
}

// ─── A goal that MyPi found ─────────────────────────────────────────────────────────────────────

/** A goal as the finder measured it (`research/goals`), as far as the board needs it. */
export interface FoundGoal {
  name: string;
  kind: 'optimize' | 'build';
  title: string;
  why: string;
  text: string;
  value: number;
  sd: number;
  unit: string;
  direction: 'minimize' | 'maximize';
}
/** What the finder's numbers are called on the board, by the goal's name. The others say it in their spec. */
const MEASURES: readonly [RegExp, string][] = [
  [/^test-time/, 'Time of the tests'],
  [/^coverage/, 'Test coverage'],
  [/^lint/, 'Lint problems'],
];
const inSpec = (text: string, field: string) =>
  new RegExp(`^${field}:[ \\t]*(\\S.*)$`, 'm').exec(text)?.[1]?.trim();
/** A quarter better than it is now, as a round number. A share can come to 100% at most. */
export function quarterBetter({
  value,
  unit,
  direction,
}: Pick<FoundGoal, 'value' | 'unit' | 'direction'>) {
  const up = direction === 'maximize';
  const wanted = up ? value * 1.25 : value * 0.75;
  const most = unit === '%' && up && wanted >= 100 ? (value + 100) / 2 : wanted;
  // Whole problems, and never as many as there are now.
  if (unit === 'problems') return Math.floor(most);
  return Number(most.toPrecision(2)) === value
    ? most
    : Number(most.toPrecision(most >= 100 ? 3 : 2));
}
/** A found goal's check: its number with the name MyPi measures it by, or the command of a Build. Null: it says none. */
export function foundCheck(goal: FoundGoal, to: number | null): GoalCheck | null {
  if (goal.kind === 'build') {
    const command = inSpec(goal.text, 'command');
    return command ? { kind: 'command', command: command.slice(0, LIMIT.command) } : null;
  }
  const round = (value: number) => Number(value.toPrecision(4));
  const name = MEASURES.find(([known]) => known.test(goal.name))?.[1] ?? inSpec(goal.text, 'name');
  return {
    kind: 'number',
    name: (name ?? goal.title).slice(0, LIMIT.name),
    unit: goal.unit.slice(0, LIMIT.unit),
    direction: goal.direction === 'minimize' ? 'lower' : 'higher',
    target: to,
    now: round(goal.value),
    noise: goal.sd > 0 ? round(goal.sd) : null,
    key: goal.name,
  };
}

/** What the box asks a teammate about a file that both agents change. */
export const askAbout = ({ path }: Pick<HeadsUp, 'path'>) => `Are you done with ${path}?`;
/** When a goal that is not on the board yet is done, in words. */
export const doneWords = (check: GoalCheck): LinePart[] =>
  check.kind === 'look' ? [{ text: 'someone looks at it' }] : doneWhen({ check, author: '' }, {});
/** Where a pull request is, when its project is on GitHub. */
export const pullAddress = (remote: string | undefined, pull: number | undefined) =>
  remote && pull && /^github\.com\/[\w.-]+\/[\w.-]+$/.test(remote)
    ? `https://${remote}/pull/${pull}`
    : undefined;
