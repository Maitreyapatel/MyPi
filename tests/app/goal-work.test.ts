// A goal of a team's board as work on this computer (0.36, STEP4 A3): Ben lets his MyPi try one that Chen wrote. The run
// goes through the real worker, with a stand-in model. And the card that a run gets by itself. What a session says of a
// goal has its own file (goal-heard.test.ts).
import { describe, expect, it, vi } from 'vitest';
import type { GoalCard, GoalCheck, TaskView } from '@mypi/shared';
import type { LocalGoalPage } from '@mypi/team';
import {
  begin,
  CHECK,
  ben,
  card,
  chen,
  events,
  goalWorld,
  starts,
  team,
  told,
  work,
  writes,
} from '../helpers/goal-work.js';
import { submit, write } from '../helpers/request-work.js';
import { refusal, until } from '../helpers/two-projects.js';

goalWorld();

describe('let my MyPi try it', () => {
  it('a goal that Chen wrote: Ben starts, the run passes the check 3 of 3 times, and Chen sees it', async () => {
    const place = await begin({
      work: (n) =>
        n < 2
          ? [submit('Nothing yet')]
          : [write('src/orders.js', "exports.field = () => 'state';\n"), submit('Name it')],
    });
    const id = await writes(chen, 'The orders route names its field state');
    const page = await starts(id);
    expect(page).toMatchObject({ ownerName: 'Ben', column: 'work', here: true });
    expect(page.task).toBeTruthy();
    const { spec } = place.store.get(page.task!)!;
    expect(spec).toMatchObject({
      kind: 'build',
      goal: 'The orders route names its field state',
      metric: { command: 'node test/state.test.js' },
      scope: { readOnly: expect.arrayContaining(['test/state.test.js']) },
    });
    await until(async () => (await card(chen, id))?.column === 'checked', 25_000);
    const done = await card(chen, id);
    expect(done).toMatchObject({
      line: {
        tone: 'good',
        parts: [{ code: 'node test/state.test.js' }, { text: 'passed, 3 of 3 in a fresh copy' }],
      },
      run: { uid: `${ben.id}:${page.task}`, ended: true },
      branch: place.store.get(page.task!)!.branch,
    });
    expect(done.passed!.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(await events(id)).toEqual([
      'Chen wrote it',
      'Ben took it',
      'The run began',
      'The run ended',
      'The check passed',
    ]);
    // What the check printed went nowhere.
    expect(JSON.stringify(told())).not.toContain('SECRETWORD');
    expect(JSON.stringify([...team.server.fake.goals.goals.values()])).not.toContain('SECRETWORD');
  }, 90_000);

  it('a check that passes today: nothing is tried, and the card says so', async () => {
    await begin({}, { spawn: () => expect.unreachable('no run') });
    const id = await writes(chen, 'The orders load', {
      kind: 'command',
      command: 'node test/orders.test.js',
    });
    expect(await refusal(starts(id))).toBe('Its check passes already, so there is nothing to try.');
    await until(async () => (await card(chen, id))?.column === 'checked');
    expect(await card(chen, id)).toMatchObject({
      ownerName: 'Ben',
      passed: { how: 'fresh', of: [1, 1] },
    });
  }, 60_000);

  it('a check that cannot run is no goal for a run: nobody takes it, and it says why', async () => {
    await begin({}, { spawn: () => expect.unreachable('no run') });
    const id = await writes(chen, 'Impossible', {
      kind: 'command',
      command: 'no-such-program --now',
    });
    expect(await refusal(starts(id))).toMatch(/no-such-program/);
    expect((await card(ben, id)).column).toBe('take');
  }, 60_000);

  it('a number that MyPi found: measured here as this MyPi finds it, with the target of the goal', async () => {
    const started: string[] = [];
    const place = await begin({}, { spawn: (task) => void started.push(task.id) });
    const check: GoalCheck = {
      kind: 'number',
      name: 'time of npm test',
      unit: 's',
      direction: 'lower',
      target: 0.5,
      now: 2,
      noise: null,
      key: 'test-time',
    };
    const id = await writes(chen, 'Make the tests faster', check, { from: 'mypi' });
    const { task } = await starts(id);
    expect(started).toEqual([task]);
    expect(place.store.get(task!)!.spec!.metric).toMatchObject({
      direction: 'minimize',
      target: 0.5,
    });
    // One that nobody's MyPi finds in this repository.
    const other = await writes(
      chen,
      'A smaller bundle',
      { ...check, key: 'no-such-measure' },
      { from: 'mypi' },
    );
    expect(await refusal(starts(other))).toBe(
      'Your MyPi does not find this number in api on this computer.',
    );
  }, 60_000);

  it('the command that runs is the one Ben saw: Chen changed it meanwhile, and nothing starts', async () => {
    await begin({}, { spawn: () => expect.unreachable('no run') });
    const id = await writes(chen, 'The orders route names its field state');
    const { saw } = { saw: (CHECK as { command: string }).command };
    await chen.route('/goals/act', {
      id,
      act: 'edit',
      check: { kind: 'command', command: 'node test/other.test.js' },
    });
    const not = 'This goal is not as you saw it any more, so nothing started.';
    expect(await refusal(ben.route('/goals/start', { id, saw }))).toBe(not);
    // Nor when nobody says what they saw.
    expect(await refusal(ben.route('/goals/start', { id }))).toBe(not);
    expect((await card(chen, id)).column).toBe('take');
  }, 60_000);

  it('Chen changes it in the moment between the first try and the taking: Ben gives it back', async () => {
    await begin({}, { spawn: () => expect.unreachable('no run') });
    const id = await writes(chen, 'The orders route names its field state');
    const goals = ben.sync.goals!;
    const act = goals.act.bind(goals);
    let first = true;
    goals.act = async (goal, body) => {
      if (first) {
        first = false;
        await chen.route('/goals/act', {
          id,
          act: 'edit',
          check: { kind: 'command', command: 'node test/other.test.js' },
        });
      }
      return act(goal, body);
    };
    expect(await refusal(starts(id))).toBe(
      'This goal is not as you saw it any more, so nothing started.',
    );
    await until(async () => (await card(chen, id)).column === 'take');
  }, 60_000);

  it('without a sandbox, a command that a teammate wrote starts only after a yes to that', async () => {
    const started: string[] = [];
    await begin({}, { spawn: (task) => void started.push(task.id) });
    ben.sync.goals!.sandbox = () => false;
    const id = await writes(chen, 'The orders route names its field state');
    const page = await ben.route<LocalGoalPage>('/goals/get', { id });
    expect(page.bare).toBe(true);
    expect(await refusal(starts(id, { unsandboxed: undefined }))).toBe(
      'A teammate wrote this command, and this computer cannot isolate it. It would run as you.',
    );
    expect(started).toEqual([]);
    expect((await starts(id)).task).toBe(started[0]);
    // His own words need no such yes.
    const own = await writes(ben, 'My own goal');
    expect((await ben.route<LocalGoalPage>('/goals/get', { id: own })).bare).toBe(false);
  }, 60_000);

  it('results of runs are switched off: the goal is his, and the team hears nothing of the run', async () => {
    const place = await begin({}, { spawn: () => {} });
    ben.memory.updateSettings({ teamShareRuns: false } as never);
    const id = await writes(chen, 'The orders route names its field state');
    const page = await starts(id);
    expect(page).toMatchObject({ ownerName: 'Ben', tells: false });
    place.store.update(page.task!, { state: 'done', branch: 'mypi/quiet', experiments: 3 });
    const heard = place.told.length;
    await until(() => place.told.length > heard + 5);
    await ben.sync.sync();
    expect(told()).toEqual([]);
    expect(await card(chen, id)).toMatchObject({ column: 'work', run: null, branch: null });
  }, 60_000);

  it('only its person starts it; one that somebody has, or that someone looks at, does not start', async () => {
    await begin({}, { spawn: () => expect.unreachable('no run') });
    const id = await writes(chen, 'The orders route names its field state');
    expect(await refusal(starts(id, { agent: 'claude-code' }))).toBe('Only you start this.');
    await chen.route('/goals/act', { id, act: 'take' });
    await until(async () => (await card(ben, id)).ownerName === 'Chen');
    expect(await refusal(starts(id))).toBe('Chen has this goal.');
    const look = await writes(chen, 'A calmer page', { kind: 'look' });
    expect(await refusal(starts(look))).toBe(
      'Someone looks at this goal, so no run can tell that it is done.',
    );
  }, 60_000);
});

it('a run that breaks off says nothing of the check, and the goal stays with its owner', async () => {
  const place = await begin({}, { spawn: () => {} });
  const id = await writes(chen, 'The orders route names its field state');
  const { task } = await starts(id);
  await until(async () => (await card(chen, id))?.run);
  place.store.update(task!, { state: 'failed', error: 'Pi could not run.' });
  await until(async () => (await card(chen, id)).run?.ended);
  expect(await card(chen, id)).toMatchObject({
    column: 'work',
    ownerName: 'Ben',
    failed: null,
    passed: null,
  });
  // It can be tried again.
  expect((await starts(id)).task).not.toBe(task);
}, 30_000);

describe('a run of a goal, and what happens beside it', () => {
  const ended = {
    state: 'done',
    branch: 'mypi/state',
    confirmation: { verdict: 'confirmed', pairs: [], commit: 'a'.repeat(40) } as never,
  } as const;
  let place: Awaited<ReturnType<typeof begin>>;
  let id: string;
  let task: string;
  const runs = async () => {
    place = await begin({}, { spawn: () => {} });
    id = await writes(chen, 'The orders route names its field state');
    task = (await starts(id)).task!;
    await until(async () => (await card(chen, id))?.run);
  };
  it('the service was off when it ended: the card hears it all the same', async () => {
    await runs();
    const off = place.d.events.emit;
    place.d.events.emit = () => {};
    place.store.update(task, ended);
    await work.caughtUp(async () => ({ task: place.store.get(task)!, experiments: [] }) as never);
    await until(async () => (await card(chen, id)).column === 'checked');
    expect(await card(chen, id)).toMatchObject({ run: { ended: true }, branch: 'mypi/state' });
    place.d.events.emit = off;
  }, 60_000);
  it('Ben sets the goal aside and brings it back: how the run ended is there', async () => {
    await runs();
    await ben.route('/goals/act', { id, act: 'aside' });
    place.store.update(task, ended);
    await until(async () => (await card(chen, id)).run?.ended);
    await ben.route('/goals/act', { id, act: 'back' });
    await until(async () => (await card(chen, id)).column === 'checked');
  }, 60_000);
  it('an earlier run that goes on again gets no card of its own', async () => {
    await runs();
    place.store.update(task, { state: 'stopped' });
    await until(async () => (await card(chen, id)).run?.ended);
    const second = (await starts(id)).task!;
    await until(async () => (await card(chen, id)).run?.uid.endsWith(second));
    place.store.update(task, { state: 'running' });
    const heard = place.told.length;
    await until(() => place.told.length > heard + 10);
    await ben.sync.sync();
    const { cards } = await chen.route<{ cards: GoalCard[] }>('/goals/board', {});
    expect(cards).toHaveLength(1);
    expect(cards[0]!.run!.uid).toContain(second);
  }, 60_000);
  it('the goal has another check when Ben takes it again: the run of the one before says nothing', async () => {
    await runs();
    await ben.route('/goals/act', { id, act: 'free' });
    await until(async () => (await card(chen, id)).column === 'take');
    const check = { kind: 'command', command: 'node test/other.test.js' };
    await chen.route('/goals/act', { id, act: 'edit', check });
    await until(async () => JSON.stringify((await card(ben, id)).check) === JSON.stringify(check));
    await ben.route('/goals/act', { id, act: 'take' });
    place.store.update(task, ended);
    const heard = place.told.length;
    await until(() => place.told.length > heard + 10);
    await ben.sync.sync();
    expect(await card(chen, id)).toMatchObject({ column: 'work', run: null, passed: null });
  }, 60_000);
  it('a number counts as it was measured at the end, not as the best try had it', async () => {
    await begin({}, { spawn: () => {} });
    const check: GoalCheck = {
      kind: 'number',
      name: 'time of npm test',
      unit: 's',
      direction: 'lower',
      target: 30,
      now: 41,
      noise: 2,
      key: 'test-time',
    };
    const said = async (again: number[]) => {
      const goal = await writes(chen, `Under 30 s, then ${again.join()}`, check, { from: 'mypi' });
      await ben.route('/goals/act', { id: goal, act: 'take' });
      const uid = `t_${again[0]}`;
      ben.sync.goals!.work(goal, uid);
      ben.sync.goals!.say(goal, { run: { uid: `${ben.id}:${uid}` } });
      await until(async () => (await card(ben, goal)).run);
      const one = {
        ...{ id: uid, kind: 'optimize', state: 'done', best: 29.8, baseline: 41, experiments: 3 },
        confirmation: { verdict: 'confirmed', pairs: again.map((value) => [41, value]) },
      };
      await work.follow({ task: one, experiments: [] } as never, true);
      await until(async () => (await card(chen, goal)).run?.ended);
      return card(chen, goal);
    };
    expect(await said([31, 31.2, 30.8])).toMatchObject({ column: 'work', failed: { value: 31 } });
    expect(await said([29, 30, 28])).toMatchObject({ column: 'checked', passed: { value: 29 } });
  }, 60_000);
});

describe('a run of a team’s project', () => {
  const launch = async (more: Record<string, unknown> = {}, command = 'node test/state.test.js') =>
    (
      await ben.route<{ task: TaskView }>('/research/launch', {
        repo: team.repo,
        name: 'state',
        text: `# Goal\nThe orders route names its field state\n\n# Acceptance\ncommand: ${command}\nparse: exit-code\n\n# Scope\neditable: src/**\n\n# Budget\nexperiments: 3   hours: 1\n`,
        ...more,
      })
    ).task;
  it('gets its card by itself, once, in At work', async () => {
    const place = await begin({}, { spawn: () => {} });
    const task = await launch();
    const [made] = await until(async () => {
      const { cards } = await chen.route<{ cards: GoalCard[] }>('/goals/board', {});
      return cards.length > 0 && cards;
    });
    expect(made).toMatchObject({
      text: 'The orders route names its field state',
      column: 'work',
      ownerName: 'Ben',
      from: 'run',
      check: { kind: 'command', command: 'node test/state.test.js' },
    });
    const heard = place.told.length;
    await until(() => place.told.length > heard + 5);
    expect(ben.sync.goals!.goalOfTask(task.id)).toBe(made!.id);
    await ben.sync.sync();
    expect((await chen.route<{ cards: GoalCard[] }>('/goals/board', {})).cards).toHaveLength(1);
  }, 60_000);
  it('results are switched off after its card is there: the card stops, and hears nothing more', async () => {
    const place = await begin({}, { spawn: () => {} });
    const task = await launch();
    const [made] = await until(async () => {
      const { cards } = await chen.route<{ cards: GoalCard[] }>('/goals/board', {});
      return cards[0]?.run && cards;
    });
    ben.memory.updateSettings({ teamShareRuns: false } as never);
    const before = told().length;
    place.store.update(task.id, {
      state: 'done',
      branch: 'mypi/after-off',
      best: 1,
      experiments: 3,
      confirmation: { verdict: 'confirmed', commit: 'a'.repeat(40) } as never,
    });
    await until(async () => !(await card(chen, made!.id)).run);
    const heard = place.told.length;
    await until(() => place.told.length > heard + 5);
    await ben.sync.sync();
    expect(told().slice(before)).toEqual([expect.objectContaining({ body: { run: null } })]);
    expect(await card(chen, made!.id)).toMatchObject({
      column: 'work',
      branch: null,
      passed: null,
    });
  }, 60_000);
  it('the answer that its card was made is lost: there is one card all the same', async () => {
    const place = await begin({}, { spawn: () => {} });
    const real = globalThis.fetch;
    let lost = 0;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const answer = await real(url, init);
      if (init?.method === 'POST' && /\/goals$/.test(String(url)) && ++lost === 1)
        throw new TypeError('fetch failed');
      return answer;
    }) as typeof fetch;
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      const task = await launch();
      await until(() => lost === 1);
      await ben.sync.sync();
      await until(() => ben.sync.goals!.goalOfTask(task.id));
      expect((await chen.route<{ cards: GoalCard[] }>('/goals/board', {})).cards).toHaveLength(1);
      // Its person deletes the card while the run goes on: it stays away.
      const [one] = (await ben.route<{ cards: GoalCard[] }>('/goals/board', {})).cards;
      await ben.route('/goals/delete', { id: one!.id });
      vi.setSystemTime(Date.now() + 60_000);
      const asked = lost;
      const heard = place.told.length;
      await until(() => place.told.length > heard + 10);
      await ben.sync.sync();
      expect(lost).toBe(asked);
      expect((await ben.route<{ cards: GoalCard[] }>('/goals/board', {})).cards).toEqual([]);
    } finally {
      vi.useRealTimers();
      globalThis.fetch = real;
    }
  }, 60_000);
  it('home folders in its command are not named', async () => {
    await begin({}, { spawn: () => {} });
    await launch({}, 'node /home/somebody/plans/check.js');
    const [made] = await until(async () => {
      const { cards } = await chen.route<{ cards: GoalCard[] }>('/goals/board', {});
      return cards.length > 0 && cards;
    });
    expect(made!.check).toEqual({ kind: 'command', command: 'node ~/plans/check.js' });
  }, 60_000);
  it('never a private one, nor one while results stay here', async () => {
    const place = await begin({}, { spawn: () => {} });
    const secret = await launch({ private: true });
    ben.memory.updateSettings({ teamShareRuns: false } as never);
    const quiet = await launch({ name: 'quiet' });
    const heard = (task: TaskView) => place.told.filter((event) => event.task === task.id).length;
    await until(() => heard(secret) > 5 && heard(quiet) > 5);
    await ben.sync.sync();
    expect((await ben.route<{ cards: GoalCard[] }>('/goals/board', {})).cards).toEqual([]);
  }, 60_000);
});
