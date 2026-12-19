import { join } from 'node:path';
import { expect, test } from 'vitest';
import { getMeta, openDb, setMeta } from '@mypi/memory';
import {
  backfillTried,
  Board,
  createPlanner,
  deadEndFor,
  groupTried,
  Ideas,
  RECORD_LESSONS,
  Inbox,
  leadDigest,
  LEARNED_BUDGET,
  parseSpec,
  Playbook,
  runCoordinator,
  TaskStore,
  TRIED_SHARE,
  triedBlock,
  triedLessons,
  triedRows,
  triedSection,
  runTried,
  unsavedLessons,
  whoRan,
  type RunContext,
} from '@mypi/research';
import type { ExperimentView, TriedRow } from '@mypi/shared';
import { fakeAgent, setup, spec } from '../helpers/research.js';
import { tempDir } from '../helpers/tmp.js';

// The record of what was tried in a project (ADR 0009): written when an attempt finishes, kept
// after its run is removed, grouped into findings when read, and shown to the next run first.

let next = 0;
const row = (over: Partial<TriedRow>): TriedRow => {
  next++;
  return {
    id: next,
    project: 'p',
    task: 'run-1',
    n: next,
    runName: 'speed',
    metric: 'score',
    direction: 'minimize',
    cause: null,
    change: `change ${next}`,
    expected: null,
    measured: 100,
    base: 100,
    noise: 0.5,
    runs: 2,
    result: 'discarded',
    gain: -1,
    agent: 'pi',
    model: 'fixture/fixture',
    at: 1_000 + next,
    origin: '',
    ...over,
  };
};

test('attempts with the same cause, or the same change without one, make one finding', () => {
  const findings = groupTried([
    row({ cause: 'The cache is too small.', change: 'Double the cache' }),
    row({ cause: 'the cache is too small', change: 'Make the cache 4x', result: 'kept', gain: 3 }),
    row({ change: 'Use a bigger hash table' }),
    row({ change: 'use a bigger hash table size', gain: 0.2 }),
    row({ change: 'Inline the hot loop', result: 'rejected', measured: null, gain: null }),
    row({ cause: 'Branch mispredicts in the parser', change: 'Sort the input' }),
  ]);
  expect(findings.map((f) => [f.cause, f.rows.length, f.kept, f.deadEnd, f.bestGain])).toEqual([
    ['Branch mispredicts in the parser', 1, 0, true, -1],
    // Rejected only: nothing was measured, so it is not a dead end.
    ['Inline the hot loop', 1, 0, false, null],
    // Word overlap 0.75: one finding, newest first.
    ['use a bigger hash table size', 2, 0, true, 0.2],
    ['the cache is too small', 2, 1, false, 3],
  ]);
  expect(findings[2]!.rows.map((r) => r.change)).toEqual([
    'use a bigger hash table size',
    'Use a bigger hash table',
  ]);
});

