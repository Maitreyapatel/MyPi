import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { openDb } from '@mypi/memory';
import { runEvidence, TaskStore } from '@mypi/research';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { CLAUDE_RESEARCHER, fakeAgents, type FakeScript } from '../helpers/fake-agents.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.23: `mypi research start --with claude-code`, end to end: the background worker runs Claude
// Code (a stand-in here) through MyPi's relay and tools, measures and keeps, and records who did it.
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
const write = (n: number) => ({
  tool: 'write',
  args: { path: 'params.json', content: `{"iterations": ${n}}\n` },
});
const submit = (n: number) => ({
  tool: 'submit_experiment',
  args: { hypothesis: `Set iterations to ${n}`, summary: 'ok' },
});
/** A note saved before the run (0.33): the first note of a new memory, so `[m:1]`. */
const NOTE = 'A lower iteration count lowers the score; 500 was enough last time.';
const SCRIPT: FakeScript = {
  // It searches memory itself, and names the note it found in its summary; `[m:7]` is no note.
  1: [
    { tool: 'memory_search', args: { query: 'which iteration count was enough' } },
    write(500),
    {
      tool: 'submit_experiment',
      args: { hypothesis: 'Set iterations to 500', summary: 'ok, as [m:1] says; not [m:7]' },
    },
  ],
  2: [write(900), submit(900)],
};
let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
beforeAll(async () => {
  dir = await tempDir('mypi-research-agent-');
  const bin = fakeAgents(dir.path, { claude: { run: CLAUDE_RESEARCHER } });
  // Only the stand-ins, node and the system: never a real Claude Code or Codex.
  env = testEnv(dir.path, {
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    FAKE_SCRIPT: JSON.stringify(SCRIPT),
  });
  await mkdir(env.HOME, { recursive: true });
  repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': "console.log(JSON.stringify({ score: require('./params.json').iterations }));\n",
    'params.json': '{"iterations": 1000}\n',
    '.mypi/research/speed.md': SPEC,
  });
  await mypi(env, repo, 'setup');
  expect(await mypi(env, repo, 'remember', NOTE, '--project', '--type', 'lesson')).toContain(
    'Saved #1 (lesson, about toy)',
  );
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

test('a run started with Claude Code: its experiments, MyPi measuring and keeping', async () => {
  const started = await mypi(
    env,
    repo,
    'research',
    'start',
    'speed',
    '--with',
    'claude-code',
    '--worktree-only',
  );
  expect(started).toContain('Started "speed" with 1 agent (Claude Code)');
  type Detail = {
    task: { state: string; best: number; kept: number; error: string | null; model: string | null };
    experiments: { status: string }[];
  };
  let detail: Detail | undefined;
  for (let i = 0; i < 120; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    detail = JSON.parse(await mypi(env, repo, 'research', 'status', 'speed', '--json')) as Detail;
    if (['done', 'failed', 'stopped'].includes(detail.task.state)) break;
  }
  expect(detail?.task.error ?? null).toBeNull();
  expect(detail?.task).toMatchObject({
    state: 'done',
    best: 500,
    kept: 1,
    model: 'claude-code/default',
  });
  expect(detail?.experiments.map((e) => e.status)).toEqual(['kept', 'discarded']);
  // Who did each experiment is recorded.
  const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
  try {
    const models = db.prepare(`SELECT DISTINCT model FROM agents WHERE role = 'experiment'`).all();
    expect(models).toEqual([{ model: 'claude-code/default' }]);

    // 0.33: the run knows which notes it relied on. Its searches went from the worker to the
    // service under the run's own session id: one before each attempt, and the agent's own.
    const run = db.prepare(`SELECT id FROM tasks WHERE name = 'speed'`).get() as { id: string };
    const recalls = () =>
      (
        db
          .prepare('SELECT refs, cited, why FROM recalls WHERE session = ? ORDER BY id')
          .all(`research:${run.id}`) as { refs: string; cited: string; why: string }[]
      ).map((r) => ({
        refs: JSON.parse(r.refs) as string[],
        cited: JSON.parse(r.cited) as string[],
        via: (JSON.parse(r.why) as { via: string }[])[0]?.via,
      }));
    // The credit travels beside the run: give it a moment after the run is done.
    for (let i = 0; i < 40 && !recalls().some((r) => r.cited.length); i++)
      await new Promise((resolve) => setTimeout(resolve, 250));
    expect(recalls()).toHaveLength(3);
    expect(recalls().every((r) => r.via === 'search' && r.refs.includes('m:1'))).toBe(true);
    // The summary named the note: credited to the run once, on the row that showed it last.
    expect(recalls().flatMap((r) => r.cited)).toEqual(['m:1']);
    expect(
      db.prepare('SELECT text, cited, use_count, injected FROM items WHERE id = 1').get(),
    ).toEqual({ text: NOTE, cited: 1, use_count: 1, injected: 0 });
    // No other session has a recall: the run's searches are nobody else's.
    expect(db.prepare('SELECT DISTINCT session FROM recalls').all()).toEqual([
      { session: `research:${run.id}` },
    ]);
    // Its evidence counts the note. It is private (no team here), so nothing of it is quoted.
    const evidence = await runEvidence(
      { db, store: new TaskStore(db), client: '0.33.0', detect: async () => null },
      run.id,
    );
    expect(evidence.relied).toEqual({ shared: [], private: 1, shown: 1 });
    expect(JSON.stringify(evidence)).not.toContain('500 was enough');
  } finally {
    db.close();
  }
}, 120_000);

