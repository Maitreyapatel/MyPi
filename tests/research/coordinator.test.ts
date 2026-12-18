import { expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import { Board, parseSpec, runCoordinator, TaskStore } from '@mypi/research';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeRequest,
  type Reply,
} from '../helpers/fake-openai.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const METRIC = `const p = require('./params.json');
if (p.sleep) { const end = Date.now() + p.sleep * 1000; while (Date.now() < end); }
console.log(JSON.stringify({ score: p.iterations }));
`;
const SPEC = `# Goal
Lower the iteration count without breaking anything.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: params.json, src/**
read-only: metric.js

# Budget
experiments: 5   experiment timeout: 60s   metric timeout: 2s   plateau: 10
`;
/** Script per experiment: list of replies by step (tool results seen since the experiment prompt). */
const SCRIPT: Record<number, Reply[]> = {
  1: [
    {
      toolCalls: [
        { name: 'write', arguments: { path: 'params.json', content: '{"iterations": 500}\n' } },
      ],
    },
    {
      toolCalls: [
        {
          name: 'submit_experiment',
          // 0.27: what holds the metric back, and the value the agent expects (both optional).
          arguments: {
            hypothesis: 'Halve the iterations',
            cause: 'It runs twice the iterations it needs',
            expected: 480,
            summary: 'Set iterations to 500.',
          },
        },
      ],
    },
  ],
  2: [
    {
      toolCalls: [
        { name: 'write', arguments: { path: 'params.json', content: '{"iterations": 800}\n' } },
      ],
    },
    {
      toolCalls: [
        {
          name: 'submit_experiment',
          arguments: { hypothesis: 'Try 800', summary: 'Worse on purpose.' },
        },
      ],
    },
  ],
  3: [
    { toolCalls: [{ name: 'bash', arguments: { command: "echo '// tweak' >> metric.js" } }] },
    {
      toolCalls: [
        {
          name: 'submit_experiment',
          arguments: { hypothesis: 'Edit the metric', expected: 1, summary: 'Should be rejected.' },
        },
      ],
    },
  ],
  4: [
    {
      toolCalls: [
        {
          name: 'write',
          arguments: { path: 'params.json', content: '{"iterations": 100, "sleep": 5}\n' },
        },
      ],
    },
    {
      toolCalls: [
        {
          name: 'submit_experiment',
          arguments: { hypothesis: 'Fewer but slow', summary: 'Metric will time out.' },
        },
      ],
    },
  ],
  5: [{ text: 'I could not find anything to change.' }, { text: 'Still nothing.' }],
};
function reply(request: FakeRequest): Reply {
  const messages = request.messages;
  let start = -1;
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const match = /Experiment (\d+) of/.exec(messageText(messages[i]!.content));
    if (messages[i]!.role === 'user' && match) {
      start = i;
      n = Number(match[1]);
      break;
    }
  }
  const step = messages
    .slice(start + 1)
    .filter((m) => m.role === 'tool' || m.role === 'user').length;
  const script = SCRIPT[n] ?? [{ text: 'done' }];
  return script[Math.min(step, script.length - 1)]!;
}