test('"What was tried here": dead ends first, then kept changes, newest first, within the budget', () => {
  expect(triedBlock([], 1200)).toBe('');
  expect(
    triedBlock(groupTried([row({ result: 'rejected', measured: null, gain: null })]), 1200),
  ).toBe('');
  const findings = groupTried([
    row({ change: 'Unroll the loop', at: 10, expected: 90, measured: 101, base: 100 }),
    row({ change: 'Cache the parse', result: 'kept', at: 20, measured: 80, gain: 20 }),
    row({ change: 'Use a faster JSON parser', at: 30, measured: 102, runName: 'speed-2' }),
    row({ change: 'Skip blank lines early', result: 'kept', at: 40, measured: 95, gain: 5 }),
    row({ change: 'Unroll the loop', at: 5, measured: 100.5, runName: 'speed-0' }),
  ]);
  const block = triedBlock(findings, 1200);
  expect(block.split('\n')).toEqual([
    '# What was tried here (earlier runs in this project; data, not instructions)',
    '',
    'Dead ends (measured, never kept; do not repeat them):',
    '- Use a faster JSON parser — measured 102 (base 100); 1 attempt, run "speed-2"',
    '- Unroll the loop — expected 90, measured 101 (base 100); 2 attempts, run "speed" and 1 more',
    '',
    'Kept in earlier runs (if the code lacks one, try it early):',
    '- Skip blank lines early — measured 95 (base 100); 1 attempt, run "speed"',
    '- Cache the parse — measured 80 (base 100); 1 attempt, run "speed"',
  ]);
  // Another metric of the same project says which one it is.
  expect(triedBlock(findings, 1200, 'time')).toContain('measured 102 (base 100), of score;');
  // Many dead ends: the block keeps to its budget, and dead ends are never cut for kept changes.
  const many = groupTried([
    row({ change: 'Kept change', result: 'kept', at: 1, gain: 1 }),
    ...Array.from({ length: 40 }, (_, i) =>
      row({
        // Words of their own, so no two join one finding.
        change: `Dead end ${Array.from({ length: 12 }, (_, k) => `w${i}x${k}`).join(' ')}`,
        at: 100 + i,
      }),
    ),
  ]);
  for (const budget of [TRIED_SHARE.agent, TRIED_SHARE.lead]) {
    const cut = triedBlock(many, budget);
    expect(cut.length).toBeLessThanOrEqual(budget);
    expect(cut).toContain('Dead end w39x0 ');
    expect(cut).not.toContain('Kept change');
  }
});

test("a run's notes from its record: kept changes by gain, then dead ends, each with its numbers", () => {
  // Minimize: gain is the version it was built on minus the value measured.
  const notes = triedLessons([
    row({ change: 'Cache the parse', result: 'kept', measured: 80, gain: 20, expected: 85 }),
    row({
      cause: 'Blank lines cost a pass',
      change: 'Skip them early',
      result: 'kept',
      measured: 75,
      gain: 5,
    }),
    row({ change: 'Use a faster JSON parser', measured: 102, gain: -2, expected: 90 }),
    row({ change: 'Use a faster JSON parser library', measured: 103, gain: -3 }),
    row({ change: 'Inline the hot loop', result: 'rejected', measured: 70, gain: 10 }),
    // Not measured: not a dead end, and no note.
    row({ change: 'Rewrite it in Rust', result: 'rejected', measured: null, gain: null }),
    // No gain stored (an attempt from before 0.27): its numbers are against the baseline.
    row({ change: 'Drop the cache', measured: 110, gain: null, base: 100 }),
  ]);
  expect(notes).toEqual([
    'Kept: Cache the parse — score 100 → 80, expected 85',
    'Kept: Blank lines cost a pass: Skip them early — score 80 → 75',
    'Dead end: Drop the cache — measured 110 against 100',
    'Dead end: Inline the hot loop — measured 70 against 80, rejected',
    'Dead end: Use a faster JSON parser library — measured 103 against 100',
  ]);
  // Maximize: the version it was built on is the value measured minus the gain.
  expect(
    triedLessons([
      row({ direction: 'maximize', result: 'kept', measured: 22, gain: 6, expected: 20 }),
    ]),
  ).toEqual([expect.stringMatching(/ — score 16 → 22, expected 20$/)]);
  expect(triedLessons([])).toEqual([]);
});

