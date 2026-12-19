// A run's second opinion (0.31) at the edges: the checker-model setting, a run's `checker` as the
// routes take it and store it, who the worker's critic asks, and the new-run form's one line.
// Stand-ins answer for every model and agent; nothing calls a real one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Memory } from '@mypi/memory';
import { TaskStore, type CriticInput, type TaskRecord } from '@mypi/research';
import { validatePatch, type TaskView } from '@mypi/shared';
import type { DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { researchPlugin } from '../../apps/mypi/src/daemon/research.js';
import { parseOpinion, reviewers } from '../../apps/mypi/src/research-worker.js';
import {
  checkerChoice,
  checkerHint,
  checkerLabel,
  checkerOptions,
  checkerSetting,
  SAME_AGENT,
  SUGGEST,
} from '../../apps/web/src/research/checker.js';
import { fakeAgents } from '../helpers/fake-agents.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

describe('the checker-model setting', () => {
  it('takes an agent by name, Pi, or a model; off and default turn it off', () => {
    expect(validatePatch({ 'checker-model': 'claude-code' })).toEqual({
      researchCheckerModel: 'claude-code/default',
    });
    expect(validatePatch({ 'checker-model': 'codex' })).toEqual({
      researchCheckerModel: 'codex/default',
    });
    expect(validatePatch({ 'checker-model': 'pi' })).toEqual({ researchCheckerModel: 'pi' });
    expect(validatePatch({ researchCheckerModel: 'openai/gpt-6.1-sol' })).toEqual({
      researchCheckerModel: 'openai/gpt-6.1-sol',
    });
    expect(validatePatch({ 'checker-model': 'off' })).toEqual({ researchCheckerModel: null });
    expect(validatePatch({ 'checker-model': null })).toEqual({ researchCheckerModel: null });
    expect(() => validatePatch({ 'checker-model': 'gpt' })).toThrow(
      'checker-model is claude-code, codex, pi or provider/model, or off.',
    );
    // The other model settings take what they took before.
    expect(() => validatePatch({ 'research-model': 'claude-code' })).toThrow('provider/model');
  });
});

describe("a run's checker, as the routes take it", () => {
  const SPEC = `# Goal
All tests pass.

# Acceptance
command: node test.js

# Scope
editable: lib.js
`;
  type Handler = (body: Record<string, unknown>) => unknown;
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let memory: Memory;
  let repo: string;
  let routes: Map<string, Handler>;
  let started: TaskRecord[];
  const call = async (route: string, body: Record<string, unknown>) =>
    (await routes.get(route)!(body)) as { task: TaskView; resumed?: boolean };
  beforeEach(async () => {
    dir = await tempDir('mypi-checker-');
    await mkdir(join(dir.path, 'vault'), { recursive: true });
    memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
    repo = await gitRepo(join(dir.path, 'toy'), {
      'test.js': 'process.exit(0);\n',
      'lib.js': '\n',
      '.mypi/research/tests.md': SPEC,
    });
    // A stand-in Claude Code that can run, and no Codex: only these, git and the system.
    const bin = fakeAgents(dir.path, { claude: {} });
    vi.stubEnv('PATH', `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`);
    started = [];
    routes = new Map();
    const d = {
      memory,
      routes,
      events: { emit: () => {}, on: () => () => {} },
      context: {
        id: 'test',
        vault: join(dir.path, 'vault'),
        paths: { config: join(dir.path, 'config'), data: join(dir.path, 'data') },
        dirs: {
          research: join(dir.path, 'research'),
          worktrees: join(dir.path, 'worktrees'),
          state: join(dir.path, 'state'),
          socket: join(dir.path, 'mypi.sock'),
          agent: join(dir.path, 'pi'),
        },
      },
      log: () => {},
      addAlive: () => {},
      // Not leading: no watchdog, no timers.
      lead: () => {},
    } as unknown as DaemonContext;
    researchPlugin(d, { spawnWatch: () => null, spawnRun: (task) => void started.push(task) });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    memory.close();
    await dir.cleanup();
  });
  const stored = (id: string) => new TaskStore(memory.db).get(id)!.checker;

  it('is off unless chosen: none named and no setting stores none', async () => {
    const { task } = await call('/research/start', { cwd: repo, name: 'tests' });
    expect(task.checker).toBeNull();
    expect(stored(task.id)).toBeNull();
    expect(started).toHaveLength(1);
  });
  it('takes the setting when the run names none, and `off` when it says so', async () => {
    memory.updateSettings({ researchCheckerModel: 'pi' } as never);
    const first = await call('/research/start', { cwd: repo, name: 'tests' });
    expect(first.task.checker).toBe('pi');
    const off = await call('/research/start', {
      cwd: repo,
      name: 'tests',
      fresh: true,
      checker: 'off',
    });
    expect(off.resumed).toBe(false);
    expect(stored(off.task.id)).toBeNull();
  });
  it("resolves an agent as a run's model is, and refuses one that cannot run in the same words", async () => {
    const claude = await call('/research/start', {
      cwd: repo,
      name: 'tests',
      checker: 'claude-code',
    });
    expect(stored(claude.task.id)).toBe('claude-code/default');
    const model = await call('/research/start', {
      cwd: repo,
      name: 'tests',
      fresh: true,
      checker: 'openai/gpt-6.1-sol',
    });
    expect(stored(model.task.id)).toBe('openai/gpt-6.1-sol');
    for (const [field, value] of [
      ['checker', 'codex'],
      ['model', 'codex'],
    ] as const)
      await expect(
        call('/research/start', { cwd: repo, name: 'tests', fresh: true, [field]: value }),
      ).rejects.toThrow('Install Codex.');
    for (const field of ['checker', 'model'])
      await expect(
        call('/research/start', { cwd: repo, name: 'tests', fresh: true, [field]: 'not a model' }),
      ).rejects.toThrow('"not a model" is not a model.');
  });
  it('a resumed run keeps its checker when the setting changes; a start that names one changes it', async () => {
    const first = await call('/research/start', { cwd: repo, name: 'tests', checker: 'pi' });
    memory.updateSettings({ researchCheckerModel: 'claude-code/default' } as never);
    const again = await call('/research/start', { cwd: repo, name: 'tests' });
    expect(again).toMatchObject({ resumed: true, task: { id: first.task.id, checker: 'pi' } });
    const off = await call('/research/start', { cwd: repo, name: 'tests', checker: 'off' });
    expect(off).toMatchObject({ resumed: true, task: { id: first.task.id, checker: null } });
  });
  it('the new-run form and research ask take it too', async () => {
    await call('/research/start', { cwd: repo, name: 'tests' });
    const launched = await call('/research/launch', {
      repo,
      name: 'tests',
      fresh: true,
      checker: 'claude-code',
    });
    expect(stored(launched.task.id)).toBe('claude-code/default');
    const asked = await call('/research/ask', { cwd: repo, question: 'Why?', checker: 'pi' });
    expect(stored(asked.task.id)).toBe('pi');
  });
});

describe("who the worker's reviewers ask", () => {
  const input: CriticInput = {
    goal: 'Faster',
    metric: 'score (minimize)',
    hypothesis: 'cache it',
    before: 10,
    after: 8,
    diff: '+cache',
  };
  const opinion = { goal: 'Do it', acceptance: 'node test.js', output: '2 passed', diff: '+fix' };
  /** A stand-in for contextLlm: records the model asked for, answers with `texts` in turn. */
  function models(texts: string[]) {
    const asked: (string | null | undefined)[] = [];
    let n = 0;
    const llmFor = async (_agentDir: string, ref?: string | null) => {
      asked.push(ref);
      return {
        label: ref ?? 'pi/default',
        choice: { provider: 'stand-in', model: 'x', reasoning: 'low' },
        complete: async () => ({
          text: texts[Math.min(n++, texts.length - 1)]!,
          usage: { input: 10, output: 2, cost: 0.01 },
        }),
      };
    };
    return { asked, llmFor };
  }
  const spent = () => {
    const calls: [{ input: number; output: number; cost: number }, string | null][] = [];
    return { calls, spent: (u: (typeof calls)[0][0], m: string | null) => calls.push([u, m]) };
  };

  it("the critic asks the checker when the run has one, and the doers' model otherwise", async () => {
    const { asked, llmFor } = models(['{"suspicious": true, "reason": "It caches the inputs."}']);
    const used = spent();
    const withChecker = reviewers(
      '/pi',
      { checker: 'codex/default', model: 'claude-code/opus' },
      llmFor,
    );
    expect(await withChecker.critic(input, used.spent)).toBe('It caches the inputs.');
    const without = reviewers('/pi', { checker: null, model: 'claude-code/opus' }, llmFor);
    await without.critic(input, used.spent);
    const none = reviewers('/pi', { checker: null, model: null }, llmFor);
    await none.critic(input, used.spent);
    expect(asked).toEqual(['codex/default', 'claude-code/opus', null]);
    // Each call says what it spent, on which model.
    expect(used.calls).toEqual([
      [{ input: 10, output: 2, cost: 0.01 }, 'codex/default'],
      [{ input: 10, output: 2, cost: 0.01 }, 'claude-code/opus'],
      [{ input: 10, output: 2, cost: 0.01 }, 'pi/default'],
    ]);
  });
  it('the second opinion asks the checker; an unusable answer still counts what it spent', async () => {
    const good = models(['{"verdict": "fail", "reasons": ["div is missing."]}']);
    const used = spent();
    expect(
      await reviewers(
        '/pi',
        { checker: 'pi', model: 'claude-code/opus' },
        good.llmFor,
      ).secondOpinion(opinion, used.spent),
    ).toEqual({ verdict: 'fail', reasons: ['div is missing.'] });
    expect(good.asked).toEqual(['pi']);
    // Not JSON twice: the call fails, and both tries are counted.
    const bad = models(['no idea']);
    await expect(
      reviewers('/pi', { checker: 'codex/default', model: null }, bad.llmFor).secondOpinion(
        opinion,
        used.spent,
      ),
    ).rejects.toThrow();
    expect(used.calls.at(-1)).toEqual([{ input: 20, output: 4, cost: 0.02 }, 'codex/default']);
    // No model answers: a failed call, never agreement.
    await expect(
      reviewers('/pi', { checker: 'codex/default', model: null }, async () => null).secondOpinion(
        opinion,
        used.spent,
      ),
    ).rejects.toThrow('no model answers for codex/default here');
  });
  it('reads pass or fail and its reasons, and asks again for anything else', () => {
    expect(parseOpinion({ verdict: 'pass', reasons: [] })).toEqual({
      verdict: 'pass',
      reasons: [],
    });
    expect(parseOpinion({ verdict: 'fail' })).toEqual({
      verdict: 'fail',
      reasons: ['It gave no reason.'],
    });
    expect(() => parseOpinion({ verdict: 'maybe' })).toThrow('pass or fail');
  });
});

describe("the new-run form's second opinion", () => {
  const agents = [{ agent: 'claude-code', label: 'Claude Code' }];
  it('offers Off, Pi and each agent that can run, and keeps a choice that is none of them', () => {
    expect(checkerOptions(agents, '').map((o) => o.label)).toEqual(['Off', 'Pi', 'Claude Code']);
    expect(checkerOptions(agents, 'codex').map((o) => o.label)).toEqual([
      'Off',
      'Pi',
      'Claude Code',
      'Codex',
    ]);
    expect(checkerOptions([], 'openai/gpt-6.1-sol').at(-1)).toEqual({
      value: 'openai/gpt-6.1-sol',
      label: 'openai/gpt-6.1-sol',
    });
    expect(checkerChoice('claude-code/default')).toBe('claude-code');
    expect(checkerChoice(null)).toBe('');
    expect(checkerSetting('codex')).toBe('codex/default');
    expect(checkerSetting('')).toBeNull();
    expect(checkerLabel('claude-code/opus')).toBe('Claude Code opus');
  });
  it('says when the checker is the agent doing the work, and suggests one for an exit-code Build', () => {
    const hint = (checker: string, doer = '', model: string | null = null, exitCode = false) =>
      checkerHint({ checker, doer, model, exitCode });
    // Pi does the work unless a run or the research model says otherwise.
    expect(hint('pi')).toBe(SAME_AGENT);
    expect(hint('claude-code')).toBe('');
    expect(hint('claude-code', 'claude-code')).toBe(SAME_AGENT);
    expect(hint('claude-code', '', 'claude-code/default')).toBe(SAME_AGENT);
    expect(hint('openai/gpt-6.1-sol', 'codex')).toBe('');
    expect(hint('', '', null, true)).toBe(SUGGEST);
    expect(hint('', '', null, false)).toBe('');
    expect(hint('codex', '', null, true)).toBe('');
  });
});
