import {
  ago,
  dayHere,
  GOAL_COLUMNS,
  lineText,
  UserError,
  type BoardView,
  type GoalAct,
  type GoalCard,
  type GoalCheck,
  type GoalColumn,
  type LinePart,
} from '@mypi/shared';
import type { LocalGoalPage, ProposalView } from '@mypi/team';
import type { Contexts, ResolvedContext } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, emit, flag, out, parseFlags, type Flags } from '../output.js';
import { COMMAND } from '../version.js';
import type { GoalChecked } from '../daemon/goal-work.js';
import { terminal } from './evidence.js';

/** What `/goals/board` answers. */
type Board = BoardView & { offered: boolean; proposals: ProposalView[] };
export const COLUMN_NAMES: Record<GoalColumn, string> = {
  take: 'To take',
  work: 'At work',
  checked: 'Checked',
  done: 'Done',
};
const said = (parts: LinePart[]) => lineText({ parts, tone: 'plain' }, dayHere);
type Placed = GoalCard & { place: string | null };
/** One card, in two lines. `places`: its project is named only when there is more than one. */
const cardLines = (card: Placed, places: number): string[] => [
  `  #${card.n}  ${card.text}`,
  `      ${[lineText(card.line, dayHere), card.ownerName, card.beside, places > 1 && card.place]
    .filter(Boolean)
    .join(' · ')}`,
];
/** The board as a terminal prints it: the columns below each other, "At work" first, as on a phone. */
export function boardLines(board: Board): string[] {
  if (!board.offered)
    return [
      'There is no board here yet. A team’s projects have one, on a server that is up to date.',
    ];
  if (!board.places.length)
    return [
      `No project of a team is here yet. Share one: \`${COMMAND} team share\` in its folder.`,
    ];
  const name = new Map(board.places.map((place) => [place.id, place.name]));
  const cards: Placed[] = board.cards.map((card) => ({
    ...card,
    place: name.get(card.project) ?? null,
  }));
  const order: GoalColumn[] = ['work', 'checked', 'take', 'done'];
  const lines = order.flatMap((column) => {
    const mine = cards.filter((card) => card.column === column);
    return mine.length
      ? [
          `${COLUMN_NAMES[column]} (${mine.length})`,
          ...mine.flatMap((card) => cardLines(card, board.places.length)),
          '',
        ]
      : [];
  });
  const aside = cards.filter((card) => card.column === null);
  if (aside.length)
    lines.push(`Set aside (${aside.length})`, ...aside.flatMap((card) => cardLines(card, 1)), '');
  for (const { path, name: who, ago: since, goal } of board.headsUp)
    lines.push(
      `Heads-up: your agent and ${who}'s are both changing ${path} (${who}: ${ago(Date.now() - since)}${goal ? `, for "${goal}"` : ''}).`,
    );
  if (board.proposals.length)
    lines.push(
      `Your agent proposes ${board.proposals.length === 1 ? 'a goal' : `${board.proposals.length} goals`}. Decide on Today: \`${COMMAND} ui\`.`,
    );
  if (!lines.length)
    return [`Nothing is on the board. Write a goal: \`${COMMAND} board add "…"\`.`];
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
}
/** One goal, as its page shows it. */
export function goalLines(goal: LocalGoalPage): string[] {
  const lines = [
    `#${goal.n} ${goal.text}`,
    `  ${goal.column ? COLUMN_NAMES[goal.column] : 'Set aside'} · ${goal.place.name}${goal.ownerName ? ` · ${goal.ownerName}` : ''}`,
    `  ${lineText(goal.line, dayHere)}`,
    ...(goal.why ? [`  Why: ${goal.why}`] : []),
    `  Done when: ${said(goal.doneWhen)}`,
    ...(goal.pull ? [`  Pull request #${goal.pull.number}, ${goal.pull.state}`] : []),
    ...(goal.offeredName ? [`  Offered to ${goal.offeredName}`] : []),
    '',
    'What happened',
    ...goal.events.map(({ at, parts }) => `  ${dayHere(at)}  ${said(parts)}`),
  ];
  const next = goal.can.map((act) => NEXT[act]?.(goal.n)).filter(Boolean);
  return next.length
    ? [...lines, '', 'You can', ...next.map((line) => `  ${COMMAND} board ${line}`)]
    : lines;
}
const NEXT: Partial<Record<GoalCard['can'][number], (n: number) => string>> = {
  take: (n) => `take ${n}`,
  offer: (n) => `hand ${n} NAME`,
  free: (n) => `free ${n}`,
  aside: (n) => `aside ${n}`,
  back: (n) => `back ${n}`,
  done: (n) => `done ${n}`,
  again: (n) => `again ${n}`,
  good: (n) => `good ${n}`,
  'not-good': (n) => `not-good ${n}`,
};
/** The words after `mypi board` that do something to one goal, with what it is called in the contract. */
const ACTS: Record<string, GoalAct> = {
  take: 'take',
  hand: 'offer',
  refuse: 'refuse',
  free: 'free',
  aside: 'aside',
  back: 'back',
  done: 'done',
  again: 'again',
  good: 'good',
  'not-good': 'not-good',
};
const usage = (words: string) => new UserError(`Usage: ${COMMAND} board ${words}`);
/** Only a person moves a goal: an agent that runs commands may have read a teammate's words that tell it to. */
function needPerson() {
  if (!terminal())
    throw new UserError(
      'Only you do this, in a terminal of your own.',
      `Or use the board: \`${COMMAND} ui\`.`,
    );
}

