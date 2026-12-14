import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  Board,
  createPlanner,
  Ideas,
  Inbox,
  parseSpec,
  TaskStore,
  type AgentHandle,
  type AgentOptions,
  type AgentResult,
} from '@mypi/research';
import type { Autonomy } from '@mypi/shared';
import { gitRepo, tempDir } from './tmp.js';

export const METRIC = `const a = require('./a.json'); const b = require('./b.json');
let score = a.x + b.y;
if (a.turbo) score -= 30;
if (b.turbo) score -= 30;
if (a.turbo && b.turbo) score += 1000;
console.log(JSON.stringify({ score }));
`;
export const spec = (budget: string, ideas = '') => `# Goal
Lower the score.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: a.json, b.json
read-only: metric.js

# Budget
${budget}
${ideas ? `\n# Ideas\n${ideas}\n` : ''}`;
export interface Step {
  /** Wait for this before acting (polled). */
  until?: () => boolean;
  files?: Record<string, string>;
  submit?: string;
  /** What the agent says holds the metric back, and the metric value it expects (both optional). */
  cause?: string;
  expected?: number;
  /** Tools to call (e.g. ask_owner) before editing; their text results go to `seen`. */
  calls?: { tool: string; args: Record<string, unknown> }[];
  nextIdeas?: string[];
  /** Runs right after `calls` (e.g. the owner answering). */
  afterCalls?: () => void;
  /** Wait (polled) after the calls, e.g. for an answer to arrive as a steer. */
  then?: (steered: string[]) => boolean;
  onStart?: (handle: AgentHandle, steered: string[]) => Promise<void> | void;
}
export const empty = (): AgentResult => ({
  usage: { input: 10, output: 5, cost: 0 },
  log: [],
  error: null,
  timedOut: false,
  rateLimited: false,
  limit: null,
  softLimits: 0,
  stuck: false,
  toolCalls: 0,
  sessionFile: null,
});
export const waitFor = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting in fake agent');
    await new Promise((r) => setTimeout(r, 20));
  }
};
/** Tool results each experiment's fake agent saw. */
export const seen = new Map<number, string[]>();
/** A scripted stand-in for the Pi agent: edits files directly and calls submit_experiment. */
export function fakeAgent(steps: Record<number, Step>, prompts: Map<number, string>) {
  seen.clear();
  return async (o: AgentOptions): Promise<AgentResult> => {
    const n = Number(/Experiment (\d+) of/.exec(o.prompt)![1]);
    prompts.set(n, o.prompt);
    const step = steps[n] ?? {};
    const steered: string[] = [];
    let aborted = false;
    o.onStart?.({ steer: (t) => steered.push(t), abort: () => (aborted = true) });
    await step.onStart?.({ steer: (t) => steered.push(t), abort: () => (aborted = true) }, steered);
    if (step.until) await waitFor(() => step.until!() || aborted);
    if (aborted) return empty();
    for (const call of step.calls ?? []) {
      const tool = o.tools.find((t) => t.name === call.tool)!;
      const result = await tool.execute(
        'call',
        call.args,
        undefined,
        undefined,
        undefined as never,
      );
      seen.set(n, [
        ...(seen.get(n) ?? []),
        ...result.content.map((c) => ('text' in c ? c.text : '')),
      ]);
    }
    step.afterCalls?.();
    if (step.then) await waitFor(() => step.then!(steered) || aborted);
    for (const [path, content] of Object.entries(step.files ?? {}))
      writeFileSync(join(o.cwd, path), content);
    if (step.submit) {
      const submit = o.tools.find((t) => t.name === 'submit_experiment')!;
      await submit.execute(
        'call',
        {
          hypothesis: step.submit,
          summary: steered.join(' | '),
          next_ideas: step.nextIdeas ?? [],
          ...(step.cause === undefined ? {} : { cause: step.cause }),
          ...(step.expected === undefined ? {} : { expected: step.expected }),
        },
        undefined,
        undefined,
        undefined as never,
      );
    }
    return empty();
  };
}
export async function setup(
  budget: string,
  autonomy: Autonomy = 'auto',
  ideaText = '',
  metric = METRIC,
) {
  const dir = await tempDir('mypi-lanes-');
  const repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': metric,
    'a.json': '{"x": 100}\n',
    'b.json': '{"y": 100}\n',
  });
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const store = new TaskStore(db);
  const board = new Board(db);
  const parsed = parseSpec(spec(budget, ideaText), join(repo, '.mypi/research/speed.md'));
  const task = store.create({
    id: 'lanes-1',
    name: 'speed',
    project: null,
    repo,
    specPath: '.mypi/research/speed.md',
    specHash: 'h',
    spec: parsed,
    kind: 'optimize',
    isolation: 'worktree',
    direction: 'minimize',
    agents: parsed.budget.agents,
    autonomy,
  });
  const deps = {
    store,
    board,
    artifacts: join(dir.path, 'research'),
    worktrees: join(dir.path, 'worktrees'),
    agentDir: join(dir.path, 'agent'),
    model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
    protect: [],
    tickMs: 30,
    retry: { retryMs: 5, waits: [5, 5] },
  };
  const inbox = new Inbox(db);
  const ideas = new Ideas(db);
  const planner = (questionMinutes = 30) =>
    createPlanner({ store, board, inbox, ideas, questionMinutes, askWaitMs: 3000 });
  return { dir, repo, db, store, board, task, deps, inbox, ideas, planner };
}
