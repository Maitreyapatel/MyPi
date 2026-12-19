// The Work list (apps/web/src/work/list.ts): runs, sessions and (0.31) watches as rows of one
// list, its filters, and what a project's page says about how it syncs (apps/web/src/sync.ts).
// From 0.32 the numbers of its rows, a project's runs, Today's and What was tried's.
import { expect, test } from 'vitest';
import type { SessionView, TaskView, TriedRow, WatchView } from '@mypi/shared';
import { triedNumbers } from '../../apps/web/src/project/tried-numbers.js';
import { projectSync, type CloudStatus } from '../../apps/web/src/sync.js';
import { inProject, runProgress } from '../../apps/web/src/today/feed.js';
import {
  agentsIn,
  filterRows,
  metricProgress,
  nameProjects,
  projectsIn,
  rowInProject,
  runRow,
  sessionRow,
  teamRows,
  watchRow,
  WORK_KINDS,
} from '../../apps/web/src/work/list.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
/** A change to a view; `undefined` takes a field away, as an older computer leaves it out. */
type Change<T> = { [K in keyof T]?: T[K] | undefined };
const task = (id: string, change: Change<TaskView> = {}) =>
  ({
    id,
    name: id,
    kind: 'optimize',
    state: 'done',
    repo: '/code/api',
    project: 'git:api',
    projectName: 'api',
    agent: 'pi',
    baseline: 100,
    best: 80,
    experiments: 4,
    kept: 2,
    maxExperiments: 10,
    openQuestions: 0,
    stopReason: null,
    error: null,
    created: NOW - 9 * HOUR,
    started: NOW - 8 * HOUR,
    ended: NOW - 7 * HOUR,
    ...change,
  }) as TaskView;
const session = (id: string, change: Change<SessionView> = {}) =>
  ({
    id,
    title: id,
    project: { name: 'web', root: '/code/web' },
    scope: 'git:web',
    cwd: '/code/web',
    live: false,
    state: 'ended',
    via: 'terminal',
    activity: NOW - 2 * HOUR,
    started: NOW - 3 * HOUR,
    ...change,
  }) as SessionView;
const rows = () => [
  runRow(task('speed'), NOW),
  runRow(
    task('landing', {
      kind: 'build',
      state: 'running',
      project: 'git:web',
      projectName: 'web',
      repo: '/code/web',
      agent: 'claude-code',
      ended: null,
    }),
    NOW,
  ),
  runRow(task('why', { kind: 'explore', state: 'stopped', openQuestions: 0, agent: 'codex' }), NOW),
  runRow(task('asks', { state: 'running', openQuestions: 1, ended: null }), NOW),
  sessionRow(session('pi:s1', { agent: 'pi', live: true, state: 'idle', via: 'dashboard' })),
  sessionRow(session('claude:s2', { agent: 'claude-code', activity: NOW - 5 * HOUR })),
];
const titles = (list: { title: string }[]) => list.map((row) => row.title);
/** A watch of `/code/api` on main, measured an hour ago: quiet, and every day at 02:00. */
const watch = (id: string, change: Change<WatchView> = {}) =>
  ({
    id,
    name: 'latency',
    repo: '/code/api',
    project: 'git:api',
    projectName: 'api',
    branch: 'main',
    kind: 'optimize',
    metric: 'latency_ms',
    direction: 'minimize',
    everyMs: null,
    atMinute: 120,
    nextAt: NOW + 20 * HOUR,
    state: 'watching',
    goodCommit: 'a'.repeat(40),
    goodValue: 512,
    noiseSd: 8,
    noiseDf: 6,
    threshold: 0,
    repeat: 3,
    lastCommit: 'a'.repeat(40),
    lastValue: 515,
    lastAt: NOW - HOUR,
    lastError: null,
    trippedCommit: null,
    trippedValue: null,
    trippedAt: null,
    reason: 'Within the noise at aaaaaaa: 515 ms against 512 ms',
    alerted: false,
    investigation: null,
    measuring: false,
    created: NOW - 30 * HOUR,
    ...change,
  }) as WatchView;