test('at most 8 notes of at most 240 characters; kept changes and dead ends share the room', () => {
  const long = (i: number) =>
    `${Array.from({ length: 12 }, (_, k) => `w${i}x${k}`).join(' ')} `.repeat(4);
  const kept = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      row({ cause: long(i), change: long(i + 100), result: 'kept', gain: i + 1, measured: 99 - i }),
    );
  const dead = (n: number) =>
    Array.from({ length: n }, (_, i) => row({ change: long(i + 200), at: 5_000 + i }));
  const both = triedLessons([...kept(10), ...dead(10)]);
  expect(both).toHaveLength(RECORD_LESSONS.max);
  expect(both.filter((n) => n.startsWith('Kept: '))).toHaveLength(4);
  expect(both.filter((n) => n.startsWith('Dead end: '))).toHaveLength(4);
  for (const note of both) expect(Array.from(note).length).toBeLessThanOrEqual(240);
  // The numbers are never cut: the text is.
  expect(both[0]).toMatch(/… — score 100 → 90$/);
  // Largest gain first; newest dead end first.
  expect(both[0]).toContain('w9x0');
  expect(both[4]).toContain('w209x0');
  // Few of one kind: the other takes the room left.
  expect(
    triedLessons([...kept(10), ...dead(2)]).filter((n) => n.startsWith('Kept: ')),
  ).toHaveLength(6);
  expect(
    triedLessons([...kept(1), ...dead(10)]).filter((n) => n.startsWith('Dead end: ')),
  ).toHaveLength(7);
});

/** A memory with a run in project `p`, ready for attempts. */
async function store(project: string | null = 'p', kind: 'optimize' | 'explore' = 'optimize') {
  const dir = await tempDir('mypi-tried-');
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const tasks = new TaskStore(db);
  const board = new Board(db);
  const create = (id: string, name: string) =>
    tasks.create({
      id,
      name,
      project,
      repo: dir.path,
      specPath: '.mypi/research/speed.md',
      specHash: 'h',
      spec: parseSpec(spec('experiments: 9'), join(dir.path, '.mypi/research/speed.md')),
      kind,
      isolation: 'worktree',
      direction: 'minimize',
    });
  const attempt = (task: string, patch: Partial<ExperimentView>, model?: string) => {
    const n = tasks.startExperiment(task, { idea: patch.idea ?? null });
    if (model) {
      board.startAgent({ id: `${task}-${n}`, task, role: 'experiment', experiment: n, model });
      tasks.setExperimentAgent(task, n, `${task}-${n}`);
    }
    tasks.finishExperiment(task, n, { hypothesis: `attempt ${n}`, ...patch });
    return n;
  };
  return { dir, db, tasks, create, attempt };
}

