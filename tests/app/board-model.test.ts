// What the board's pages say and send (0.36, apps/web/src/board/model.ts): pure.
import { expect, test } from 'vitest';
import {
  checkProblem,
  GOAL_LIMITS,
  goalProblem,
  type Goal,
  type GoalCheck,
  type GoalPage,
} from '@mypi/shared';
import {
  ANYONE,
  boardLine,
  draftOf,
  emptyDraft,
  foundCheck,
  goalFrom,
  goalHead,
  ideas,
  LIMIT,
  loose,
  MINE,
  numbersNow,
  onDay,
  pullAddress,
  quarterBetter,
  target,
  typedNumber,
  when,
  type FoundGoal,
} from '../../apps/web/src/board/model.js';

const NUMBER: Extract<GoalCheck, { kind: 'number' }> = {
  kind: 'number',
  name: 'Time of the tests',
  unit: 's',
  direction: 'lower',
  target: 30,
  now: 41,
  noise: 2,
  key: 'test-time',
};
const send = (goal: object) => goalProblem({ id: `g_${'a'.repeat(24)}`, ...goal });

test('the sizes of its fields are the protocol’s', () => {
  const { text, why, command, name, unit } = GOAL_LIMITS;
  expect(LIMIT).toEqual({ text, why, command, name, unit });
});

test('counts what is at work and to take, runs without a goal among them, and nothing of a person', () => {
  const cards = (['work', 'take', 'work', 'done', null] as const).map((column) => ({ column }));
  expect(boardLine(cards)).toBe('2 at work, 1 to take');
  expect(boardLine(cards, 1)).toBe('3 at work, 1 to take');
  const row = (id: string) => ({ id }) as Parameters<typeof loose>[0][number];
  const run = { uid: 'u_ben:t1' } as Goal['run'];
  expect(loose([row('team:u_ben:t1'), row('team:u_ben:t2')], [{ run }, { run: null }])).toEqual([
    row('team:u_ben:t2'),
  ]);
});

test('says a day by its name within a week, and the time of what happened today', () => {
  const now = new Date(2026, 11, 16, 0, 30).getTime();
  const at = (day: number, hour = 23) => new Date(2026, 11, day, hour, 59).getTime();
  expect(onDay(now - 1000, now)).toBe('today');
  expect(onDay(at(15), now)).toBe('yesterday');
  expect(onDay(at(14, 0), now)).toBe('on Monday');
  expect(onDay(at(10), now)).toBe('on Thursday');
  expect(onDay(at(9), now)).toBe('on Dec 9');
  expect(when(new Date(2026, 11, 16, 0, 5).getTime(), now)).toBe('00:05');
  expect(when(at(15), now)).toBe('Dec 15, 23:59');
});

test('who has it, or where it came from, stands under its sentence', () => {
  const page = (patch: Partial<GoalPage>) =>
    goalHead(
      {
        me: 'u_ann',
        author: 'u_ben',
        authorName: 'Ben',
        owner: null,
        ownerName: null,
        from: 'person',
        taken: null,
        created: 1,
        aside: null,
        ...patch,
      } as GoalPage,
      (time) => `${time}h ago`,
    );
  expect(page({})).toBe('Written by Ben 1h ago');
  expect(page({ author: 'u_ann', from: 'mypi' })).toBe('Found by MyPi, put here by you 1h ago');
  expect(page({ owner: 'u_ben', ownerName: 'Ben', taken: 2 })).toBe('Ben took it 2h ago');
  expect(page({ owner: 'u_ann', ownerName: 'Ann', taken: 2 })).toBe('You took it 2h ago');
  expect(page({ aside: { at: 1, by: 'u_ben' } })).toBe('Set aside, so it is not on the board');
});

test('a number says where it is, where it began and what is wanted', () => {
  expect(target(NUMBER)).toBe('under 30 s');
  expect(target({ ...NUMBER, direction: 'higher', target: 80, unit: '%' })).toBe('over 80%');
  expect(target({ ...NUMBER, target: null })).toBe('lower is better');
  const of = (more: object) => numbersNow({ check: NUMBER, passed: null, failed: null, ...more });
  expect(of({})).toBe('41 s ± 2 now');
  expect(of({ failed: { at: 1, value: 36 } })).toBe('36 s now, 41 s at the start');
  expect(of({ check: { kind: 'command', command: 'x' } })).toBe('');
  expect(of({ check: { ...NUMBER, now: null } })).toBe('');
});

test('what a run tried reads in the words of a run’s page, the newest first', () => {
  const recent = [
    { n: 7, status: 'discarded', metric: 43, hypothesis: 'More workers' },
    { n: 8, status: 'kept', metric: 36, hypothesis: 'One database for all' },
    { n: 9, status: 'discarded', metric: 36, hypothesis: '' },
    { n: 10, status: 'discarded', metric: 39, hypothesis: 'Cache the parser' },
    { n: 11, status: 'timeout', metric: null, hypothesis: 'Wait for the network' },
    { n: 12, status: 'running', metric: null, hypothesis: 'Skip the pictures' },
  ];
  const run = { card: { direction: 'minimize', baseline: 41, recent } };
  expect(ideas(run, NUMBER).map(({ text, word, value }) => [text, word, value])).toEqual([
    ['Skip the pictures', 'trying it now', ''],
    ['Wait for the network', 'broke', ''],
    ['Cache the parser', 'worse', '39 s'],
    ['Attempt 9', 'no real gain', '36 s'],
    ['One database for all', 'kept', '36 s'],
    ['More workers', 'worse', '43 s'],
  ]);
  // A computer from before 0.26 sends none.
  expect(ideas({ card: {} }, NUMBER)).toEqual([]);
});