test('a run and a session become rows: kind, project, agent, state word and one line of progress', () => {
  expect(runRow(task('speed'), NOW)).toEqual({
    id: 'run:speed',
    kind: 'optimize',
    title: 'speed',
    href: '#/research/speed',
    project: { name: 'api', scope: 'git:api', root: '/code/api' },
    agent: 'pi',
    word: expect.objectContaining({ label: 'done' }),
    progress: '4 of 10 tries · best 80 (-20.0%)',
    at: NOW - 7 * HOUR,
  });
  // A run at work is active now. One from a computer before 0.29 names its project by its
  // folder, and its agent only when a model was chosen for it.
  const older = runRow(
    task('old', { state: 'running', projectName: undefined, agent: undefined, ended: null }),
    NOW,
  );
  expect(older).toMatchObject({ project: { name: 'api' }, at: NOW });
  expect(older.agent).toBeUndefined();
  expect(runRow(task('m', { agent: undefined, model: 'codex/gpt-5' })).agent).toBe('codex');
  expect(runRow(task('b', { kind: 'build' })).progress).toBe('4 of 10 tries · 2 kept');
  expect(runRow(task('e', { kind: 'explore', maxExperiments: null })).progress).toBe('4 rounds');

  expect(
    sessionRow(
      session('claude:s2', {
        agent: 'claude-code',
        live: true,
        state: 'waiting',
        waiting: { kind: 'approval', title: 'Allow bash: make?' },
        via: 'dashboard',
      }),
    ),
  ).toEqual({
    id: 'session:claude:s2',
    kind: 'session',
    title: 'claude:s2',
    href: '#/sessions/claude%3As2',
    project: { name: 'web', scope: 'git:web', root: '/code/web' },
    agent: 'claude-code',
    word: expect.objectContaining({ label: 'needs you' }),
    progress: 'Allow bash: make? · from a browser',
    at: NOW - 2 * HOUR,
  });
  // A session with no agent named is Pi's; an ended one says when it was last active.
  const ended = sessionRow(session('s3', { activity: Date.now() - 2 * HOUR }));
  expect(ended).toMatchObject({ agent: 'pi', progress: 'active 2h ago · terminal' });
  expect(ended.word.label).toBe('stopped');
});

test('the list is newest activity first, and each filter narrows it', () => {
  const all = rows();
  // Runs at work or waiting for an answer are active now; then by when each was last active.
  expect(titles(filterRows(all, {}))).toEqual([
    'landing',
    'asks',
    'pi:s1',
    'claude:s2',
    'speed',
    'why',
  ]);
  expect(titles(filterRows(all, { kind: 'runs' }))).toEqual(['landing', 'asks', 'speed', 'why']);
  expect(titles(filterRows(all, { kind: 'sessions' }))).toEqual(['pi:s1', 'claude:s2']);
  expect(titles(filterRows(all, { kind: 'optimize' }))).toEqual(['asks', 'speed']);
  expect(titles(filterRows(all, { kind: 'build' }))).toEqual(['landing']);
  expect(titles(filterRows(all, { kind: 'explore' }))).toEqual(['why']);
  expect(titles(filterRows(all, { agent: 'claude-code' }))).toEqual(['landing', 'claude:s2']);
  expect(titles(filterRows(all, { agent: 'codex' }))).toEqual(['why']);
  expect(titles(filterRows(all, { state: 'running' }))).toEqual(['landing']);
  expect(titles(filterRows(all, { state: 'needs you' }))).toEqual(['asks']);
  expect(titles(filterRows(all, { state: 'done' }))).toEqual(['pi:s1', 'speed']);
  expect(titles(filterRows(all, { state: 'stopped' }))).toEqual(['claude:s2', 'why']);
  expect(titles(filterRows(all, { project: 'git:web' }))).toEqual([
    'landing',
    'pi:s1',
    'claude:s2',
  ]);
  // Filters add up.
  expect(titles(filterRows(all, { kind: 'runs', project: 'git:api', state: 'done' }))).toEqual([
    'speed',
  ]);
  expect(filterRows(all, { kind: 'sessions', agent: 'codex' })).toEqual([]);
  // What the filters offer: the agents and the projects the list has.
  expect(agentsIn(all)).toEqual(['pi', 'claude-code', 'codex']);
  expect(agentsIn(filterRows(all, { kind: 'sessions' }))).toEqual(['pi', 'claude-code']);
  expect(projectsIn(all)).toEqual([
    { scope: 'git:api', name: 'api' },
    { scope: 'git:web', name: 'web' },
  ]);
});