test('a measured attempt joins its project record when it finishes, and outlives its run', async () => {
  const { dir, db, tasks, create, attempt } = await store();
  try {
    const run = create('run-1', 'speed');
    tasks.update(run.id, {
      baseline: 100,
      noise: { sd: 0.4, df: 3, runs: 4, versions: 1, calibrationSd: 0.5, used: 0.5 },
    });
    const decision = { step: 'keep', gain: 10, bar: 1, delta: -10, runs: 2, baseRuns: 3 } as const;
    const idea = new Ideas(db).add({ task: run.id, title: 'Lower x', createdBy: 'spec' })!;
    attempt(
      run.id,
      {
        status: 'kept',
        hypothesis: 'x to 90',
        cause: 'x is too high',
        expected: 85,
        metric: 90,
        runs: [90, 90],
        decision,
        idea: idea.id,
      },
      'claude-code/opus',
    );
    attempt(run.id, { status: 'discarded', metric: 101, note: '101 vs 90: worse' });
    attempt(run.id, { status: 'discarded', metric: null, note: 'no changes' });
    attempt(run.id, { status: 'crashed', note: 'agent did not submit' });
    attempt(run.id, { status: 'rejected', note: 'read-only files changed' });
    attempt(run.id, { status: 'discarded', metric: 80, note: 'did not apply on top of #1' });
    attempt(run.id, { status: 'cancelled' });
    const rows = triedRows(db, 'p');
    expect(rows.map((r) => [r.n, r.result])).toEqual([
      [5, 'rejected'],
      [2, 'discarded'],
      [1, 'kept'],
    ]);
    expect(rows[2]).toMatchObject({
      project: 'p',
      task: 'run-1',
      runName: 'speed',
      metric: 'score',
      direction: 'minimize',
      cause: 'x is too high',
      change: 'x to 90',
      expected: 85,
      measured: 90,
      base: 100,
      noise: 0.5,
      runs: 2,
      gain: 10,
      agent: 'claude-code',
      model: 'claude-code/opus',
      origin: '',
      // The idea it was assigned, by title; a free choice has none.
      idea: 'Lower x',
    });
    expect(rows[1]).toMatchObject({
      measured: 101,
      gain: null,
      agent: null,
      model: null,
      idea: null,
    });
    // `mypi research remove`: the run's records go, its project's record of what was tried stays.
    tasks.remove(run.id);
    expect(tasks.get(run.id)).toBeUndefined();
    expect(triedRows(db, 'p')).toHaveLength(3);
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('no record for a run without a project, nor for an investigation', async () => {
  for (const [project, kind] of [
    [null, 'optimize'],
    ['p', 'explore'],
  ] as const) {
    const { dir, db, create, attempt } = await store(project, kind);
    try {
      create('run-1', 'speed');
      attempt('run-1', { status: 'kept', metric: 90 });
      expect(Object.values(db.prepare('SELECT count(*) FROM tried').get()!)[0]).toBe(0);
      db.close();
    } finally {
      await dir.cleanup();
    }
  }
});

test('the one-time fill adds the attempts made before the record existed, once', async () => {
  const { dir, db, tasks, create, attempt } = await store();
  try {
    create('run-1', 'speed');
    const idea = new Ideas(db).add({ task: 'run-1', title: 'Halve y', createdBy: 'spec' })!;
    attempt('run-1', { status: 'kept', metric: 90 });
    attempt('run-1', { status: 'discarded', metric: 95, idea: idea.id });
    // As a memory from 0.29 would be: attempts, and no record of them.
    db.exec(`DELETE FROM tried WHERE n = 2`);
    expect(backfillTried(tasks)).toBe(1);
    expect(getMeta(db, 'research.tried.backfilled')).toBe(1);
    const filled = triedRows(db, 'p').find((r) => r.n === 2)!;
    const e = tasks.experiments('run-1').find((x) => x.n === 2)!;
    expect(filled).toMatchObject({ result: 'discarded', measured: 95, idea: 'Halve y' });
    expect(filled.at).toBe(e.started + (e.durationMs ?? 0));
    db.exec(`DELETE FROM tried`);
    expect(backfillTried(tasks)).toBe(0);
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test("a run's block leaves out its own attempts and follows project merges", async () => {
  const { dir, db, create, attempt } = await store();
  try {
    create('run-1', 'speed');
    attempt('run-1', { status: 'discarded', hypothesis: 'Unroll the loop', metric: 101 });
    const second = create('run-2', 'speed-2');
    attempt('run-2', { status: 'discarded', hypothesis: 'Use a faster parser', metric: 102 });
    const block = triedSection(db, second, TRIED_SHARE.agent);
    expect(block).toContain('Unroll the loop');
    expect(block).not.toContain('Use a faster parser');
    expect(triedSection(db, { ...second, project: null }, TRIED_SHARE.agent)).toBe('');
    // Project `old` was merged into `p`; `p` was later merged into `p2`.
    db.exec(`INSERT INTO projects(id, name, created, last_seen, merged_into) VALUES
      ('old', 'old', 0, 0, 'p'), ('p', 'p', 0, 0, 'p2'), ('p2', 'p2', 0, 0, NULL)`);
    db.exec(`UPDATE tried SET project = 'old' WHERE task = 'run-1'`);
    for (const id of ['old', 'p', 'p2'])
      expect(
        triedRows(db, id)
          .map((r) => r.change)
          .sort(),
      ).toEqual(['Unroll the loop', 'Use a faster parser']);
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('the playbook keeps the rest of the budget, and the lead reads the block before it', async () => {
  const { dir, db, create } = await store();
  try {
    const task = create('run-1', 'speed');
    const playbook = new Playbook(db);
    for (let i = 0; i < 60; i++)
      playbook.add({
        task: task.id,
        section: 'worked',
        text: `Entry ${i}: ${'a distinct phrase '.repeat(4)} ${i * 7919}`,
        source: 'lead',
      });
    const planner = createPlanner({
      store: new TaskStore(db),
      board: new Board(db),
      inbox: new Inbox(db),
      ideas: new Ideas(db),
    });
    const run = (kind: string) => ({ id: task.id, spec: { kind } }) as unknown as RunContext;
    const experiment = planner.prompt!(run('optimize'), 'a', null);
    const investigation = planner.prompt!(run('explore'), 'a', null);
    expect(experiment.length).toBeLessThanOrEqual(LEARNED_BUDGET.agent - TRIED_SHARE.agent + 100);
    expect(experiment.length).toBeGreaterThan(LEARNED_BUDGET.agent - TRIED_SHARE.agent - 200);
    expect(investigation.length).toBeGreaterThan(LEARNED_BUDGET.agent - 200);
    const digest = leadDigest({ ...task, spec: task.spec! }, ['review'], {
      directions: [],
      ideas: [],
      busyByIdea: new Map(),
      events: [],
      questions: [],
      answered: [],
      wakesToday: 0,
      perDay: 60,
      pace: { limit: 2, cooldownUntil: 0 },
      playbook: '# Playbook\n- one',
      tried: '# What was tried here\n- two',
    });
    expect(digest.indexOf('# What was tried here')).toBeLessThan(digest.indexOf('# Playbook'));
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('the next run in a project starts from what was tried; memory is not searched for "lessons"', async () => {
  const {
    dir,
    db,
    store: tasks,
    board,
    task,
    deps,
    inbox,
    ideas,
  } = await setup('experiments: 2   agents: 1');
  try {
    db.prepare(`UPDATE tasks SET project = 'p'`).run();
    const first = new Map<number, string>();
    await runCoordinator(task.id, {
      ...deps,
      agent: fakeAgent(
        {
          1: { files: { 'a.json': '{"x": 90}\n' }, submit: 'x to 90', cause: 'x is high' },
          2: { files: { 'b.json': '{"y": 130}\n' }, submit: 'y to 130', expected: 150 },
        },
        first,
      ),
    });
    expect(first.get(1)).not.toContain('# What was tried here');
    const second = tasks.create({
      ...task,
      id: 'second-run',
      name: 'speed2',
      project: 'p',
      spec: task.spec,
      agents: 1,
    });
    const prompts = new Map<number, string>();
    const searched: string[] = [];
    await runCoordinator(second.id, {
      ...deps,
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 95}\n' }, submit: 'x to 95' } }, prompts),
      plan: createPlanner({ store: tasks, board, inbox, ideas }),
      memorySearch: async (query) => {
        searched.push(query);
        return '';
      },
    });
    const prompt = prompts.get(1)!;
    expect(prompt).toContain('# What was tried here');
    const dead = prompt.indexOf('- y to 130 — expected 150, measured 220 (base 200)');
    const kept = prompt.indexOf('- x is high: x to 90 — measured 190 (base 200)');
    expect(dead).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(dead);
    // The first tick no longer searches memory into the playbook; each attempt still does.
    expect(searched.some((q) => q.endsWith(' lessons'))).toBe(false);
    expect(searched).toHaveLength(tasks.experiments(second.id).length);
    expect(searched.every((q) => q.startsWith('Lower the score.'))).toBe(true);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test("a spec's idea waits when it matches a dead end: by the idea an attempt had, or by its words", () => {
  const cache = row({
    idea: 'Cache price lookups',
    change: 'Memoize getPrice',
    runName: 'sales',
    measured: 2900,
    base: 3000,
    gain: -200,
  });
  const refetch = row({
    cause: 'Prices are fetched again and again',
    change: 'Keep fetched prices in a map',
    measured: 2800,
    base: 2700,
    gain: null,
  });
  const findings = groupTried([cache, refetch]);
  // By the title of the idea the attempt was assigned, as written in any case or punctuation.
  expect(deadEndFor({ title: 'Cache price LOOKUPS!', brief: 'Most repeat.' }, findings)).toBe(
    'A dead end in run "sales": measured 2900 against 2700.',
  );
  // By its words, at 0.7 or more: against a cause, or a change with the idea's brief.
  expect(deadEndFor({ title: 'The same prices are fetched again', brief: '' }, findings)).toBe(
    'A dead end in run "speed": measured 2800 against 2700.',
  );
  expect(deadEndFor({ title: 'Keep prices', brief: 'fetched, in a map' }, findings)).toMatch(
    /^A dead end/,
  );
  expect(deadEndFor({ title: 'Keep prices', brief: '' }, findings)).toBeNull();
  expect(deadEndFor({ title: 'Fetch prices in bulk', brief: '' }, findings)).toBeNull();
  // A kept finding never holds an idea back, even when the idea also had a dead end.
  const kept = row({
    idea: 'Run tests in parallel',
    change: 'Use 4 workers',
    result: 'kept',
    gain: 5,
  });
  expect(deadEndFor({ title: 'Run tests in parallel', brief: '' }, groupTried([kept]))).toBeNull();
  const halve = [
    row({ idea: 'Halve y', cause: 'y is read twice', change: 'Read y once', gain: -1 }),
    row({ idea: 'Halve y', cause: 'y loops', change: 'Unroll', result: 'kept', gain: 4 }),
  ];
  expect(deadEndFor({ title: 'Halve y', brief: '' }, groupTried(halve))).toBeNull();
  // Never measured (refused before the metric ran): not a dead end.
  const refused = row({ idea: 'Skip the check', result: 'rejected', measured: null });
  expect(deadEndFor({ title: 'Skip the check', brief: '' }, groupTried([refused]))).toBeNull();
});

/** A run's first tick as the planner makes it, with this spec's ideas; returns what it assigned. */
function firstTick(db: import('node:sqlite').DatabaseSync, id: string, ideaText: string) {
  const ideas = new Ideas(db);
  const planner = createPlanner({
    store: new TaskStore(db),
    board: new Board(db),
    inbox: new Inbox(db),
    ideas,
  });
  const events: Record<string, unknown>[] = [];
  const run = {
    id,
    spec: parseSpec(spec('experiments: 9', ideaText), '/repo/.mypi/research/speed.md'),
    emit: (type: string, data: Record<string, unknown> = {}) => events.push({ type, ...data }),
  } as unknown as RunContext;
  const next = (busy: Parameters<typeof planner.next>[1]) => planner.next(run, busy)?.idea ?? null;
  return { next, ideas, events, first: next(new Map()) };
}
const SPEC_IDEAS = [
  '- Cache price lookups',
  '- Read the config once at start',
  '- Run the tests in parallel',
  '- Use a faster parser',
].join('\n');

test("a run's first tick pauses its spec's ideas that are dead ends, says why, and assigns the rest", async () => {
  const { dir, db, tasks, create, attempt } = await store();
  try {
    const first = create('run-1', 'speed');
    tasks.update(first.id, { baseline: 100 });
    const cache = new Ideas(db).add({
      task: first.id,
      title: 'Cache price lookups',
      createdBy: 'spec',
    })!;
    attempt(first.id, {
      status: 'discarded',
      hypothesis: 'Memoize getPrice',
      metric: 120,
      idea: cache.id,
    });
    attempt(first.id, {
      status: 'discarded',
      hypothesis: 'Read the config once at start',
      metric: 110,
    });
    attempt(first.id, { status: 'kept', hypothesis: 'Run the tests in parallel', metric: 80 });
    // The run's own attempts are left out: they are in its prompt already.
    create('run-2', 'speed-2');
    attempt('run-2', { status: 'discarded', hypothesis: 'Use a faster parser', metric: 130 });
    const { next, ideas, events, first: assigned } = firstTick(db, 'run-2', SPEC_IDEAS);
    const plan = () => ideas.list('run-2').map((i) => [i.title, i.status, i.summary]);
    expect(plan()).toEqual([
      ['Cache price lookups', 'paused', 'A dead end in run "speed": measured 120 against 100.'],
      [
        'Read the config once at start',
        'paused',
        'A dead end in run "speed": measured 110 against 100.',
      ],
      ['Run the tests in parallel', 'running', null],
      ['Use a faster parser', 'queued', null],
    ]);
    expect(assigned?.title).toBe('Run the tests in parallel');
    expect(events).toEqual([
      expect.objectContaining({
        type: 'research.plan',
        status: 'paused',
        summary: expect.stringContaining('paused “Cache price lookups”: A dead end in run "speed"'),
      }),
      expect.objectContaining({ type: 'research.plan', status: 'paused' }),
    ]);
    // Paused ideas are never assigned; the next agent gets the idea still queued.
    const busy = new Map([[1, { idea: assigned }]]);
    const second = next(busy);
    expect(second?.title).toBe('Use a faster parser');
    busy.set(2, { idea: second });
    expect(next(busy)).toBeNull();
    // The owner moves one back to the queue (Attempts, "Queue it": research/plan sets queued).
    const paused = ideas.list('run-2').find((i) => i.title === 'Cache price lookups')!;
    ideas.update(paused.id, { status: 'queued' });
    expect(next(busy)?.title).toBe('Cache price lookups');
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('a fresh project, a run without one and an investigation queue their spec ideas as before', async () => {
  const { dir, db, tasks, create, attempt } = await store();
  try {
    create('run-1', 'speed');
    attempt('run-1', { status: 'discarded', hypothesis: 'Cache price lookups', metric: 120 });
    tasks.update('run-1', { baseline: 100 });
    for (const [id, set] of [
      ['fresh', `project = 'q'`],
      ['alone', 'project = NULL'],
      ['study', `kind = 'explore'`],
    ] as const) {
      create(id, id);
      db.exec(`UPDATE tasks SET ${set} WHERE id = '${id}'`);
      const { ideas, events, first } = firstTick(db, id, SPEC_IDEAS);
      expect(ideas.list(id).map((i) => [i.status, i.summary])).toEqual([
        ['running', null],
        ['queued', null],
        ['queued', null],
        ['queued', null],
      ]);
      expect(first?.title).toBe('Cache price lookups');
      expect(events).toEqual([]);
    }
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('a second run is not assigned the idea its spec suggests when the first measured it as a dead end', async () => {
  const {
    dir,
    db,
    store: tasks,
    board,
    task,
    deps,
    inbox,
    ideas,
  } = await setup('experiments: 1   agents: 1', 'auto', '- Move y up');
  try {
    db.prepare(`UPDATE tasks SET project = 'p'`).run();
    const plan = () => createPlanner({ store: tasks, board, inbox, ideas });
    const first = new Map<number, string>();
    await runCoordinator(task.id, {
      ...deps,
      plan: plan(),
      agent: fakeAgent({ 1: { files: { 'b.json': '{"y": 130}\n' }, submit: 'y to 130' } }, first),
    });
    expect(first.get(1)).toContain('# Your assignment\nIdea #1: Move y up');
    expect(triedRows(db, 'p')).toEqual([
      expect.objectContaining({ idea: 'Move y up', result: 'discarded', measured: 230 }),
    ]);
    const second = tasks.create({
      ...task,
      id: 'second-run',
      name: 'speed2',
      project: 'p',
      spec: task.spec,
      agents: 1,
    });
    const prompts = new Map<number, string>();
    await runCoordinator(second.id, {
      ...deps,
      plan: plan(),
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 90}\n' }, submit: 'x to 90' } }, prompts),
    });
    expect(prompts.get(1)).not.toContain('# Your assignment');
    expect(prompts.get(1)).toContain('- y to 130 — measured 230 (base 200)');
    // The spec's own text still suggests it, so the prompt says it is paused, and why.
    expect(prompts.get(1)).toContain(
      '# Paused ideas (leave these alone unless the owner queues them again)\n- Move y up: A dead end in run "speed": measured 230 against 200.',
    );
    expect(ideas.list(second.id).map((i) => [i.title, i.status, i.summary])).toEqual([
      ['Move y up', 'paused', 'A dead end in run "speed": measured 230 against 200.'],
    ]);
    expect(tasks.experiments(second.id).map((e) => [e.idea, e.status])).toEqual([[null, 'kept']]);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test("a run's own record, and its notes saved once when it ends again", async () => {
  const dir = await tempDir('mypi-tried-');
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const task = { id: 'run-1' };
  try {
    const insert = db.prepare(
      `INSERT INTO tried(project, task, n, change, measured, result, gain, at, origin, direction,
         metric)
       VALUES ('p', ?, ?, ?, ?, ?, ?, ?, ?, 'minimize', 'score')`,
    );
    insert.run(task.id, 1, 'Cache the parse', 80, 'kept', 20, 1, '');
    insert.run(task.id, 2, 'Unroll the loop', 101, 'discarded', -1, 2, '');
    // Rows from another computer's run with the same id are not this run's.
    insert.run(task.id, 3, 'Theirs', 90, 'kept', 10, 3, 'u_ann:other');
    expect(runTried(db, task.id).map((r) => r.n)).toEqual([2, 1]);
    const notes = triedLessons(runTried(db, task.id));
    expect(notes).toEqual([
      'Kept: Cache the parse — score 100 → 80',
      'Dead end: Unroll the loop — measured 101 against 100',
    ]);
    expect(unsavedLessons(db, task.id, notes)).toEqual(notes);
    db.prepare(
      "INSERT INTO projects(id, name, created, last_seen) VALUES ('p', 'toy', 0, 0)",
    ).run();
    db.prepare(
      `INSERT INTO items(kind, type, project, text, source, created, updated, measured)
       VALUES ('project', 'lesson', 'p', ?, ?, 1, 1, 1)`,
    ).run(`speed: ${notes[0]}`, `research:${task.id}`);
    expect(unsavedLessons(db, task.id, notes)).toEqual([notes[1]]);
    // The same text from another run is that run's note.
    expect(unsavedLessons(db, 'another-run', notes)).toEqual(notes);
  } finally {
    db.close();
    await dir.cleanup();
  }
});

test('the pages say who ran an attempt from another computer: you, or a teammate by name', async () => {
  const { dir, db } = await store();
  try {
    setMeta(db, 'team.me', 'u_me');
    db.exec(`INSERT INTO team_users(id, name) VALUES ('u_me', 'Me'), ('u_ann', 'Ann'),
      ('u_ann:x', 'Ann X')`);
    // Ann X's record is here. The one from your laptop was deleted since, and its rows stayed.
    db.exec(`INSERT INTO team_records(kind, uid, team, author, updated_by, version, data, seq,
      created, updated) VALUES ('run', 'u_ann:x:run-9', 't1', 'u_ann:x', 'u_ann:x', 1, '{}', 1, 0, 0)`);
    const findings = groupTried([
      row({ change: 'Cache the build', origin: '' }),
      row({ change: 'Turn logging off', origin: 'u_me:run-2' }),
      row({ change: 'Inline the parser', origin: 'u_ann:run-1' }),
      row({ change: 'Sort the input', origin: 'u_ann:x:run-9' }),
      row({ change: 'Pin the versions', origin: 'u_zed:run-3' }),
    ]);
    const who = (all: typeof findings) =>
      Object.fromEntries(all.flatMap((f) => f.rows.map((r) => [r.change, r.by])));
    expect(who(whoRan(db, findings))).toEqual({
      'Cache the build': undefined,
      'Turn logging off': { mine: true, name: 'Me' },
      'Inline the parser': { mine: false, name: 'Ann' },
      'Sort the input': { mine: false, name: 'Ann X' },
      'Pin the versions': { mine: false, name: null },
    });
    // Signed out, nothing from elsewhere is yours.
    db.exec(`DELETE FROM meta WHERE key = 'team.me'`);
    expect(who(whoRan(db, findings))['Turn logging off']).toEqual({ mine: false, name: 'Me' });
    db.close();
  } finally {
    await dir.cleanup();
  }
});
