// A run's page (apps/web/src/research/run.ts): its four figures, the ideas of the Attempts tab in
// their groups with what the person may do with one, the tab's filters, and the ways to speak to
// the run.
import { expect, test } from 'vitest';
import { classOf, offeredOps } from '@mypi/remote';
import type { ExperimentView, IdeaView, NoteView, ResearchSnapshot, TaskView } from '@mypi/shared';
import {
  attemptFilters,
  directions,
  ideaGroups,
  ideaLine,
  MOVES,
  runTiles,
  runVoices,
  UP_NEXT,
} from '../../apps/web/src/research/run.js';
import { attemptResult } from '../../packages/shared/src/words.js';

const HOUR = 3_600_000;
/** A change to a view; `undefined` takes a field away, as an older computer leaves it out. */
type Change<T> = { [K in keyof T]?: T[K] | undefined };
const task = (change: Change<TaskView> = {}) =>
  ({
    id: 't1',
    name: 'speed',
    kind: 'optimize',
    state: 'running',
    metricName: 'score',
    direction: 'minimize',
    baseline: 1000,
    best: 500,
    experiments: 14,
    kept: 4,
    maxExperiments: 20,
    activeMs: 2 * HOUR + 10 * 60_000,
    maxHours: 6,
    cost: 3.4,
    tokensIn: 400_000,
    tokensOut: 80_000,
    calibration: { runs: [1000, 1004, 996, 1000, 1000], mean: 1000, sd: 4 },
    lead: true,
    ...change,
  }) as TaskView;
const attempt = (n: number, status: string, change: Partial<ExperimentView> = {}) =>
  ({ n, status, metric: 600, delta: null, note: null, ...change }) as ExperimentView;
const idea = (id: number, status: string, change: Partial<IdeaView> = {}) =>
  ({
    id,
    title: `idea ${id}`,
    brief: '',
    status,
    priority: 2,
    experiments: 0,
    kept: 0,
    createdBy: 'lead',
    ...change,
  }) as IdeaView;
type Tiles = Pick<ResearchSnapshot, 'task' | 'experiments' | 'findings' | 'maxCost'>;
const snap = (change: Partial<Tiles> = {}): Tiles => ({
  task: task(),
  experiments: [
    attempt(1, 'kept', { runs: [700] }),
    attempt(2, 'discarded'),
    attempt(3, 'kept', { metric: 500, runs: [500, 502, 498] }),
    attempt(4, 'running', { metric: null }),
  ],
  findings: [],
  ...change,
});

test('a run in four figures: its start, the best it kept, its attempts and its budget', () => {
  expect(runTiles(snap({ maxCost: 10 }))).toEqual([
    { label: 'Started at', value: '1,000', detail: 'score · noise ±4 over 5 runs' },
    { label: 'Best kept', value: '500', detail: '-50.0% · measured 3 times' },
    { label: 'Attempts', value: '14', detail: 'of 20 · 4 kept · 1 running' },
    { label: 'Budget', value: '2 h 10 min', detail: 'of 6 h · $3.40 of $10 · 480k tokens' },
  ]);
  // A spec with no cost limit: what it spent, when it spent anything.
  expect(runTiles(snap())[3]!.detail).toBe('of 6 h · $3.40 · 480k tokens');
  expect(
    runTiles(snap({ task: task({ cost: 0, maxHours: null, activeMs: 12 * 60_000 }) }))[3],
  ).toEqual({ label: 'Budget', value: '12 min', detail: '480k tokens' });
  // Before the first measurement, and before anything is kept.
  const early = runTiles(
    snap({
      task: task({ baseline: null, best: null, experiments: 0, kept: 0, calibration: null }),
      experiments: [],
    }),
  );
  expect(early.slice(0, 3)).toEqual([
    { label: 'Started at', value: '—', detail: 'not measured yet' },
    { label: 'Best kept', value: '—', detail: 'nothing kept yet' },
    { label: 'Attempts', value: '0', detail: 'of 20 · 0 kept' },
  ]);
  // A number that rose says so with its sign; an attempt from before 0.13 has no runs to count.
  const rose = runTiles(
    snap({
      task: task({ baseline: 61.2, best: 66.9, direction: 'maximize' }),
      experiments: [
        attempt(1, 'kept', { decision: { step: 'keep', gain: 5.7, runs: 2 } as never }),
      ],
    }),
  );
  expect(rose[1]).toEqual({
    label: 'Best kept',
    value: '66.9',
    detail: '+9.3% · measured 2 times',
  });
  expect(runTiles(snap({ experiments: [attempt(1, 'kept')] }))[1]!.detail).toBe('-50.0%');
});

test("a run's figures read as people read them, and a best never reads as its start (0.32)", () => {
  // The newcomer's run: "1.1968 / bench seconds · noise ±0.00526308 over 5 runs".
  const calibration = { runs: [1.19, 1.2, 1.2, 1.19, 1.2], mean: 1.1968, sd: 0.00526308 };
  const bench = (best: number) =>
    runTiles(
      snap({
        task: task({ baseline: 1.1968, best, metricName: 'bench seconds', calibration } as never),
        experiments: [attempt(1, 'kept', { metric: best, runs: [best] })],
      }),
    ).slice(0, 2);
  expect(bench(0.291134)).toEqual([
    {
      label: 'Started at',
      value: '1.2',
      detail: 'bench seconds · noise ±0.00526 over 5 runs',
    },
    { label: 'Best kept', value: '0.291', detail: '-75.7% · measured 1 time' },
  ]);
  // A best close to its start: both take the digits that tell them apart, and no more.
  expect(bench(1.1951).map((tile) => tile.value)).toEqual(['1.197', '1.195']);
  expect(bench(1.1966).map((tile) => tile.value)).toEqual(['1.1968', '1.1966']);
});