test('one project has one name in the list; a session with no project id is found by its folder', () => {
  // A session names its project by its folder; a run by the name its page has. The run's wins.
  const renamed = nameProjects([
    sessionRow(session('s1', { project: { name: 'web', root: '/code/web' } })),
    runRow(task('landing', { project: 'git:web', projectName: 'Web shop', repo: '/code/web' })),
  ]);
  expect(renamed.map((row) => row.project!.name)).toEqual(['Web shop', 'Web shop']);
  expect(projectsIn(renamed)).toEqual([{ scope: 'git:web', name: 'Web shop' }]);
  // A project's page keeps its own rows. A session from a computer before 0.29 names no id.
  const web = { scope: 'git:web', root: '/code/web' };
  const before = sessionRow(session('old', { scope: undefined }));
  expect(rowInProject(before, web)).toBe(true);
  expect(rowInProject(before, { scope: 'git:api', root: '/code/api' })).toBe(false);
  expect(rowInProject(sessionRow(session('s')), web)).toBe(true);
  // An id says it, whatever the folder: a project merged into this one keeps its own folder.
  expect(rowInProject(sessionRow(session('m', { cwd: '/code/old' })), web)).toBe(true);
  expect(rowInProject(runRow(task('speed')), web)).toBe(false);
  // Today's items in one project: by its id, or by its name where an item names no id.
  const items = [
    { id: 'a', project: { name: 'web', scope: 'git:web' } },
    { id: 'b', project: { name: 'web' } },
    { id: 'c', project: { name: 'web', scope: 'git:other' } },
    { id: 'd' },
  ];
  expect(inProject(items, { scope: 'git:web', name: 'web' }).map((item) => item.id)).toEqual([
    'a',
    'b',
  ]);
});