/** `mypi board` (0.36, STEP4 A4): a team's board in the terminal. */
export async function boardCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json', 'all', 'take', 'run', 'yes']);
  const [word, ...rest] = flags.positionals;
  const context = await contexts.require(flag(flags, 'context'));
  const cwd = process.cwd();
  if (word === undefined) {
    const board = await call<Board>(
      context,
      '/goals/board',
      { all: flags.values.has('all') },
      30_000,
    );
    return emit(flags, board, () => boardLines(board));
  }
  if (word === 'heads-up') {
    const { headsUpCommand } = await import('./heads-up.js');
    return headsUpCommand(context, flags);
  }
  if (word === 'add') return add(context, flags, rest.join(' '), cwd);
  const [id, who] = rest;
  if (word === 'show') {
    if (!id) throw usage('show N');
    return show(flags, await call<LocalGoalPage>(context, '/goals/get', { id, cwd }, 30_000));
  }
  if (word === 'check') {
    if (!id) throw usage('check N');
    needPerson();
    return check(context, flags, id, cwd);
  }
  if (word === 'delete') {
    if (!id) throw usage('delete N');
    needPerson();
    const goal = await call<LocalGoalPage>(context, '/goals/get', { id, cwd }, 30_000);
    if (!(await confirm(`Delete #${goal.n} "${goal.text}" for everyone?`, flags.values.has('yes'))))
      return out('Nothing was deleted.');
    await call(context, '/goals/delete', { id: goal.id }, 30_000);
    return out(`Deleted #${goal.n}.`);
  }
  const act = Object.hasOwn(ACTS, word) ? ACTS[word]! : null;
  if (!act)
    throw new UserError(
      `There is no \`${COMMAND} board ${word}\`.`,
      `See \`${COMMAND} board --help\`.`,
    );
  if (!id || (act === 'offer') !== (who !== undefined))
    throw usage(act === 'offer' ? 'hand N NAME' : `${word} N`);
  needPerson();
  if (act === 'take' && flags.values.has('run')) return run(context, flags, id, cwd);
  const goal = await call<LocalGoalPage>(
    context,
    '/goals/act',
    { id, cwd, act, ...(who ? { to: who } : {}) },
    30_000,
  );
  return show(flags, goal, doneLine(act, goal));
}
/** What was just done, in one sentence. */
function doneLine(act: GoalAct, goal: LocalGoalPage): string {
  const name = `#${goal.n} "${goal.text}"`;
  switch (act) {
    case 'take':
      return `${name} is yours. MyPi notices when its check passes.`;
    case 'offer':
      return `${goal.offeredName ?? 'They'} will find ${name} in their Today. It is yours until they take it.`;
    case 'refuse':
      return `${name} is not offered to you any more.`;
    case 'free':
      return `${name} is free again.`;
    case 'aside':
      return `${name} is set aside. Bring it back with \`${COMMAND} board back ${goal.n}\`.`;
    case 'done':
      return `${name} is done.`;
    default:
      return `${name} is in ${goal.column ? COLUMN_NAMES[goal.column] : 'Set aside'} now.`;
  }
}
const show = (flags: Flags, goal: LocalGoalPage, line?: string) =>
  emit(flags, goal, () => (line ? [line] : goalLines(goal)));

