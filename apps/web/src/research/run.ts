// What a run's page works out from the run before it draws anything: the four figures at its top,
// the ideas of the Attempts tab in their groups with what the person may do with one, the tab's
// filters, and the ways to speak to the run. Pure, with no host and no store, so MyPi Cloud can
// build the same page. Types only from @mypi/shared, and the words by relative path.
import type { IdeaView, NoteView, ResearchSnapshot } from '@mypi/shared';
import {
  readableNumber,
  readableNumbers,
  RESULT_WORDS,
  STATE_WORDS,
  type Word,
} from '../../../../packages/shared/src/words.js';

/** The states of a run that is still at work. */
const ACTIVE: readonly string[] = ['created', 'preparing', 'baseline', 'running', 'finishing'];
export const isLive = (task: { state: string }) => ACTIVE.includes(task.state);

/** One figure at the top of a run's page: what it is, its value, and a line that explains it. */
export interface Tile {
  label: string;
  value: string;
  detail: string;
}
/** Time at work: "12 min", "2 h", "2 h 10 min". */
const spent = (ms: number) => {
  const minutes = Math.round(ms / 60_000);
  const rest = minutes % 60;
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
};
const tokens = (n: number) =>
  n > 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n > 1000
      ? `${Math.round(n / 1000)}k`
      : String(n);
const dollars = (n: number) => `$${n.toFixed(2)}`;
const times = (n: number) => `${n} ${n === 1 ? 'time' : 'times'}`;
const joined = (parts: (string | null | false | undefined | 0)[]) =>
  parts.filter(Boolean).join(' · ');
/** A change from the start, in percent with its sign: "+9.3%", "-50.0%". */
function change(from: number | null, to: number | null): string | null {
  if (from === null || to === null || from === 0) return null;
  const percent = ((to - from) / Math.abs(from)) * 100;
  return `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`;
}
/**
 * The figures at the top of a run: where it started, the best it kept, how much it tried, and what
 * it spent of its budget. A run that investigates has no number to improve: it counts its findings.
 */
export function runTiles(
  snap: Pick<ResearchSnapshot, 'task' | 'experiments' | 'findings' | 'maxCost'>,
): Tile[] {
  const { task } = snap;
  const running = snap.experiments.filter((e) => e.status === 'running').length;
  const attempts: Tile = {
    label: 'Attempts',
    value: String(task.experiments),
    detail: joined([
      task.maxExperiments !== null && `of ${task.maxExperiments}`,
      task.kind === 'explore' ? `${task.kept} with findings` : `${task.kept} kept`,
      running > 0 && `${running} running`,
    ]),
  };
  const budget: Tile = {
    label: 'Budget',
    value: spent(task.activeMs),
    detail: joined([
      task.maxHours !== null && `of ${task.maxHours} h`,
      snap.maxCost
        ? `${dollars(task.cost)} of $${snap.maxCost}`
        : task.cost > 0 && dollars(task.cost),
      `${tokens(task.tokensIn + task.tokensOut)} tokens`,
    ]),
  };
  if (task.kind === 'explore') {
    const findings = snap.findings.filter((f) => f.status === 'active').length;
    return [
      { label: 'Findings', value: String(findings), detail: 'each with its sources' },
      attempts,
      budget,
    ];
  }
  const cal = task.calibration;
  // Each kept attempt was the best when it was kept: the last one is the best there is.
  const best = [...snap.experiments].reverse().find((e) => e.status === 'kept');
  const measured = best && (best.runs?.length ?? best.decision?.runs);
  // Read side by side: a best close to the start never reads the same as it (0.32).
  const [start, top] = readableNumbers([task.baseline, best ? task.best : null]);
  return [
    {
      label: 'Started at',
      value: start ?? '—',
      detail:
        task.baseline === null
          ? 'not measured yet'
          : joined([
              task.metricName,
              cal && `noise ±${readableNumber(cal.sd)} over ${cal.runs.length} runs`,
            ]),
    },
    {
      label: 'Best kept',
      value: top ?? '—',
      detail: best
        ? joined([change(task.baseline, task.best), measured && `measured ${times(measured)}`])
        : 'nothing kept yet',
    },
    attempts,
    budget,
  ];
}
/**
 * The ways to speak to a run that a browser may use: ask its lead (a chat), or tell its agents (a
 * direction, with no reply). A browser that may only watch gets neither.
 */