test('a watch becomes a row: its spec, its own state word, its values and schedule', () => {
  expect(watchRow(watch('w1'))).toEqual({
    id: 'watch:w1',
    kind: 'watch',
    title: 'latency',
    href: '#/watch/w1',
    project: { name: 'api', scope: 'git:api', root: '/code/api' },
    word: { label: 'watching', tone: 'muted' },
    // The last value is said only when another commit was measured after the good one.
    progress: 'main · good 512 ms · every day at 02:00',
    at: NOW - HOUR,
  });
  // Each state in its word: the two that need a look stand out, the quiet two do not.
  const tripped = watchRow(
    watch('w2', {
      state: 'tripped',
      lastCommit: 'b'.repeat(40),
      lastValue: 640,
      trippedCommit: 'b'.repeat(40),
      everyMs: 86_400_000,
      atMinute: null,
    }),
  );
  expect(tripped.word).toEqual({ label: 'got worse', tone: 'bad' });
  expect(tripped.progress).toBe('main · good 512 ms · last 640 ms · every day');
  // As people read them (0.32), and a last value never reads as a different good one.
  const close = watchRow(
    watch('w7', {
      metric: 'bench_seconds',
      goodValue: 1.1968,
      lastCommit: 'b'.repeat(40),
      lastValue: 1.1971,
    }),
  );
  expect(close.progress).toBe('main · good 1.1968 s · last 1.1971 s · every day at 02:00');
  const far = watchRow(
    watch('w8', {
      metric: 'bench_seconds',
      goodValue: 1.1968,
      lastCommit: 'b'.repeat(40),
      lastValue: 1.4436,
    }),
  );
  expect(far.progress).toBe('main · good 1.2 s · last 1.44 s · every day at 02:00');
  const failing = watchRow(watch('w3', { state: 'failing', lastError: 'The metric exited 1.' }));
  expect(failing.word).toEqual({ label: 'could not measure', tone: 'warn' });
  const paused = watchRow(watch('w4', { state: 'paused', everyMs: 21_600_000, atMinute: null }));
  expect(paused.word).toEqual({ label: 'paused', tone: 'muted' });
  expect(paused.progress).toBe('main · good 512 ms · every 6 hours');
  // Never measured: as recent as its creation. A Build reads passes and fails; no page name for
  // its project leaves the folder's name.
  const fresh = watchRow(
    watch('w5', {
      goodCommit: null,
      goodValue: null,
      lastCommit: null,
      lastValue: null,
      lastAt: null,
      everyMs: 3_600_000,
      atMinute: null,
    }),
  );
  expect(fresh).toMatchObject({
    at: NOW - 30 * HOUR,
    progress: 'main · not measured yet · every hour',
  });
  const build = watchRow(
    watch('w6', {
      kind: 'build',
      metric: null,
      goodValue: 1,
      lastCommit: 'c'.repeat(40),
      lastValue: 0,
      projectName: undefined,
      branch: 'release',
    }),
  );
  expect(build.progress).toBe('release · good passes · last fails · every day at 02:00');
  expect(build.project).toEqual({ name: 'api', scope: 'git:api', root: '/code/api' });
});

test('Watches is a kind of its own: the list with no kind has them, All runs and the run kinds do not', () => {
  const all = [
    ...rows(),
    watchRow(watch('w1')),
    watchRow(watch('w2', { state: 'tripped', lastAt: NOW - 8 * HOUR, project: 'git:web' })),
  ];
  expect(WORK_KINDS.map(([kind]) => kind)).toEqual([
    'runs',
    'optimize',
    'build',
    'explore',
    'watches',
    'sessions',
  ]);
  expect(titles(filterRows(all, {}))).toEqual([
    'landing',
    'asks',
    'latency',
    'pi:s1',
    'claude:s2',
    'speed',
    'why',
    'latency',
  ]);
  expect(filterRows(all, { kind: 'watches' }).map((row) => row.id)).toEqual([
    'watch:w1',
    'watch:w2',
  ]);
  expect(titles(filterRows(all, { kind: 'runs' }))).toEqual(['landing', 'asks', 'speed', 'why']);
  expect(titles(filterRows(all, { kind: 'optimize' }))).toEqual(['asks', 'speed']);
  expect(titles(filterRows(all, { kind: 'sessions' }))).toEqual(['pi:s1', 'claude:s2']);
  // A watch's words are not run states: the state filter leaves the watches out.
  expect(filterRows(all, { state: 'stopped' }).some((row) => row.kind === 'watch')).toBe(false);
  // A project's watches, and the agent filter, which no watch has.
  expect(filterRows(all, { kind: 'watches', project: 'git:web' }).map((row) => row.id)).toEqual([
    'watch:w2',
  ]);
  expect(filterRows(all, { kind: 'watches', agent: 'pi' })).toEqual([]);
  expect(rowInProject(watchRow(watch('w1')), { scope: 'git:api', root: '/code/api' })).toBe(true);
});

