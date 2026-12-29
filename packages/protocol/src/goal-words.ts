import {
  actsOn,
  changedSince,
  columnOf,
  lookerOf,
  mayAct,
  runNow,
  type Goal,
  type GoalAct,
  type GoalColumn,
  type GoalDetail,
  type GoalEvent,
  type GoalPerson,
} from './goals.js';

/**
 * What a goal's card says (0.36, STEP4 A2), in words. The server says it to its dashboard, and the background service to the
 * page on the computer and to the terminal, all with these functions: so a card reads the same everywhere.
 */
export type LinePart = { text: string } | { code: string } | { day: number };
export interface GoalLine {
  parts: LinePart[];
  /** `work`: it goes on. `good`: its check passed. */
  tone: 'plain' | 'work' | 'good';
}
export interface GoalCard extends Goal {
  column: GoalColumn | null;
  line: GoalLine;
  /** On the right of the last row: its pull request, or where it came from. */
  beside: string | null;
  authorName: string;
  ownerName: string | null;
  offeredName: string | null;
  /** What the caller may do now. */
  can: (GoalAct | 'delete')[];
}
/** The name of someone who is no longer there. */
export const FORMER = 'Former member';
const FIGURES = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 });
/** A number with its unit: "41 s", "71%", "1,240 ms". */
export const goalNumber = (value: number, unit: string): string => {
  const figures =
    Math.abs(value) >= 1000 ? Math.round(value).toLocaleString('en-US') : FIGURES.format(value);
  return !unit ? figures : unit === '%' ? `${figures}%` : `${figures} ${unit}`;
};
/** What a number has to come to: "under 30 s wanted". */
function wanted(check: Extract<Goal['check'], { kind: 'number' }>): string {
  if (check.target === null) return `${check.direction} is better`;
  return `${check.direction === 'lower' ? 'under' : 'over'} ${goalNumber(check.target, check.unit)} wanted`;
}
type Names = Record<string, string>;
const nameIn = (names: Names, id: string | null | undefined) =>
  id ? (names[id] ?? FORMER) : FORMER;

/** "Done when", as its page says it. */
export function doneWhen(goal: Pick<Goal, 'check' | 'author'>, names: Names): LinePart[] {
  const { check } = goal;
  if (check.kind === 'look') return [{ text: `${nameIn(names, lookerOf(goal))} looks at it` }];
  if (check.kind === 'command') return [{ code: check.command }, { text: 'passes' }];
  if (check.target === null) return [{ text: `${check.name}: ${wanted(check)}` }];
  const side = check.direction === 'lower' ? 'under' : 'over';
  return [{ text: `${check.name} is ${side} ${goalNumber(check.target, check.unit)}` }];
}
/** The line under a goal's sentence. */
export function lineOf(goal: Goal, names: Names): GoalLine {
  const { check, passed, failed, pull, done, offered } = goal;
  const run = runNow(goal);
  const plain = (...parts: LinePart[]): GoalLine => ({ parts, tone: 'plain' });
  const work = (...parts: LinePart[]): GoalLine => ({ parts, tone: 'work' });
  const good = (...parts: LinePart[]): GoalLine => ({ parts, tone: 'good' });
  const column = columnOf(goal);
  if (goal.aside) return plain({ text: `set aside by ${nameIn(names, goal.aside.by)}` });
  if (done?.how === 'merged') return good({ text: 'merged' }, { day: done.at });
  if (done)
    return passed
      ? good({ text: 'done' }, { day: done.at })
      : plain({ text: `${nameIn(names, done.by)} says it is done, not checked` });
  const waits = offered ? [{ text: `offered to ${nameIn(names, offered)}` }] : null;
  const numbers = (value: number | undefined): string => {
    if (check.kind !== 'number') return '';
    const start = check.now === null ? null : goalNumber(check.now, check.unit);
    const now = value === undefined ? null : goalNumber(value, check.unit);
    if (now && start && now !== start) return `${start}, now ${now}`;
    const only = now ?? start;
    const noise = !now && check.noise ? ` ± ${goalNumber(check.noise, '')}` : '';
    return only ? `now ${only}${noise}` : '';
  };
  const goalOf = (value?: number): LinePart[] =>
    check.kind === 'number'
      ? [{ text: [numbers(value), wanted(check)].filter(Boolean).join(', ') }]
      : [{ text: 'done when' }, ...doneWhen(goal, names)];
  if (column === 'take') return plain(...(waits ?? goalOf()));
  if (column === 'checked') {
    const times = passed!.of ? `${passed!.of[0]} of ${passed!.of[1]} in a fresh copy` : '';
    if (check.kind === 'look') return good({ text: `${nameIn(names, passed!.by)} looked at it` });
    if (check.kind === 'command')
      return good({ code: check.command }, { text: ['passed', times].filter(Boolean).join(', ') });
    return good({ text: [numbers(passed!.value), times].filter(Boolean).join(', ') });
  }
  if (waits) return work(...waits);
  if (changedSince(goal)) return work({ text: 'changed since it was checked' });
  if (run) {
    const at = run.attempt && run.of ? `attempt ${run.attempt} of ${run.of}` : 'a run works on it';
    return work({ text: at });
  }
  if (failed && check.kind === 'command') return work({ code: check.command }, { text: 'fails' });
  if (failed && check.kind === 'number') return work(...goalOf(failed.value));
  if (pull?.state === 'open') return work({ text: 'open, not checked yet' });
  return work(...goalOf());
}
/** What stands on the right of a card: its pull request, or where the goal came from. */
export function besideOf(goal: Goal, names: Names): string | null {
  if (goal.pull)
    return goal.done || goal.pull.state !== 'open'
      ? `#${goal.pull.number}`
      : `#${goal.pull.number} is open`;
  if (columnOf(goal) !== 'take') return null;
  return goal.from === 'mypi' ? 'found by MyPi' : `written by ${nameIn(names, goal.author)}`;
}
/** A goal as its card shows it to one person. `looks`: as in `mayAct`. */
export function goalCard(goal: Goal, names: Names, person: GoalPerson, looks = true): GoalCard {
  return {
    ...goal,
    column: columnOf(goal),
    line: lineOf(goal, names),
    beside: besideOf(goal, names),
    authorName: nameIn(names, goal.author),
    ownerName: goal.owner && nameIn(names, goal.owner),
    offeredName: goal.offered && nameIn(names, goal.offered),
    can: [
      ...actsOn(goal, person, looks),
      ...(mayAct('delete', goal, person) ? (['delete'] as const) : []),
    ],
  };
}
/** The line as plain text, for the terminal and an agent. `day`: how a day is said there. */
export const lineText = (line: GoalLine, day: (at: number) => string): string =>
  line.parts
    .map((part) =>
      'text' in part ? part.text : 'code' in part ? `\`${part.code}\`` : day(part.day),
    )
    .join(' ');

