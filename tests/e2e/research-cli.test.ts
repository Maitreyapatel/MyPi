import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from '../helpers/fake-openai.js';
import { mypi, testEnv, type Env, piDir } from '../helpers/cli.js';
import { contextDirs, ipc, mypiPaths, pickContext, type TriedFinding } from '@mypi/shared';

const SPEC = `# Goal
Lower the iteration count.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: params.json
read-only: metric.js

# Budget
experiments: 2   experiment timeout: 60s   metric timeout: 30s
`;
let dir: Awaited<ReturnType<typeof tempDir>>;
let llm: FakeOpenAI;
let env: Env;
let repo: string;
function reply(request: FakeRequest) {
  const system = messageText(request.messages[0]?.content);
  if (system.includes('automated experiment log'))
    return {
      text: JSON.stringify({
        lessons: ['Halving iterations to 500 lowered the score.'],
        next: ['Try 250.'],
      }),
    };
  if (system.includes('long-term memory')) return { text: '{"ops":[],"episode":null}' };
  const all = request.messages.map((m) => messageText(m.content)).join('\n');
  const n = Number(/Experiment (\d+) of/.exec(all)?.[1] ?? 0);
  const tools = request.messages.filter((m) => m.role === 'tool').length;
  const value = n === 1 ? 500 : 900;
  if (tools === 0)
    return {
      toolCalls: [
        {
          name: 'write',
          arguments: { path: 'params.json', content: `{"iterations": ${value}}\n` },
        },
      ],
    };
  return {
    toolCalls: [
      {
        name: 'submit_experiment',
        // The first agent says what it expects (0.27); the second calls it as before.
        arguments: {
          hypothesis: `Set iterations to ${value}`,
          summary: 'ok',
          ...(n === 1 ? { cause: 'Too many iterations', expected: 480 } : {}),
        },
      },
    ],
  };
}
beforeAll(async () => {
  dir = await tempDir('mypi-research-e2e-');
  env = testEnv(dir.path);
  await mkdir(env.HOME, { recursive: true });
  await mkdir(join(dir.path, 'run'), { recursive: true });
  repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': "console.log(JSON.stringify({ score: require('./params.json').iterations }));\n",
    'params.json': '{"iterations": 1000}\n',
    '.mypi/research/speed.md': SPEC,
  });
  llm = await fakeOpenAI(reply);
  await mypi(env, repo, 'setup');
  await configureAgent(piDir(env), llm.url);
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await llm.close();
  await dir.cleanup();
});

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
  expect(human).toMatch(/speed\s+done\s+2\/2 experiments, 1 kept · score 1000 → 500 \(-50.0%\)/);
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