test('a run that investigates counts findings in place of a number', () => {
  const tiles = runTiles(
    snap({
      task: task({ kind: 'explore', baseline: null, best: null, experiments: 6, kept: 2 }),
      experiments: [],
      findings: [{ status: 'active' }, { status: 'active' }, { status: 'retired' }] as never,
    }),
  );
  expect(tiles.map((t) => t.label)).toEqual(['Findings', 'Attempts', 'Budget']);
  expect(tiles[0]).toMatchObject({ value: '2' });
  expect(tiles[1]).toMatchObject({ value: '6', detail: 'of 20 · 2 with findings' });
});

test('the ideas of a run are rows in four groups, as its Board had them in four columns', () => {
  const ideas = [
    idea(1, 'queued', { priority: 1 }),
    idea(2, 'proposed'),
    idea(3, 'paused'),
    idea(4, 'blocked'),
    idea(5, 'running'),
    idea(6, 'queued'),
    idea(7, 'positive'),
    idea(8, 'negative'),
    idea(9, 'abandoned'),
  ];
  // Agents are on idea 6 now: it is being worked on, whatever its status says.
  const working = (id: number) => (id === 6 ? 2 : 0);
  const groups = ideaGroups(ideas, working);
  expect(groups.map((g) => [g.title, g.finished, g.ideas.map((i) => i.id)])).toEqual([
    ['Up next', false, [1, 2, 3, 4]],
    ['Working', false, [5, 6]],
    ['Worked', true, [7]],
    ['Did not work', true, [8, 9]],
  ]);
  // "Up next" is always there, so a new idea has a place; an empty group of the others is left out.
  expect(ideaGroups([], working).map((g) => g.title)).toEqual(['Up next']);
  expect(ideaGroups([idea(7, 'positive')], working).map((g) => g.title)).toEqual([
    'Up next',
    'Worked',
  ]);
  // The line under an idea. One still to try says where it stands: "Pause" then shows.
  expect(ideaLine(idea(3, 'paused', { experiments: 2, kept: 1 }), 0)).toBe(
    'paused · p2 · 2 tried · 1 kept · lead',
  );
  expect(ideaLine(idea(6, 'queued', { createdBy: 'agent:t1-3' }), 2)).toBe(
    'p2 · 0 tried · 0 kept · 2 on it · agent',
  );
  expect(ideaLine(idea(7, 'positive', { createdBy: 'owner' }), 0)).toBe(
    'p2 · 0 tried · 0 kept · owner',
  );
});

test('an idea moves as it did on the Board: the same five choices, sent to research/plan', () => {
  expect(MOVES.map(([key, label, change]) => [key, label, change])).toEqual([
    ['queue', 'Queue it', { status: 'queued' }],
    ['first', 'Do it first', { priority: 1, status: 'queued' }],
    ['later', 'Lower priority', { priority: 3 }],
    ['pause', 'Pause', { status: 'paused' }],
    ['drop', 'Drop', { status: 'abandoned' }],
  ]);
  // Each is a change to an idea that is there; a new idea is a run's work, so it asks for more.
  for (const [, , change] of MOVES)
    expect(classOf('research/plan', { op: 'set', id: 1, ...change })).toBe('change');
  expect(classOf('research/plan', { op: 'add', title: 'x' })).toBe('run');
});

test('the Attempts tab filters by result, by state, and by what is still to try', () => {
  const words = ['kept', 'discarded', 'running'].map((status) => attemptResult({ status }));
  // A run that plans ahead (ideas, or a lead) offers "up next".
  expect(attemptFilters(words, 'all', true)).toEqual([
    'all',
    'kept',
    'no real gain',
    'worse',
    'broke',
    'running',
    UP_NEXT,
  ]);
  // Without a plan there is nothing next to show, unless the address opened it.
  expect(attemptFilters(words, 'all', false)).not.toContain(UP_NEXT);
  expect(attemptFilters(words, UP_NEXT, false)).toContain(UP_NEXT);
  // A state stays in the list while it is the one chosen, though no attempt is in it any more.
  expect(attemptFilters([], 'stopped', false)).toEqual([
    'all',
    'kept',
    'no real gain',
    'worse',
    'broke',
    'stopped',
  ]);
});

test('a browser that may only watch gets no way to speak to a run', () => {
  const offered = (mode: 'view' | 'full') => {
    const ops = offeredOps(mode);
    return (route: string) => ops.includes(route);
  };
  expect(runVoices(offered('full'))).toEqual({ lead: true, agents: true });
  expect(runVoices(offered('view'))).toEqual({ lead: false, agents: false });
  // Asking the lead needs both: the run's chat, and sending into it.
  expect(runVoices((route) => route !== 'chat/send')).toEqual({ lead: false, agents: true });
  expect(runVoices((route) => route !== 'research/note')).toEqual({ lead: true, agents: false });
});

test('"Tell the agents" lists what the person told the whole run, oldest first', () => {
  const note = (id: number, change: Partial<NoteView> = {}) =>
    ({ id, text: `note ${id}`, author: 'owner', target: 'task', ...change }) as NoteView;
  // As the run lists them, newest first: one from the lead and one for a single agent are not it.
  const notes = [
    note(5),
    note(4, { author: 'lead' }),
    note(3, { target: 'agent:t1-2' }),
    note(2, { retired: 1 }),
    note(1),
  ];
  expect(directions(notes).map((n) => n.id)).toEqual([1, 2, 5]);
  expect(notes.map((n) => n.id)).toEqual([5, 4, 3, 2, 1]);
});
