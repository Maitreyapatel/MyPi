import { expect, test } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRepo } from '../helpers/tmp.js';
import { execFile } from 'node:child_process';
import { MYPI, mypi, testEnv } from '../helpers/cli.js';
import {
  contextDirs,
  ipc,
  mypiPaths,
  pickContext,
  type ExperimentView,
  type TriedFinding,
} from '@mypi/shared';
import { dir, env, repo } from '../helpers/research-cli.js';

test('mypi research run: background worker finishes, reports, and saves what it measured to memory', async () => {
  const started = await mypi(env, repo, 'research', 'run', 'speed', '--worktree-only');
  expect(started).toContain('Started "speed"');
  type Detail = {
    task: {
      state: string;
      best: number;
      baseline: number;
      kept: number;
      reportPath: string | null;
      error: string | null;
    };
    experiments: {
      status: string;
      metric: number;
      cause?: string | null;
      expected?: number | null;
      decision?: { step: string; gain: number; bar: number | null } | null;
    }[];
  };
  let detail: Detail | undefined;
  for (let i = 0; i < 120; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    detail = JSON.parse(await mypi(env, repo, 'research', 'status', 'speed', '--json')) as Detail;
    if (['done', 'failed', 'stopped'].includes(detail.task.state)) break;
  }
  expect(detail?.task.error ?? null).toBeNull();
  expect(detail?.task).toMatchObject({ state: 'done', baseline: 1000, best: 500, kept: 1 });
  expect(detail?.experiments.map((e) => e.status)).toEqual(['kept', 'discarded']);
  // `--json` carries what the agent said before the measurement, and the decision after it.
  expect(detail?.experiments[0]).toMatchObject({
    metric: 500,
    cause: 'Too many iterations',
    expected: 480,
    decision: { step: 'keep', gain: 500, bar: 0 },
  });
  expect(detail?.experiments[1]).toMatchObject({
    metric: 900,
    cause: null,
    expected: null,
    decision: { step: 'discard', gain: -400, bar: 0 },
  });
  expect(detail?.task.reportPath && existsSync(detail.task.reportPath)).toBeTruthy();
  const human = await mypi(env, repo, 'research', 'status');
  // Numbers for people (0.32): "1,000". The notes agents recall below keep "1000".
  expect(human).toMatch(
    /speed\s+done\s+2 of 2 attempts done, 1 kept · score 1,000 → 500 \(-50.0%\)/,
  );
  // For people, the attempts read in the shared words: the second raised a score that should
  // fall, so it is "worse". `--json` above keeps the stored `discarded`.
  const rows = await mypi(env, repo, 'research', 'status', 'speed');
  expect(rows).toMatch(/#1\s+a1 kept\s+500 \(-500\)\s+Set iterations to 500/);
  expect(rows).toMatch(/#2\s+a1 worse\s+900 \(\+400\)\s+Set iterations to 900/);
  expect(rows).not.toContain('discarded');
  // Notes for recall are built from what the run measured (0.30), each with its numbers, and
  // marked measured. The model's lesson stays in the report.
  const notes = (
    JSON.parse(await mypi(env, repo, 'memory', 'list', '--json')) as {
      text: string;
      type: string;
      source: string;
      measured?: boolean;
    }[]
  ).filter((n) => n.source.startsWith('research:'));
  expect(notes.map((n) => [n.text, n.type, n.measured]).sort()).toEqual([
    ['speed: Dead end: Set iterations to 900 — measured 900 against 500', 'lesson', true],
    [
      'speed: Kept: Too many iterations: Set iterations to 500 — score 1000 → 500, expected 480',
      'lesson',
      true,
    ],
  ]);
  const lessons = await mypi(env, repo, 'recall', 'iterations score');
  expect(lessons).toContain('Kept: Too many iterations: Set iterations to 500');
  expect(lessons).not.toContain('Halving iterations to 500 lowered the score.');
  expect(readFileSync(detail!.task.reportPath!, 'utf8')).toContain(
    'Halving iterations to 500 lowered the score.',
  );
}, 120_000);

test('research CLI: --host checks the machine, answers take #N, run switches keep the name', async () => {
  const { parseFlags } = await import('../../apps/mypi/src/output.js');
  const { RESEARCH_SWITCHES } = await import('../../apps/mypi/src/commands/research.js');
  const flags = parseFlags(['--lead', 'loader', '--no-lead', '--agents', '3'], RESEARCH_SWITCHES);
  expect(flags.positionals).toEqual(['loader']);
  expect(flags.values.get('agents')).toBe('3');
  await expect(mypi(env, repo, 'research', 'run', 'speed', '--host', 'gpu9')).rejects.toThrow(
    'No machine "gpu9"',
  );
  await expect(mypi(env, repo, 'research', 'answer', '#999', 'yes')).rejects.toThrow(
    'No question #999',
  );
  await expect(mypi(env, repo, 'research', 'answer', 'x', 'yes')).rejects.toThrow(
    'question number',
  );
});

test('0.30: research/tried gives the project its findings, and they outlive research remove', async () => {
  const paths = mypiPaths(env);
  const socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
  const tried = (body: Record<string, unknown>) =>
    ipc<{ project: string | null; findings: TriedFinding[] }>(socket, '/research/tried', body, {
      timeout: 5000,
    });
  const before = await tried({ task: 'speed' });
  expect(before.project).toBeTruthy();
  // Newest first: the second attempt measured no gain (a dead end); the first was kept.
  expect(before.findings.map((f) => [f.cause, f.kept, f.deadEnd, f.rows.length])).toEqual([
    ['Set iterations to 900', 0, true, 1],
    ['Too many iterations', 1, false, 1],
  ]);
  expect(before.findings[1]!.rows[0]).toMatchObject({
    change: 'Set iterations to 500',
    expected: 480,
    measured: 500,
    base: 1000,
    result: 'kept',
    gain: 500,
    agent: 'pi',
    runName: 'speed',
    origin: '',
  });
  await expect(tried({})).rejects.toThrow('Name a project or a run.');
  const removed = await mypi(env, repo, 'research', 'remove', 'speed', '--yes');
  expect(removed).toContain('The record of what was tried stays with the project.');
  expect(await tried({ project: before.project })).toEqual(before);
});

test('0.32: mypi try --model names the model, and so the agent; its ending says why', async () => {
  const { endLines, pickAgent } = await import('../../apps/mypi/src/commands/try.js');
  const agents = [
    {
      agent: 'pi',
      label: 'Pi',
      ready: true,
      default: 'fixture/fixture',
      models: [{ id: 'other/one' }, { id: 'fixture/fixture' }],
    },
    {
      agent: 'claude-code',
      label: 'Claude Code',
      ready: true,
      models: [{ id: 'claude-code/default' }, { id: 'claude-code/sonnet' }],
    },
    {
      agent: 'codex',
      label: 'Codex',
      ready: true,
      models: [{ id: 'codex/default' }, { id: 'codex/gpt-6-luna' }],
    },
  ];
  // The model names its agent, and the launch gets the model.
  expect(pickAgent(agents, null, undefined, 'codex/gpt-6-luna')).toEqual({
    ok: true,
    agent: 'codex',
    label: 'Codex',
    send: 'codex/gpt-6-luna',
  });
  expect(pickAgent(agents, 'openai/gpt-6', undefined, 'claude-code/sonnet')).toMatchObject({
    agent: 'claude-code',
    send: 'claude-code/sonnet',
  });
  expect(pickAgent(agents, null, undefined, 'other/one')).toMatchObject({
    agent: 'pi',
    send: 'other/one',
  });
  expect(pickAgent(agents, null, undefined, 'codex')).toMatchObject({ send: 'codex/default' });
  // --agent must agree with it.
  expect(pickAgent(agents, null, 'codex', 'codex/gpt-6-luna')).toMatchObject({ ok: true });
  expect(() => pickAgent(agents, null, 'pi', 'codex/gpt-6-luna')).toThrow(
    'codex/gpt-6-luna is a model for Codex, not Pi.',
  );
  // Only a model its agent lists here, and only an agent that is ready.
  expect(() => pickAgent(agents, null, undefined, 'codex/gpt-9')).toThrow(
    'Codex has no model codex/gpt-9 here.',
  );
  expect(() => pickAgent(agents, null, undefined, 'gone/model')).toThrow(
    'Pi has no model gone/model here.',
  );
  const notReady = agents.map((a) =>
    a.agent === 'codex' ? { ...a, ready: false, why: 'Install Codex.' } : a,
  );
  expect(pickAgent(notReady, null, undefined, 'codex/gpt-6-luna')).toEqual({
    ok: false,
    lines: ['Codex is not ready: Install Codex.'],
  });

  // How it ends: the headline and the report; a failed run's error and fix, alone.
  const task = {
    name: 'bench-time',
    state: 'done',
    error: null,
    stopReason: 'no improvement in 6 experiments',
    focus: { headline: 'No attempt got as far as a measurement: agent ran out of time.' },
  } as unknown as Parameters<typeof endLines>[0];
  expect(endLines(task)).toEqual([
    'No attempt got as far as a measurement: agent ran out of time.',
    'What was tried: `mypi research report bench-time`.',
  ]);
  const error = 'Codex could not run: The model is gone. Run `codex login`, then run it again.';
  expect(endLines({ ...task, state: 'failed', error })).toEqual([error]);
  // Nothing kept, and the agents withdrew (0.32): what they said, under the headline.
  const attempts = [
    { n: 1, status: 'discarded', note: null },
    { n: 2, status: 'withdrawn', note: 'withdrawn: The metric cannot respond to faster code.' },
  ] as unknown as ExperimentView[];
  const done = {
    ...task,
    kept: 0,
    focus: { headline: 'Done: bench seconds 32.55 → 32.55 (0.0%)' },
  } as unknown as Parameters<typeof endLines>[0];
  expect(endLines(done, attempts)).toEqual([
    'Done: bench seconds 32.55 → 32.55 (0.0%)',
    'Agents said: The metric cannot respond to faster code.',
    'What was tried: `mypi research report bench-time`.',
  ]);
  // Not when it kept a change, nor when nothing was withdrawn.
  expect(endLines({ ...done, kept: 1 }, attempts)).toHaveLength(2);
  expect(endLines(done, attempts.slice(0, 1))).toHaveLength(2);
});

// 0.32: drafting a spec runs on Pi; without a model it failed with "No API key found for openai".
test('0.32: research setup without a Pi model says so first, and how to write the spec instead', async () => {
  const own = join(dir.path, 'no-model');
  const bare = testEnv(own);
  await mkdir(bare.HOME, { recursive: true });
  const toy = await gitRepo(join(own, 'toy'), { 'README.md': 'A toy.\n' });
  const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>((resolve) =>
    execFile(
      MYPI,
      ['research', 'setup', 'make the parser faster'],
      { env: bare, cwd: toy, timeout: 60_000 },
      (error, out) => resolve({ code: error ? ((error.code as number) ?? null) : 0, stdout: out }),
    ),
  );
  expect(code).toBe(1);
  expect(stdout.trim().split('\n')).toEqual([
    'Drafting a spec runs on Pi, which has no model here: run `mypi` and type /login.',
    'Or write the spec yourself: `mypi research init NAME` writes a template to .mypi/research/NAME.md.',
  ]);
  await mypi(bare, toy, 'daemon', 'stop').catch(() => {});
}, 90_000);

// 0.32: the newcomer waited 4.5 minutes with nothing shown, then again for the same commit.
test('0.32: mypi try shows each goal as it is measured, and reuses the report for this commit', async () => {
  const toy = await gitRepo(join(dir.path, 'try-again'), {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/one.js': 'export const one = 1;\n',
    'test/one.test.js': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { one } from '../src/one.js';",
      "test('one', async () => {",
      '  await new Promise((done) => setTimeout(done, 1200));',
      '  assert.equal(one, 1);',
      '});',
      '',
    ].join('\n'),
  });
  const first = await mypi(env, toy, 'try', '--agent', 'pi');
  expect(first).toContain(`Measuring goals in ${toy} … (this takes a few minutes)`);
  expect(first).toContain('\n  Measuring "Make the tests pass" (1 of 2)…\n');
  expect(first).toContain('\n  Measuring "Make the tests faster" (2 of 2)…\n');
  const found = /Found 1 goal in \d+ s\./.exec(first)![0];
  expect(first).toContain('Start one with `mypi try --pick N`.');
  // The same commit, no change but MyPi's own files: the report at once.
  await mkdir(join(toy, '.mypi'), { recursive: true });
  await writeFile(join(toy, '.mypi', 'note.txt'), 'x\n');
  const again = await mypi(env, toy, 'try', '--agent', 'pi');
  expect(again).toContain('Measured under a minute ago; `--fresh` measures again.\n');
  expect(again).not.toContain('Measuring');
  expect(again).toContain(found);
  // --fresh measures again.
  const fresh = await mypi(env, toy, 'try', '--agent', 'pi', '--fresh');
  expect(fresh).toContain('Measuring goals in');
  expect(fresh).toContain('(2 of 2)…');
  expect(fresh).not.toContain('Measured under');
}, 120_000);