test('an agent that cannot run here says the one thing to do', async () => {
  await expect(
    mypi(env, repo, 'research', 'start', 'speed', '--with', 'codex', '--fresh'),
  ).rejects.toThrow('Install Codex.');
  await expect(
    mypi(env, repo, 'research', 'start', 'speed', '--model', 'not a model'),
  ).rejects.toThrow('is not a model');
  // A second opinion (0.31) is refused in the same words, and must be named.
  await expect(
    mypi(env, repo, 'research', 'start', 'speed', '--checker', 'codex', '--fresh'),
  ).rejects.toThrow('Install Codex.');
  await expect(
    mypi(env, repo, 'research', 'start', 'speed', '--checker', 'not a model', '--fresh'),
  ).rejects.toThrow('is not a model');
  await expect(
    mypi(env, repo, 'research', 'start', 'speed', '--fresh', '--checker'),
  ).rejects.toThrow('Name the second opinion');
  await expect(mypi(env, repo, 'settings', 'checker-model', 'gpt')).rejects.toThrow(
    'checker-model is claude-code, codex, pi or provider/model, or off.',
  );
});

test('a run with a second opinion says which, and --checker off leaves the setting out', async () => {
  expect(await mypi(env, repo, 'settings', 'checker-model', 'claude-code')).toContain('Saved.');
  try {
    const db = () => openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
    const checker = () => {
      const memory = db();
      try {
        return (
          memory.prepare(`SELECT checker FROM tasks ORDER BY created DESC LIMIT 1`).get() as {
            checker: string | null;
          }
        ).checker;
      } finally {
        memory.close();
      }
    };
    const started = await mypi(
      env,
      repo,
      'research',
      'start',
      'speed',
      '--fresh',
      '--worktree-only',
    );
    expect(started).toContain('Second opinion: Claude Code.');
    expect(checker()).toBe('claude-code/default');
    await mypi(env, repo, 'research', 'stop', 'speed');
    const off = await mypi(
      env,
      repo,
      'research',
      'start',
      'speed',
      '--fresh',
      '--worktree-only',
      '--checker',
      'off',
    );
    expect(off).not.toContain('Second opinion');
    expect(checker()).toBeNull();
    await mypi(env, repo, 'research', 'stop', 'speed');
  } finally {
    await mypi(env, repo, 'settings', 'checker-model', 'default');
  }
}, 120_000);