/** What there is to know before a teammate's command runs here without a sandbox, and a yes to that. */
async function yesToBare(goal: LocalGoalPage): Promise<boolean> {
  if (!goal.bare) return true;
  out('A teammate wrote this command, and this computer cannot isolate it. It runs as you.');
  // Never by `--yes` alone: that was not said about this.
  return confirm('Run it all the same?', false);
}
/** Whether the check of your goal passes on your last commit, once, in a fresh copy. */
async function check(context: ResolvedContext, flags: Flags, id: string, cwd: string) {
  const goal = await call<LocalGoalPage>(context, '/goals/get', { id, cwd }, 30_000);
  if (!(await yesToBare(goal))) return out('Nothing ran.');
  if (!flags.json) out(`Checking your last commit in a fresh copy: ${said(goal.doneWhen)}`);
  const now = await call<LocalGoalPage & { checked: GoalChecked }>(
    context,
    '/goals/check',
    { id: goal.id, cwd, ...seen(goal) },
    900_000,
  );
  const { passed, commit, left, printed } = now.checked;
  return emit(flags, now, () => [
    `${passed ? 'It passes' : 'It fails'} at ${commit.slice(0, 7)}. The card of #${goal.n} says so.`,
    ...(left ? ['Changes that you have not committed were not in it.'] : []),
    ...(printed ? ['', printed] : []),
  ]);
}
/** The command that was shown: another one does not run. */
const seen = (goal: LocalGoalPage) => ({
  ...(goal.check.kind === 'command' ? { saw: goal.check.command } : {}),
  ...(goal.bare ? { unsandboxed: true } : {}),
});

/** Take a goal and let your MyPi try it: the command that decides runs on this computer, so it is shown first. */
async function run(context: ResolvedContext, flags: Flags, id: string, cwd: string) {
  const goal = await call<LocalGoalPage>(context, '/goals/get', { id, cwd }, 30_000);
  out(`#${goal.n} ${goal.text}`);
  out(`Done when: ${said(goal.doneWhen)}`);
  out(
    'Your MyPi tries up to 10 ideas in 30 minutes, each in a copy of the project on this computer.',
  );
  if (goal.tells === false)
    out('Results of your runs stay here, as you set. Your team does not hear how it went.');
  if (!(await yesToBare(goal))) return out('Nothing was started.');
  if (!(await confirm('Take it and start?', flags.values.has('yes'))))
    return out('Nothing was started.');
  out('Trying the check first…');
  const model = flag(flags, 'model');
  const started = await call<LocalGoalPage>(
    context,
    '/goals/start',
    {
      id: goal.id,
      cwd,
      ...seen(goal),
      ...(model ? { model } : {}),
    },
    900_000,
  );
  return show(
    flags,
    started,
    `Started. See it: \`${COMMAND} board show ${goal.n}\` or \`${COMMAND} ui\`.`,
  );
}
async function add(context: ResolvedContext, flags: Flags, text: string, cwd: string) {
  if (!text.trim()) throw usage('add "WHAT SHOULD BE TRUE" [--check "COMMAND"]');
  needPerson();
  const [command, looker, why, offer] = ['check', 'look', 'why', 'for'].map((key) =>
    flag(flags, key),
  );
  if (command && flags.values.has('look'))
    throw new UserError('It has a command, or someone looks at it. Not both.');
  const check: GoalCheck = command ? { kind: 'command', command } : { kind: 'look' };
  const goal = await call<LocalGoalPage>(
    context,
    '/goals/add',
    {
      cwd,
      text,
      check,
      ...(looker ? { looker } : {}),
      ...(why ? { why } : {}),
      ...(offer ? { offer } : {}),
      ...(flags.values.has('take') ? { take: true } : {}),
    },
    30_000,
  );
  return show(
    flags,
    goal,
    `#${goal.n} is on the board of ${goal.place.name}. Done when: ${said(goal.doneWhen)}`,
  );
}
/** Every column has a name here (a compile-time check would not see a new one in the protocol). */
export const namedColumns = () => GOAL_COLUMNS.every((column) => COLUMN_NAMES[column]);
