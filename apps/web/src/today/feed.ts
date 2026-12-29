// Today's data for the page: pure, with no host and no store. MyPi Cloud's dashboard can use it
// too, to merge its own items with each computer's (`mergeNeeds`). Types only from @mypi/shared,
// and the words by relative path, as in shell/model.ts.
import type {
  GetStarted,
  HomeRun,
  HomeView,
  ResearchKind,
  TodayAction,
  TodayFeed,
  TodayItem,
  TodayKind,
} from '@mypi/shared';
import { readableNumber, sessionState } from '../../../../packages/shared/src/words.js';
import { ago, pct } from '../util.js';

/** What the page calls each kind. */
export const KIND_LABEL: Record<TodayKind, string> = {
  question: 'Question',
  approval: 'Session waits',
  handoff: 'Hand-off',
  held: "Teammate's note",
  conflict: 'Conflict',
  comment: 'Comment',
  failed: 'Run stopped',
  review: 'To review',
  watch: 'Watch',
  // 0.33: evidence on pull requests.
  'evidence-question': 'Post evidence?',
  'evidence-partial': 'Evidence partial',
  'evidence-ready': 'Evidence ready',
  'evidence-refused': 'Evidence refused',
  // 0.35: threads with teammates.
  ask: 'A teammate asks',
  answer: 'Answer',
  // 0.35: a rule that opens more came from another computer.
  opened: 'Your MyPi',
  // 0.36: a goal on a team's board.
  goal: 'Goal',
};
/** What the page calls a kind: a kind a newer computer or server sends still gets a label. */
export const kindLabel = (kind: string): string =>
  (KIND_LABEL as Record<string, string | undefined>)[kind] ?? 'To do';
/**
 * What the page calls an item. A second look at an answer (0.35, STEP3 A3b) is an `ask` by its kind, and
 * nobody asks. A kind of its own would be in MyPi Cloud's list too, and the server has no such item.
 */
export const itemLabel = ({ id, kind }: Pick<TodayItem, 'id' | 'kind'>): string =>
  id.startsWith('look:') ? 'After an answer' : kindLabel(kind);
/** What the page calls each kind of run. */
export const RUN_KIND: Record<ResearchKind, string> = {
  optimize: 'Improve',
  build: 'Build',
  explore: 'Investigate',
};
/**
 * How far a run got, in a few words: its tries, and its best value against where it started. The
 * best reads alone, as people read a number (0.32): "best 1.2", not "best 1.19682".
 */
export function runProgress(
  run: Pick<HomeRun, 'kind' | 'experiments' | 'maxExperiments' | 'kept' | 'baseline' | 'best'>,
): string {
  const done = `${run.experiments}${run.maxExperiments ? ` of ${run.maxExperiments}` : ''}`;
  if (run.kind === 'explore') return `${done} rounds`;
  if (run.kind === 'build') return `${done} tries · ${run.kept} kept`;
  const gain = pct(run.baseline, run.best);
  const best = run.best === null ? '—' : readableNumber(run.best);
  return `${done} tries · best ${best}${gain ? ` (${gain})` : ''}`;
}
/** What a session does now: what it waits for, the tool it runs, or when it was last active. */
export const sessionProgress = (s: { waiting?: { title: string }; tool?: string; at: number }) =>
  s.waiting?.title || s.tool || `active ${ago(s.at)}`;
/**
 * Today's items and running work in one project: by its scope, or by its name for an item that
 * names no scope (one from a computer before 0.29, or from the server).
 */
export function inProject<T extends { project?: { name: string; scope?: string } }>(
  items: T[],
  project: { scope: string; name: string },
): T[] {
  return items.filter((item) =>
    item.project?.scope
      ? item.project.scope === project.scope
      : item.project?.name === project.name,
  );
}
/**
 * The actions a page may offer: those its host allows. A browser that may only watch gets none,
 * and the item offers Open alone.
 */
export const actionsFor = (item: TodayItem, can: (route: string) => boolean): TodayAction[] =>
  item.actions.filter((action) => can(action.route));
/**
 * What an item says in place of its actions when this page may take none of them (0.33): where
 * they are taken instead, such as the one question on evidence, answered only at the computer.
 * Null when the page may take one of them, or the item says nothing of it.
 */
export const atComputerLine = (item: TodayItem, can: (route: string) => boolean): string | null =>
  item.atComputer && item.actions.length > 0 && !actionsFor(item, can).length
    ? item.atComputer
    : null;
/** Agents wait on questions and sessions: those come first, then the newest. */
const waits = (kind: TodayKind) => kind === 'question' || kind === 'approval';
export const orderNeeds = (items: TodayItem[]): TodayItem[] =>
  [...items].sort((a, b) => Number(waits(b.kind)) - Number(waits(a.kind)) || b.at - a.at);
/**
 * Several sources' items as one list (MyPi Cloud: its own and each computer's). An id already
 * seen is left out, so a team record that two computers hold shows once.
 */
export function mergeNeeds(...lists: TodayItem[][]): TodayItem[] {
  const seen = new Set<string>();
  const merged: TodayItem[] = [];
  for (const item of lists.flat()) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return orderNeeds(merged);
}
/** Sessions at work or waiting, for the count beside Work. */
export const sessionsAtWork = (feed: TodayFeed | null) =>
  (feed?.running ?? []).filter(
    (r) => r.kind === 'session' && sessionState(r).label !== 'done' && r.state !== 'ended',
  ).length;
/** The projects something needs the person in: by scope, and by name when no scope came. */
export function projectsNeeding(feed: TodayFeed | null): {
  scopes: Set<string>;
  names: Set<string>;
} {
  const scopes = new Set<string>();
  const names = new Set<string>();
  for (const item of feed?.needs ?? [])
    if (item.project?.scope) scopes.add(item.project.scope);
    else if (item.project) names.add(item.project.name);
  return { scopes, names };
}
/** Whether to show Get started: some step is not done yet, and the person did not hide it. */
export const startShown = (start: GetStarted | null | undefined): start is GetStarted =>
  !!start && !start.dismissed && start.steps.some((step) => !step.done);
/** "Since yesterday", or since the day of the last visit when that was longer ago. */
export function sinceTitle(at: number, now = Date.now()): string {
  if (now - at <= 36 * 3_600_000) return 'Since yesterday';
  const day = new Date(at).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return `Since ${day}`;
}
const WORKING = new Set(['created', 'preparing', 'baseline', 'running', 'finishing', 'paused']);
/**
 * Today from a computer that has no `today` route yet (0.27 and before), out of its `home`. Its
 * questions open their run, and there is no count of attempts.
 */
export function feedFromHome(view: HomeView): TodayFeed {
  const ended = view.runs.filter((r) => r.state === 'done' || r.state === 'stopped');
  return {
    needs: view.questions.map(
      (q): TodayItem => ({
        id: `question:${q.id}`,
        kind: 'question',
        title: q.text,
        detail: q.name,
        at: view.since,
        href: `#/research/${encodeURIComponent(q.task)}`,
        actions: [],
      }),
    ),
    running: view.runs
      .filter((r) => WORKING.has(r.state))
      .map((r) => ({
        id: `run:${r.id}`,
        kind: 'run' as const,
        title: r.name,
        state: r.state,
        at: view.since,
        href: `#/research/${encodeURIComponent(r.id)}`,
        run: r,
      })),
    since: {
      at: view.since,
      summary: view.summary,
      runs: ended,
      findings: view.findings,
      memory: view.memory,
    },
    start: view.start && !ended.some((r) => r.state === 'done') ? view.start : null,
  };
}