test("Team: the team's running runs, then the results shared, yours among them", () => {
  const team = teamRows(
    {
      projects: [{ id: 'p_1', name: 'retriever' }],
      live: [
        {
          uid: 'u2:t9',
          by: 'Dana',
          project: 'p_1',
          card: {
            name: 'recall',
            state: 'running',
            metric: 'recall@10',
            baseline: 0.5,
            best: 0.6,
            experiments: 7,
          },
        },
        {
          uid: 'u1:t1',
          by: 'You',
          project: 'p_1',
          card: {
            name: 'mine',
            state: 'running',
            metric: null,
            baseline: null,
            best: null,
            experiments: 0,
          },
        },
      ],
      runs: [
        {
          uid: 'u2:t3',
          by: 'Dana',
          at: NOW - HOUR,
          name: 'latency',
          state: 'done',
          metric: 'ms',
          baseline: 200,
          best: 150,
          agent: 'claude-code/opus',
        },
        // Shared while it still runs: the running card is its row.
        {
          uid: 'u2:t9',
          by: 'Dana',
          at: NOW,
          name: 'recall',
          state: 'running',
          metric: null,
          baseline: null,
          best: null,
        },
        {
          uid: 'u1:t0',
          by: 'Ada',
          team: 'p_1',
          mine: true,
          at: NOW - 2 * HOUR,
          name: 'own',
          state: 'done',
          metric: null,
          baseline: null,
          best: null,
        },
      ],
    },
    NOW,
  );
  expect(team).toEqual([
    // A teammate's run at work has no page here: its row takes a comment instead.
    {
      id: 'team:u2:t9',
      kind: 'run',
      title: 'recall',
      project: { name: 'retriever' },
      by: 'Dana',
      word: expect.objectContaining({ label: 'running' }),
      progress: '7 tries · recall@10 0.5 → 0.6 (20.0%)',
      at: NOW,
    },
    // Your own opens its page on this computer.
    {
      id: 'team:u1:t1',
      kind: 'run',
      title: 'mine',
      href: '#/research/t1',
      project: { name: 'retriever' },
      by: 'You',
      word: expect.objectContaining({ label: 'running' }),
      progress: '0 tries',
      at: NOW,
    },
    {
      id: 'team:u2:t3',
      kind: 'run',
      title: 'latency',
      href: '#/team/run/u2%3At3',
      agent: 'claude-code',
      by: 'Dana',
      word: expect.objectContaining({ label: 'done' }),
      progress: 'ms 200 → 150 (-25.0%)',
      at: NOW - HOUR,
    },
    // A result you shared, as the team sees it, with its comments.
    {
      id: 'team:u1:t0',
      kind: 'run',
      title: 'own',
      href: '#/team/run/u1%3At0',
      project: { name: 'retriever' },
      by: 'You',
      word: expect.objectContaining({ label: 'done' }),
      progress: '',
      at: NOW - 2 * HOUR,
    },
  ]);
  // The kind filter keeps them as runs; nothing of the team's is a session.
  expect(filterRows(team, { kind: 'runs' })).toHaveLength(4);
  expect(filterRows(team, { kind: 'sessions' })).toEqual([]);
  expect(teamRows({})).toEqual([]);
});

