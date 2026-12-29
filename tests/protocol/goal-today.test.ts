// What Today says of a board (0.36, packages/protocol/src/goal-today.ts): the same from the server and from a computer.
import { expect, test } from 'vitest';
import {
  GOAL_LIMITS,
  goalCard,
  goalNeeds,
  lapsed,
  type Goal,
  type GoalPerson,
} from '../../packages/protocol/src/index.js';

const NOW = Date.UTC(2026, 11, 16);
const NAMES = { u_ann: 'Ann', u_ben: 'Ben' };
const ANN: GoalPerson = { id: 'u_ann', leads: false };
const goal = (patch: Partial<Goal>): Goal => ({
  id: 'g_1',
  project: 'p_api',
  n: 1,
  text: 'Keep drafts when offline',
  why: null,
  check: { kind: 'command', command: 'pnpm test drafts' },
  from: 'person',
  author: 'u_ben',
  owner: null,
  offered: null,
  taken: null,
  run: null,
  branch: null,
  passed: null,
  failed: null,
  pull: null,
  done: null,
  aside: null,
  created: NOW - 5000,
  updated: NOW - 5000,
  seq: 1,
  ...patch,
});
const needs = (goals: Partial<Goal>[], news: string[] = []) =>
  goalNeeds({ cards: goals.map((one) => goalCard(goal(one), NAMES, ANN)), me: ANN.id, news }, NOW);
const words = (patch: Partial<Goal>, news: string[] = []) =>
  needs([patch], news).map(({ id, acts }) => [id, ...acts.map(({ act }) => act)]);
const LOOK = { kind: 'look', who: 'u_ann' } as const;

test('a card that a run got by itself asks nothing, and leaves the board after two weeks', () => {
  const old = { updated: NOW - GOAL_LIMITS.quietMs };
  const own = { from: 'run', author: 'u_ann', owner: 'u_ann', ...old } as const;
  expect(words(own)).toEqual([]);
  expect(lapsed(goal(own), NOW)).toBe(true);
  // Not one that is spoken of still, that a run works on, or that somebody took over.
  expect(lapsed(goal({ ...own, updated: NOW - GOAL_LIMITS.quietMs + 1 }), NOW)).toBe(false);
  expect(lapsed(goal({ ...own, run: { uid: 'u_ann:t_1' } }), NOW)).toBe(false);
  expect(lapsed(goal({ ...own, author: 'u_ben' }), NOW)).toBe(false);
  expect(words({ ...own, author: 'u_ben' })).toEqual([['goal:quiet:g_1', 'done', 'free', 'aside']]);
  expect(lapsed(goal({ ...own, from: 'person' }), NOW)).toBe(false);
});
test('says nothing of a goal that does not need the person', () => {
  expect(words({})).toEqual([]);
  expect(words({ owner: 'u_ann' })).toEqual([]);
  expect(words({ owner: 'u_ann', offered: 'u_ben' })).toEqual([]);
  // Only somebody else's quiet is theirs, and one that is over is nobody's.
  const old = { updated: NOW - GOAL_LIMITS.quietMs };
  expect(words({ owner: 'u_ben', ...old })).toEqual([]);
  expect(words({ owner: 'u_ann', aside: { at: 1, by: 'u_ann' }, ...old })).toEqual([]);
  const done = { at: 1, how: 'said', by: 'u_ann' } as const;
  expect(words({ owner: 'u_ann', done, ...old })).toEqual([]);
});

test('one that is offered: by its owner, or by whoever wrote it', () => {
  expect(words({ offered: 'u_ann' })).toEqual([['goal:offered:g_1', 'take', 'refuse']]);
  const [need] = needs([{ owner: 'u_ben', offered: 'u_ann', why: 'You know it best.' }]);
  expect(need).toMatchObject({
    title: 'Ben offers you a goal: Keep drafts when offline',
    detail: 'You know it best.',
  });
  // Taking says what the computer then tells, and that is nothing when a person looks.
  expect(need!.acts[0]!.confirm).toContain('when this check passes');
  const [look] = needs([{ offered: 'u_ann', check: LOOK }]);
  expect(look!.acts[0]!.confirm).toBe('Take it? It is yours then.');
});

test('one to look at, with the commit that was there; after "not yet" only once something happened', () => {
  const pull = { number: 7, state: 'open', head: 'abc1234', headAt: NOW - 9000 } as const;
  const at = { owner: 'u_ben', check: LOOK, pull };
  expect(words(at)).toEqual([['goal:look:g_1', 'good', 'not-good']]);
  expect(needs([at])[0]!.acts[0]).toMatchObject({ act: 'good', saw: 'abc1234' });
  expect(words({ ...at, failed: { at: NOW - 5003 } })).toEqual([]);
  expect(words({ ...at, failed: { at: NOW - 60_000 } })).toHaveLength(1);
  // Nobody has it yet, or somebody else looks.
  expect(words({ ...at, owner: null })).toEqual([]);
  expect(words({ ...at, check: { kind: 'look', who: 'u_ben' } })).toEqual([]);
});

test('one of the person’s own without a sign of life for two weeks, from that moment on', () => {
  const quiet = (ms: number) => words({ owner: 'u_ann', updated: NOW - ms });
  expect(quiet(GOAL_LIMITS.quietMs - 1)).toEqual([]);
  expect(quiet(GOAL_LIMITS.quietMs)).toEqual([['goal:quiet:g_1', 'done', 'free', 'aside']]);
});

test('one that they follow is done, until they have seen it; the newest is first', () => {
  const done = { at: NOW, how: 'merged' } as const;
  expect(words({ owner: 'u_ben', done })).toEqual([]);
  expect(words({ owner: 'u_ben', done }, ['g_1'])).toEqual([['goal:done:g_1', 'seen']]);
  expect(
    needs(
      [
        { id: 'g_old', offered: 'u_ann', updated: 1 },
        { id: 'g_new', done, owner: 'u_ben', updated: 2 },
      ],
      ['g_new'],
    ).map(({ goal: one }) => one.id),
  ).toEqual(['g_new', 'g_old']);
});

test('no sentence of it has more than 25 words', () => {
  const all = needs(
    [
      { offered: 'u_ann' },
      { owner: 'u_ben', check: LOOK },
      { owner: 'u_ann', updated: 1 },
      { id: 'g_2', owner: 'u_ben', done: { at: 1, how: 'merged' } },
    ],
    ['g_2'],
  );
  expect(all).toHaveLength(4);
  for (const { title, detail, acts } of all)
    for (const said of [title, detail, ...acts.flatMap((act) => [act.confirm ?? '', act.done])])
      for (const line of said.split(/(?<=[.?!:])\s/))
        expect(line.split(/\s+/).length, line).toBeLessThanOrEqual(25);
});