/** A board as a page shows it. The server makes it for its dashboard, the background service for the page on the computer. */
export interface BoardView {
  cards: GoalCard[];
  /** The projects a goal can be in: the caller's team projects. */
  places: { id: string; name: string; people: { id: string; name: string }[] }[];
  me: string;
  /** Goals the caller follows that are done now. */
  news: string[];
  /** Files that the caller's agent and a teammate's are both changing. */
  headsUp: HeadsUp[];
  /** Whether names of files can go to this server yet, and from which day they can. */
  files: { open: boolean; from: string | null };
}
export interface HeadsUp {
  project: string;
  path: string;
  user: string;
  name: string;
  ago: number;
  /** The sentence of the goal it is for. */
  goal: string | null;
}
/** One goal with all that its page shows. */
export interface GoalPage extends GoalCard {
  /** Whose page it is: the reader. */
  me: string;
  doneWhen: LinePart[];
  events: { at: number; what: GoalEvent['what']; parts: LinePart[] }[];
  follows: boolean;
  place: { id: string; name: string };
  /** To whom it can be offered. */
  people: { id: string; name: string }[];
}
/** One line of "what happened". */
export function eventWords(event: GoalEvent, goal: Goal, names: Names): LinePart[] {
  const who = nameIn(names, event.who);
  const value =
    event.value === undefined
      ? ''
      : goalNumber(event.value, goal.check.kind === 'number' ? goal.check.unit : '');
  const pull = event.pull ? `#${event.pull}` : 'The pull request';
  const said: Record<GoalEvent['what'], string> = {
    made: goal.from === 'mypi' ? `Found by MyPi, put here by ${who}` : `${who} wrote it`,
    take: `${who} took it`,
    offer: `${who} offered it to ${nameIn(names, event.to)}`,
    refuse: `${who} passed on it`,
    free: `${who} gave it back`,
    aside: `${who} set it aside`,
    back: `${who} brought it back`,
    done: `${who} said it is done`,
    again: `${who} opened it again`,
    good: `${who} looked at it: good`,
    'not-good': `${who} looked at it: not yet`,
    edit: `${who} changed the words`,
    run: 'The run began',
    'run-ended': 'The run ended',
    passed: value ? `The check passed: ${value}` : 'The check passed',
    failed: 'The check failed',
    number: value,
    opened: `${pull} was opened`,
    merged: `${pull} was merged`,
    closed: `${pull} was closed`,
    commit: `${pull} changed since it was checked`,
    left: `${who} left the project`,
  };
  return [{ text: said[event.what] }];
}
/** The view of one goal, from what a server or a computer has of it. */
export const goalPage = (
  goal: GoalDetail,
  names: Names,
  person: GoalPerson,
  place: { id: string; name: string },
  people: { id: string; name: string }[],
  looks = true,
): GoalPage => ({
  ...goalCard(goal, names, person, looks),
  me: person.id,
  doneWhen: doneWhen(goal, names),
  events: goal.events.map((event) => ({
    at: event.at,
    what: event.what,
    parts: eventWords(event, goal, names),
  })),
  follows: goal.follows,
  place,
  people,
});
