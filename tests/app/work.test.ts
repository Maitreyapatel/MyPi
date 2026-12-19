// The Work list (apps/web/src/work/list.ts): runs and sessions as rows of one list, its filters,
// and what a project's page says about how it syncs (apps/web/src/sync.ts).
import { expect, test } from 'vitest';
import type { SessionView, TaskView } from '@mypi/shared';
import { projectSync, type CloudStatus } from '../../apps/web/src/sync.js';
import { inProject } from '../../apps/web/src/today/feed.js';
import {
  agentsIn,
  filterRows,
  nameProjects,
  projectsIn,
  rowInProject,
  runRow,
  sessionRow,
  teamRows,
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