test('the form sends one sentence, a check, and for whom; what is missing is said', () => {
  const draft = (patch: object) =>
    goalFrom({ ...emptyDraft(), text: 'Say why', ...patch }, 'u_ann');
  expect(draft({ text: '  ' })).toEqual({ problem: 'Say in one sentence what is wanted.' });
  expect(draft({ text: ' Say\n why  it failed ' })).toEqual({
    goal: { text: 'Say why it failed', check: { kind: 'look' } },
  });
  expect(draft({ who: 'u_ann' })).toEqual({ goal: { text: 'Say why', check: { kind: 'look' } } });
  expect(draft({ who: 'u_ben', whose: MINE, why: 'Asked often' })).toEqual({
    goal: {
      text: 'Say why',
      why: 'Asked often',
      check: { kind: 'look', who: 'u_ben' },
      take: true,
    },
  });
  expect(draft({ kind: 'command', command: ' ' })).toHaveProperty('problem');
  expect(draft({ kind: 'command', command: ' pnpm test ', whose: 'u_ben' })).toEqual({
    goal: { text: 'Say why', check: { kind: 'command', command: 'pnpm test' }, offer: 'u_ben' },
  });
  expect(draft({ kind: 'number', target: '30' })).toEqual({ problem: 'Say what is measured.' });
  expect(draft({ kind: 'number', name: 'Size', target: 'thirty' })).toHaveProperty('problem');
  const number = draft({ kind: 'number', name: 'Size', target: '1,240.5', unit: 'KB' });
  expect(number).toMatchObject({ goal: { check: { target: 1240.5, now: null, noise: null } } });
  for (const made of [draft({}), number, draft({ whose: ANYONE })])
    expect('goal' in made && send(made.goal)).toBeNull();
});

test('changing a goal keeps what the form does not show, and drops the noise of another number', () => {
  const draft = draftOf({ text: 'Faster tests', why: null, check: NUMBER });
  const same = goalFrom(draft, 'u_ann');
  expect(same).toEqual({ goal: { text: 'Faster tests', check: NUMBER } });
  const other = goalFrom({ ...draft, now: '38', target: '' }, 'u_ann');
  expect(other).toMatchObject({ goal: { check: { now: 38, noise: null, target: null } } });
});

test('reads a number as people type one', () => {
  expect(['', ' ', '30', '1,240', '0.5', '.5', '-3'].map(typedNumber)).toEqual([
    null,
    null,
    30,
    1240,
    0.5,
    0.5,
    -3,
  ]);
  for (const odd of ['thirty', '30 s', '1.2.3', '1e9', '--1']) expect(typedNumber(odd)).toBeNaN();
});

const found = (patch: Partial<FoundGoal>): FoundGoal => ({
  name: 'test-time',
  kind: 'optimize',
  title: 'Make the tests faster',
  why: 'They take long.',
  text: '# Metric\ncommand: npm test\nname: test seconds\n',
  value: 4.21,
  sd: 0.0612345,
  unit: 's',
  direction: 'minimize',
  ...patch,
});
test('a found goal asks for a quarter better, in a number people would write', () => {
  const better = (value: number, unit = 's', direction: FoundGoal['direction'] = 'minimize') =>
    quarterBetter({ value, unit, direction });
  expect(better(4.21)).toBe(3.2);
  expect(better(1240, 'ms')).toBe(930);
  expect(better(42, 'problems')).toBe(31);
  expect(better(1, 'problems')).toBe(0);
  expect(better(20_000, 'ops/sec', 'maximize')).toBe(25_000);
  // A share: never 100% or more by this alone.
  expect(better(60, '%', 'maximize')).toBe(75);
  expect(better(90, '%', 'maximize')).toBe(95);
  for (const value of [0.004, 1, 7, 99.5, 41])
    for (const unit of ['s', '%'])
      expect(better(value, unit, 'maximize'), `${value}${unit}`).toBeGreaterThan(value);
});

test('a found goal has the number as it was measured, with the name MyPi measures it by', () => {
  expect(foundCheck(found({}), 3)).toEqual({
    ...NUMBER,
    target: 3,
    now: 4.21,
    noise: 0.06123,
    key: 'test-time',
  });
  const bench = foundCheck(found({ name: 'bench-time-2', direction: 'maximize', sd: 0 }), null);
  expect(bench).toMatchObject({ name: 'test seconds', direction: 'higher', noise: null });
  expect(foundCheck(found({ name: 'odd', text: '' }), 1)).toMatchObject({
    name: 'Make the tests faster',
  });
  const build = found({ kind: 'build', text: '# Acceptance\ncommand: npm test\nparse: exit-code' });
  expect(foundCheck(build, null)).toEqual({ kind: 'command', command: 'npm test' });
  expect(foundCheck(found({ kind: 'build', text: '# Goal\nIt works.' }), null)).toBeNull();
  for (const goal of [found({}), build, found({ name: 'coverage', unit: '%' })])
    expect(checkProblem(foundCheck(goal, 1))).toBeNull();
});

test('links a pull request only where its project is on GitHub', () => {
  expect(pullAddress('github.com/acme/api', 214)).toBe('https://github.com/acme/api/pull/214');
  for (const remote of ['gitlab.com/acme/api', 'github.com/acme', 'root:abc', undefined])
    expect(pullAddress(remote, 214)).toBeUndefined();
  expect(pullAddress('github.com/acme/api', undefined)).toBeUndefined();
});