export const runVoices = (can: (route: string) => boolean) => ({
  lead: can('chat/lead') && can('chat/send'),
  agents: can('research/note'),
});
/** What the person told the whole run, oldest first: read like a conversation, newest at the end. */
export const directions = (notes: NoteView[]) =>
  notes.filter((n) => n.author === 'owner' && n.target === 'task').sort((a, b) => a.id - b.id);

/** The filter that shows only what is still to try. */
export const UP_NEXT = 'up next';
/** The part of the tab an address opens at: `attempts/next`, and `attempts/items`. */
export const AT_NEXT = 'next';
export const AT_ITEMS = 'items';

export interface IdeaGroup {
  title: string;
  /** Its ideas were tried or dropped: the page folds these away until asked. */
  finished: boolean;
  ideas: IdeaView[];
}
/** An idea that no agent tried yet, or that waits to be tried again. */
const WAITING: readonly string[] = ['proposed', 'queued', 'paused', 'blocked'];
const GROUPS: {
  title: string;
  finished: boolean;
  has: (idea: IdeaView, working: number) => boolean;
}[] = [
  {
    title: 'Up next',
    finished: false,
    has: (i, w) => !w && WAITING.includes(i.status),
  },
  { title: 'Working', finished: false, has: (i, w) => w > 0 || i.status === 'running' },
  { title: 'Worked', finished: true, has: (i, w) => !w && i.status === 'positive' },
  {
    title: 'Did not work',
    finished: true,
    has: (i, w) => !w && ['negative', 'abandoned'].includes(i.status),
  },
];
/**
 * A run's ideas in four groups, in the order the plan has them (first to try first). `working`
 * says how many agents are on an idea now. "Up next" is always there, so a new idea has a place.
 */
export function ideaGroups(ideas: IdeaView[], working: (id: number) => number): IdeaGroup[] {
  return GROUPS.map(({ title, finished, has }) => ({
    title,
    finished,
    ideas: ideas.filter((idea) => has(idea, working(idea.id))),
  })).filter((group) => group.title === 'Up next' || group.ideas.length > 0);
}
/** What the person may do with an idea: the menu's words, and what each sends to `research/plan`. */
export const MOVES: readonly [
  key: string,
  label: string,
  change: { status?: 'queued' | 'paused' | 'abandoned'; priority?: number },
][] = [
  ['queue', 'Queue it', { status: 'queued' }],
  ['first', 'Do it first', { priority: 1, status: 'queued' }],
  ['later', 'Lower priority', { priority: 3 }],
  ['pause', 'Pause', { status: 'paused' }],
  ['drop', 'Drop', { status: 'abandoned' }],
];
/**
 * One line under an idea: how often it was tried, and who proposed it. One still to try also says
 * where it stands (queued, paused), which its group does not.
 */
export function ideaLine(idea: IdeaView, working: number): string {
  return [
    ...(!working && WAITING.includes(idea.status) ? [idea.status] : []),
    `p${idea.priority}`,
    `${idea.experiments} tried`,
    `${idea.kept} kept`,
    ...(working ? [`${working} on it`] : []),
    idea.createdBy.replace(/^agent:.*/, 'agent'),
  ].join(' · ');
}
/**
 * The filters of the tab: all, each result, then the states an attempt is in now (running, needs
 * you, stopped), and "up next" when the run plans ahead. The chosen one stays in the list.
 */
export function attemptFilters(words: Word[], chosen: string, plans: boolean): string[] {
  return [
    'all',
    ...RESULT_WORDS,
    ...STATE_WORDS.filter((w) => w === chosen || words.some((word) => word.label === w)),
    ...(plans || chosen === UP_NEXT ? [UP_NEXT] : []),
  ];
}