test("a start beside its best never reads the same: Work, a project's runs, Today, What was tried (0.32)", () => {
  // A teammate's run in the Work list: "1.1968 → 1.1966", not "1.2 → 1.2".
  const [row] = teamRows(
    {
      runs: [
        {
          uid: 'u2:t3',
          by: 'Dana',
          at: NOW,
          name: 'bench',
          state: 'done',
          metric: 'bench seconds',
          baseline: 1.1968,
          best: 1.1966,
          experiments: 7,
        },
      ],
    },
    NOW,
  );
  expect(row!.progress).toBe('7 tries · bench seconds 1.1968 → 1.1966 (-0.0%)');
  // A project's runs say it the same way. Far apart, each reads in 3 significant digits.
  expect(metricProgress('bench seconds', 1.1968, 1.1966)).toBe(
    'bench seconds 1.1968 → 1.1966 (-0.0%)',
  );
  expect(metricProgress('bench seconds', 1.19682, 0.291134)).toBe(
    'bench seconds 1.2 → 0.291 (-75.7%)',
  );
  expect(metricProgress('score', null, 62906.6)).toBe('score — → 62,907');
  // Today's running runs, and this computer's runs in the Work list: the best alone.
  expect(runRow(task('a', { baseline: 1.19682, best: 1.19661 })).progress).toBe(
    '4 of 10 tries · best 1.2 (-0.0%)',
  );
  expect(
    runProgress({
      kind: 'optimize',
      experiments: 2,
      maxExperiments: null,
      kept: 0,
      baseline: null,
      best: null,
    }),
  ).toBe('2 tries · best —');

  // What was tried: what an attempt expected, what it measured and what it was measured against.
  const tried = (change: Partial<TriedRow>) =>
    triedNumbers({
      metric: 'bench seconds',
      direction: 'minimize',
      expected: null,
      measured: null,
      base: null,
      gain: null,
      ...change,
    } as TriedRow);
  expect(tried({ expected: 1.1971, measured: 1.1966, gain: 0.0002, base: 1.2 })).toBe(
    'bench seconds: expected 1.1971, measured 1.1966, against 1.1968',
  );
  expect(tried({ expected: 0.291387, measured: 0.291134, gain: 0.905686 })).toBe(
    'bench seconds: expected 0.2914, measured 0.2911, against 1.2',
  );
  // With no gain, against the run's baseline.
  expect(tried({ measured: 1.1971, base: 1.1968 })).toBe(
    'bench seconds: measured 1.1971, baseline 1.1968',
  );
  expect(tried({ metric: null, base: 1.1968 })).toBe('not measured, baseline 1.2');
  // Worked out from the gain, a value is off in its last bits: it reads as the one it is.
  expect(tried({ metric: 'score', expected: 0.3, measured: 0.1, gain: 0.2 })).toBe(
    'score: expected 0.3, measured 0.1, against 0.3',
  );
});

test("a project's page says how it syncs, and links to its page on the server", () => {
  const cloud = {
    server: 'https://cloud.example/',
    name: 'Example Cloud',
    workspaces: [
      { id: 'w_me', name: 'Private', personal: true },
      { id: 'w_lab', name: 'Vision Lab', personal: false },
    ],
    cantSync: [{ id: 'path:tmp', name: 'tmp', why: 'a temporary folder' }],
  } as unknown as CloudStatus;
  expect(
    projectSync(
      { scope: 'git:a', sync: { id: 'p_1', personal: false, workspace: 'w_lab' } },
      cloud,
    ),
  ).toEqual({
    kind: 'team',
    line: 'Shared with Vision Lab',
    text: 'It is shared with Vision Lab. Teammates see its notes and shared results.',
    cloud: 'https://cloud.example/app#/p/p_1',
  });
  expect(
    projectSync({ scope: 'git:b', sync: { id: 'p_2', personal: true, workspace: 'w_me' } }, cloud),
  ).toMatchObject({
    kind: 'private',
    line: 'Private workspace',
    cloud: 'https://cloud.example/app#/p/p_2',
  });
  // It stays here: with the reason, when the server gave one. No link then.
  expect(projectSync({ scope: 'path:tmp' }, cloud)).toEqual({
    kind: 'here',
    line: 'On this computer only',
    text: 'It stays on this computer. It does not sync: a temporary folder.',
  });
  expect(projectSync({ scope: 'git:c' }, { server: null } as CloudStatus).text).toBe(
    'It stays on this computer. You are not signed in to a server.',
  );
  // Before the status has loaded, a synced project still says so, with no link yet.
  expect(
    projectSync({ scope: 'git:a', sync: { id: 'p_1', personal: false, workspace: 'w' } }, null),
  ).toMatchObject({ kind: 'team', line: 'Shared with your team' });
});
