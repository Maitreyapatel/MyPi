import { expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinator, type AgentResult } from '@mypi/research';
import { attemptResult } from '@mypi/shared';
import { empty, fakeAgent, setup } from '../helpers/research.js';
import { git } from '../helpers/tmp.js';

test('parallel agents: rebase onto the newer best, drop conflicts and changes that only help alone', async () => {
  const { dir, repo, db, store, board, task, deps } = await setup(
    'experiments: 5   agents: 2   metric timeout: 30s',
  );
  const done = (n: number) =>
    store.experiments(task.id).some((e) => e.n === n && e.status !== 'running');
  const started = (n: number) => store.experiments(task.id).some((e) => e.n === n);
  const prompts = new Map<number, string>();
  const agent = fakeAgent(
    {
      1: { until: () => started(2), files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' },
      2: {
        until: () => done(1) && started(3),
        files: { 'b.json': '{"y": 50}\n' },
        submit: 'halve y',
      },
      3: {
        until: () => done(2),
        files: { 'b.json': '{"y": 60}\n' },
        submit: 'y to 60 (conflicts)',
      },
      4: {
        until: () => done(3) && started(5),
        files: { 'a.json': '{"x": 50, "turbo": true}\n' },
        submit: 'turbo a',
      },
      5: {
        until: () => done(4),
        files: { 'b.json': '{"y": 50, "turbo": true}\n' },
        submit: 'turbo b (clashes with turbo a)',
      },
    },
    prompts,
  );
  try {
    const final = await runCoordinator(task.id, { ...deps, agent });
    const experiments = store.experiments(task.id);
    expect(experiments.map((e) => [e.n, e.status])).toEqual([
      [1, 'kept'],
      [2, 'kept'],
      [3, 'discarded'],
      [4, 'kept'],
      [5, 'discarded'],
    ]);
    expect(new Set(experiments.map((e) => e.lane))).toEqual(new Set([1, 2]));
    expect(experiments[1]!.metric).toBe(100); // re-measured on top of #1
    expect(experiments[2]!.note).toContain('did not apply on top of #2');
    expect(experiments[4]!.note).toContain('helped alone');
    // The stored decision (0.27) is the one that settled each attempt. #3 never reached a second
    // measurement, so the keep on its own base stands; #5 was dropped by its measurement on top
    // of #4, and still reads "no real gain": it helped alone.
    expect(experiments[1]!.decision).toMatchObject({ step: 'keep', gain: 50, baseRuns: 1 });
    expect(experiments[2]!.decision).toMatchObject({ step: 'keep', gain: 40 });
    expect(experiments[4]!.decision).toMatchObject({ step: 'discard', gain: -970, delta: 970 });
    expect(attemptResult(experiments[4]!, 'minimize').label).toBe('no real gain');
    expect(final).toMatchObject({ state: 'done', baseline: 200, best: 70, kept: 3 });
    // The branch only ever moved forward through kept commits.
    expect(git(repo, 'rev-list', '--count', `${final.baseCommit}..${final.branch}`)).toBe('3');
    // #2 was measured on the baseline, then again on top of #1: the commit says so, not a stale number.
    expect(git(repo, 'log', '--format=%s', final.branch!)).toContain(
      'exp 2: halve y (on top of #1)',
    );
    expect(JSON.parse(git(repo, 'show', `${final.branch}:a.json`))).toEqual({ x: 50, turbo: true });
    expect(JSON.parse(git(repo, 'show', `${final.branch}:b.json`))).toEqual({ y: 50 });
    // Agents are told what the others work on.
    expect(prompts.get(2)).toContain('Other agents working right now');
    expect(board.agents(task.id).every((a) => a.ended !== null)).toBe(true);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('steering: a note reaches the running agent and every later prompt; stop is graceful', async () => {
  const { dir, db, store, board, task, deps } = await setup('experiments: 10   agents: 1');
  const prompts = new Map<number, string>();
  let lessonsSignal: AbortSignal | undefined;
  const agent = fakeAgent(
    {
      1: {
        onStart: () => {
          board.addNote({
            task: task.id,
            target: 'task',
            text: 'Only touch a.json',
            author: 'owner',
          });
        },
        until: () => board.undelivered(task.id).length === 0,
        files: { 'a.json': '{"x": 90}\n' },
        submit: 'x to 90',
      },
      2: {
        onStart: () => store.update(task.id, { stopRequested: true }),
        until: () => false, // keeps working until the stop note arrives, then aborts after grace
      },
    },
    prompts,
  );
  try {
    const final = await runCoordinator(task.id, {
      ...deps,
      agent,
      graceMs: 300,
      summarize: async (_t, _e, signal) => {
        lessonsSignal = signal;
        return { lessons: ['x matters'], next: [] };
      },
    });
    const experiments = store.experiments(task.id);
    expect(experiments[0]).toMatchObject({
      status: 'kept',
      summary: '[Owner note] Only touch a.json',
    });
    expect(prompts.get(2)).toContain('# Owner directions');
    expect(prompts.get(2)).toContain('Only touch a.json');
    expect(experiments[1]).toMatchObject({ status: 'cancelled', note: 'stopped by you' });
    expect(final).toMatchObject({ state: 'stopped', experiments: 1, stopReason: 'stopped by you' });
    expect(lessonsSignal?.aborted).toBe(false);
    expect(existsSync(join(deps.artifacts, task.id, 'report.md'))).toBe(true);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('provider limits: the attempt is cancelled (not counted) and a long wait pauses the run', async () => {
  const { dir, db, store, task, deps } = await setup('experiments: 5   agents: 1');
  const resetAt = Date.now() + 40 * 60_000;
  const agent = async (): Promise<AgentResult> => ({
    ...empty(),
    error: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~40 min.',
    rateLimited: true,
    limit: { hard: true, resetAt, message: 'usage limit' },
  });
  try {
    const final = await runCoordinator(task.id, { ...deps, agent });
    expect(store.experiments(task.id).map((e) => e.status)).toEqual(['cancelled']);
    expect(final).toMatchObject({ state: 'paused', experiments: 0 });
    expect(final.resumeAt).toBe(resetAt + 60_000);
    expect(final.focus?.headline).toContain('Paused until');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 30_000);

test('a run with a target finishes once it is reached, and still runs the end-of-run check', async () => {
  const { dir, store, task, deps } = await setup(
    'experiments: 6   agents: 1   metric timeout: 30s',
  );
  store.update(task.id, { spec: { ...task.spec!, metric: { ...task.spec!.metric, target: 150 } } });
  const agent = fakeAgent(
    {
      1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' },
      2: { files: { 'b.json': '{"y": 90}\n' }, submit: 'never needed' },
    },
    new Map(),
  );
  try {
    const final = await runCoordinator(task.id, { ...deps, agent });
    expect(store.experiments(task.id).map((e) => [e.n, e.status])).toEqual([[1, 'kept']]);
    expect(final).toMatchObject({ state: 'done', best: 150 });
    expect(final.confirmation).toBeTruthy();
  } finally {
    await dir.cleanup();
  }
});

test('a lead that finishes ends the run like a spent budget, not like a stop', async () => {
  const { dir, store, task, deps } = await setup('experiments: 6   agents: 1');
  store.update(task.id, { stopReason: 'the lead finished: the goal is met' });
  try {
    const final = await runCoordinator(task.id, { ...deps, agent: fakeAgent({}, new Map()) });
    expect(final).toMatchObject({
      state: 'done',
      stopReason: 'the lead finished: the goal is met',
    });
    const report = readFileSync(join(deps.artifacts, task.id, 'report.md'), 'utf8');
    expect(report).toContain('Ended because: the lead finished: the goal is met. Branch');
  } finally {
    await dir.cleanup();
  }
});
