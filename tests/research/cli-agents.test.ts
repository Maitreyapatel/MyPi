import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { forgetDetected, runCliAgent } from '@mypi/harness';
import { openDb } from '@mypi/memory';
import { Board, parseSpec, runCoordinator, TaskStore } from '@mypi/research';
import { MYPI } from '../helpers/cli.js';
import {
  CLAUDE_RESEARCHER,
  CODEX_RESEARCHER,
  fakeAgents,
  type FakeScript,
} from '../helpers/fake-agents.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.23: research run by Claude Code or Codex. The agent thinks; MyPi's own tools act (through the
// relay and the bridge), and MyPi measures and keeps. The same five experiments as the Pi run in
// coordinator.test.ts end the same way: kept, discarded, rejected, timeout, crashed.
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
const submit = (hypothesis: string, summary: string, said: Record<string, unknown> = {}) => ({
  tool: 'submit_experiment',
  args: { hypothesis, summary, ...said },
});
const SCRIPT: FakeScript = {
  1: [
    { tool: 'read', args: { path: 'params.json' } },
    { tool: 'write', args: { path: 'params.json', content: '{"iterations": 500}\n' } },
    // 0.27: with what holds the metric back and the value it expects, through the bridge.
    submit('Halve the iterations', 'Set iterations to 500.', {
      cause: 'It runs twice the iterations it needs',
      expected: 480,
    }),
    // Sent after the submit: refused, so it cannot change what gets measured.
    { tool: 'write', args: { path: 'params.json', content: '{"iterations": 1}\n' } },
  ],
  2: [
    { tool: 'write', args: { path: 'params.json', content: '{"iterations": 800}\n' } },
    // A value that is not a number is refused by the bridge, and nothing is submitted yet.
    submit('Try 800', 'Worse on purpose.', { expected: 'about 800' }),
    // Without either, as an agent from before 0.27 calls it.
    submit('Try 800', 'Worse on purpose.'),
  ],
  3: [
    { tool: 'bash', args: { command: "echo '// tweak' >> metric.js" } },
    submit('Edit the metric', 'Should be rejected.'),
  ],
  4: [
    { tool: 'write', args: { path: 'params.json', content: '{"iterations": 100, "sleep": 5}\n' } },
    submit('Fewer but slow', 'Metric will time out.'),
  ],
  5: [{ text: 'I could not find anything to change.' }],
  nudge: [{ text: 'Still nothing.' }],
};
let dir: { path: string; cleanup: () => Promise<void> };
beforeEach(async () => {
  dir = await tempDir('mypi-cli-research-');
  forgetDetected();
});
afterEach(async () => {
  await dir.cleanup();
});
const calls = (log: string) =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(
          (l) =>
            JSON.parse(l) as {
              tool?: string;
              text?: string;
              isError?: boolean;
              args?: string[];
              harness?: string;
              mentions?: string;
              cwd?: string;
              thread?: Record<string, unknown>;
            },
        )
    : [];

describe.each([
  ['claude-code', { claude: { run: CLAUDE_RESEARCHER } }],
  ['codex', { codex: { run: CODEX_RESEARCHER } }],
] as const)('research with %s', (agent, programs) => {
  it('keeps improvements, reverts the rest, rejects tampering, and leaves transcripts', async () => {
    const bin = fakeAgents(dir.path, programs);
    const log = join(dir.path, 'calls.jsonl');
    const env = {
      ...process.env,
      // Only the stand-ins, node and the system: never a real Claude Code or Codex.
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      FAKE_SCRIPT: JSON.stringify(SCRIPT),
      FAKE_LOG: log,
    };
    const repo = await gitRepo(join(dir.path, 'toy'), {
      'metric.js': METRIC,
      'params.json': '{"iterations": 1000}\n',
      '.mypi/research/speed.md': SPEC,
    });
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const store = new TaskStore(db);
    const board = new Board(db);
    const spec = parseSpec(SPEC, join(repo, '.mypi/research/speed.md'));
    const task = store.create({
      id: 'task-1',
      name: 'speed',
      project: null,
      repo,
      specPath: '.mypi/research/speed.md',
      specHash: 'h',
      spec,
      kind: 'optimize',
      isolation: 'worktree',
      direction: spec.metric.direction,
    });
    const final = await runCoordinator(task.id, {
      store,
      board,
      artifacts: join(dir.path, 'research'),
      worktrees: join(dir.path, 'worktrees'),
      agentDir: join(dir.path, 'agent'),
      model: { provider: agent, model: 'default', reasoning: 'low' },
      agent: (o) => runCliAgent(agent, o, { launcher: [MYPI], env }),
      protect: [],
      tickMs: 50,
      summarize: async () => ({ lessons: [], next: [] }),
    });
    expect(store.experiments(task.id).map((e) => e.status)).toEqual([
      'kept',
      'discarded',
      'rejected',
      'timeout',
      'crashed',
    ]);
    expect(final).toMatchObject({ state: 'done', baseline: 1000, best: 500, kept: 1 });
    // What the agent said when it submitted, beside what MyPi measured and decided (0.27).
    const [kept, worse, rejected] = store.experiments(task.id);
    expect(kept).toMatchObject({
      metric: 500,
      cause: 'It runs twice the iterations it needs',
      expected: 480,
      decision: { step: 'keep', gain: 500, bar: 0, delta: -500, runs: 1 },
    });
    expect(worse).toMatchObject({
      hypothesis: 'Try 800',
      metric: 800,
      cause: null,
      expected: null,
      decision: { step: 'discard', gain: -300, bar: 0, delta: 300, runs: 1, baseRuns: 1 },
    });
    expect(rejected).toMatchObject({ cause: null, expected: null, decision: null });
    expect(git(repo, 'show', `${final.branch}:params.json`)).toContain('500');
    expect(git(repo, 'show', `${final.branch}:metric.js`)).toBe(METRIC.trim());
    expect(final.tokensIn).toBeGreaterThan(0);
    // The write after the submit was refused.
    const tools = calls(log).filter((c) => c.tool);
    expect(tools.filter((c) => c.tool === 'submit_experiment').map((c) => c.isError)).toEqual([
      false,
      true,
      false,
      false,
      false,
    ]);
    expect(tools.find((c) => c.tool === 'submit_experiment' && c.isError)!.text).toMatch(
      /^Invalid arguments for submit_experiment: .* at \/expected\.$/,
    );
    expect(tools.find((c) => c.tool === 'write' && c.text?.includes('submitted'))).toMatchObject({
      isError: true,
      text: 'This work was submitted. Stop now.',
    });
    // Each run of the agent: MyPi's own, in a scratch folder, never the person's checkout.
    const starts = calls(log).filter((c) => c.args);
    expect(starts.length).toBeGreaterThanOrEqual(5);
    for (const s of starts) {
      expect(s.harness).toBe('1');
      expect(s.cwd).not.toContain(repo);
      // No `@/path` in a prompt brings a file along (0.35), and Codex lists no skills.
      if (agent === 'claude-code') expect(s.mentions).toBe('1');
      else expect(s.args).toContain('skills.include_instructions=false');
    }
    if (agent === 'claude-code')
      expect(starts[0]!.args).toEqual(
        expect.arrayContaining(['--tools', '', '--no-session-persistence']),
      );
    else {
      expect(starts[0]!.args).toEqual(
        expect.arrayContaining(['--disable', 'shell_tool', '--disable', 'apps']),
      );
      expect(calls(log).find((c) => c.thread)!.thread).toMatchObject({
        ephemeral: true,
        sandbox: 'read-only',
        approvalPolicy: 'never',
      });
    }
    // Every agent left a transcript the run page can show.
    const agents = board.agents(task.id);
    expect(agents).toHaveLength(5);
    const first = board.agent(agents[0]!.id)?.sessionPath;
    expect(first && readFileSync(first, 'utf8')).toContain('submit_experiment');
    db.close();
  }, 180_000);
});