test('one agent: keeps improvements, reverts the rest, rejects tampering, and reports', async () => {
  const dir = await tempDir('mypi-loop-');
  const llm = await fakeOpenAI((request) => reply(request));
  try {
    const repo = await gitRepo(join(dir.path, 'toy'), {
      'metric.js': METRIC,
      'params.json': '{"iterations": 1000}\n',
      '.mypi/research/speed.md': SPEC,
    });
    const agentDir = join(dir.path, 'agent');
    await configureAgent(agentDir, llm.url);
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const store = new TaskStore(db);
    const board = new Board(db);
    const spec = parseSpec(SPEC, join(repo, '.mypi/research/speed.md'));
    const task = store.create({
      id: 'task-1',
      name: 'speed',
      project: 'p-toy',
      repo,
      specPath: '.mypi/research/speed.md',
      specHash: 'h',
      spec,
      kind: 'optimize',
      isolation: 'worktree',
      direction: spec.metric.direction,
    });
    const saved: string[] = [];
    const marks: (boolean | undefined)[] = [];
    const final = await runCoordinator(task.id, {
      store,
      board,
      artifacts: join(dir.path, 'research'),
      worktrees: join(dir.path, 'worktrees'),
      agentDir,
      model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
      protect: [],
      tickMs: 50,
      summarize: async () => ({
        lessons: ['Fewer iterations lowers the score.'],
        next: ['Try 250.'],
      }),
      saveLessons: async (_t, lessons, measured) => {
        saved.push(...lessons);
        marks.push(measured);
      },
    });
    const experiments = store.experiments(task.id);
    expect(experiments.map((e) => e.status)).toEqual([
      'kept',
      'discarded',
      'rejected',
      'timeout',
      'crashed',
    ]);
    expect(final).toMatchObject({
      state: 'done',
      baseline: 1000,
      best: 500,
      kept: 1,
      experiments: 5,
      stopReason: 'finished 5 experiments',
    });
    expect(experiments[0]).toMatchObject({
      metric: 500,
      delta: -500,
      hypothesis: 'Halve the iterations',
      lane: 1,
    });
    expect(experiments[1]!.patchPath && existsSync(experiments[1]!.patchPath)).toBeTruthy();
    // What the agent said when it submitted, beside what MyPi measured and decided (0.27).
    expect(experiments[0]).toMatchObject({
      cause: 'It runs twice the iterations it needs',
      expected: 480,
      decision: { step: 'keep', gain: 500, bar: 0, delta: -500, runs: 1 },
    });
    // The second agent said neither, as an agent from before 0.27: measured and decided all the same.
    expect(experiments[1]).toMatchObject({
      cause: null,
      expected: null,
      decision: { step: 'discard', gain: -300, bar: 0, delta: 300, runs: 1, baseRuns: 1 },
    });
    // Rejected, timed out, never submitted: nothing was measured to the end, so no decision.
    expect(experiments[2]).toMatchObject({ cause: null, expected: 1, decision: null });
    expect(experiments.slice(3).map((e) => [e.expected, e.decision])).toEqual([
      [null, null],
      [null, null],
    ]);
    // The result lives on the branch; lane worktrees are removed when the run ends.
    expect(git(repo, 'rev-list', '--count', `${final.baseCommit}..${final.branch}`)).toBe('1');
    expect(git(repo, 'show', `${final.branch}:params.json`)).toContain('500');
    expect(git(repo, 'show', `${final.branch}:metric.js`)).toBe(METRIC.trim());
    expect(final.lanes).toEqual([]);
    const artifacts = join(dir.path, 'research', task.id);
    expect(readFileSync(join(artifacts, 'results.tsv'), 'utf8').trim().split('\n')).toHaveLength(6);
    const report = readFileSync(join(artifacts, 'report.md'), 'utf8');
    expect(report).toContain('1,000 → 500 (-50.0%)');
    // The report's text in people's words and numbers (0.32); results.tsv keeps the stored ones.
    expect(report).toContain('(1 kept, 1 worse, 3 broke)');
    expect(report).toContain('- #2 worse: Try 800 (800)');
    expect(report).toContain('| 3 | 1 | broke | — |  | Edit the metric |');
    expect(report).toMatch(/Tokens: \d{1,3}(,\d{3})+/);
    expect(report).not.toMatch(/\b(discarded|crashed|rejected)\b/);
    expect(readFileSync(join(artifacts, 'results.tsv'), 'utf8')).toMatch(
      /^2\t1\tdiscarded\t800\t/m,
    );
    expect(report).toContain('Fewer iterations lowers the score.');
    expect(readFileSync(join(artifacts, 'chart.svg'), 'utf8')).toContain('<svg');
    // Notes for recall come from what the run measured (0.30), each with its numbers, marked
    // measured: the kept change, then the dead end, against the version each was built on. The
    // model's lessons stay in the report only.
    expect(saved).toEqual([
      'Kept: It runs twice the iterations it needs: Halve the iterations — score 1000 → 500, expected 480',
      'Dead end: Try 800 — measured 800 against 500',
    ]);
    expect(marks).toEqual([true]);
    const events = board.since(0, 1000).map((e) => e.type);
    expect(events).toContain('research.kept');
    expect(events.at(-1)).toBe('research.done');
    expect(final.tokensIn).toBeGreaterThan(0);
    // Every agent left a transcript and a closed agent row.
    const agents = board.agents(task.id);
    expect(agents).toHaveLength(5);
    expect(agents.every((a) => a.ended !== null)).toBe(true);
    expect(board.agent(agents[0]!.id)?.sessionPath).toBeTruthy();
    db.close();
  } finally {
    await llm.close();
    await dir.cleanup();
  }
}, 120_000);
