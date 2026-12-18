import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  experimentPrompt,
  ideasFromSpec,
  leadTools,
  parseSpec,
  runCoordinator,
  type TaskRecord,
} from '@mypi/research';
import type { ExperimentView } from '@mypi/shared';
import { fakeAgent, setup } from '../helpers/research.js';

test('spec ideas: nested bullets and indented lines join their parent idea', () => {
  const ideas = ideasFromSpec(
    [
      'Some general guidance first.',
      '- Verify before finishing',
      '  - re-read the task',
      '  - list each requirement',
      '- Completion checklist',
      'More prose ends the idea.',
      '  this line belongs to nothing',
      '1. Numbered idea',
      '   with a continuation line',
    ].join('\n'),
  );
  expect(ideas.map((i) => i.title)).toEqual([
    'Verify before finishing',
    'Completion checklist',
    'Numbered idea',
  ]);
  expect(ideas[0]!.brief).toBe('- re-read the task\n- list each requirement');
  expect(ideas[1]!.brief).toBe('');
  expect(ideas[2]!.brief).toBe('with a continuation line');
  expect(ideasFromSpec('just prose')).toEqual([]);
});

test('ideas settle: a measured no-gain closes it, a late result never reopens it', async () => {
  const { dir, db, ideas, task } = await setup('experiments: 3   agents: 1');
  try {
    const add = (title: string) => ideas.add({ task: task.id, title, createdBy: 'spec' })!;
    const tried = add('Cache parsed inputs');
    expect(ideas.record(tried.id, 'discarded', -1, { measured: true })!.status).toBe('negative');
    expect(ideas.record(tried.id, 'crashed', null)!.status).toBe('negative');
    const shared = add('Parallel reads of the source files');
    expect(
      ideas.record(shared.id, 'discarded', -1, { measured: true, othersRunning: true })!.status,
    ).toBe('queued');
    const flaky = add('Rewrite the tokenizer loop');
    for (const expected of ['queued', 'queued', 'negative'])
      expect(ideas.record(flaky.id, 'crashed', null)!.status).toBe(expected);
    const won = add('Use a lookup table');
    expect(ideas.record(won.id, 'kept', 3)!.status).toBe('positive');
    expect(ideas.record(won.id, 'discarded', -1, { measured: true })!.status).toBe('positive');
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('the lead reopens a closed idea only with a new brief; prompts list earlier attempts', async () => {
  const { dir, db, store, board, inbox, ideas, task } = await setup('experiments: 3   agents: 1');
  try {
    const idea = ideas.add({ task: task.id, title: 'Cache results', createdBy: 'spec' })!;
    ideas.update(idea.id, { status: 'negative' });
    const plan = leadTools(
      { id: task.id, emit: () => {}, store, board, inbox, ideas, actor: 'lead' },
      { done: false },
    ).find((t) => t.name === 'plan')!;
    const call = async (args: Record<string, unknown>) =>
      (await plan.execute('c', args as never, undefined, undefined, undefined as never)).content
        .map((c) => ('text' in c ? c.text : ''))
        .join('');
    expect(await call({ ops: [{ op: 'set', id: idea.id, status: 'queued' }] })).toContain(
      'new brief',
    );
    expect(ideas.get(idea.id)!.status).toBe('negative');
    await call({
      ops: [{ op: 'set', id: idea.id, status: 'queued', brief: 'Cache only the parsed AST' }],
    });
    expect(ideas.get(idea.id)!.status).toBe('queued');

    const e = (n: number, ideaId: number | null, hypothesis: string): ExperimentView => ({
      task: task.id,
      n,
      status: 'discarded',
      lane: 1,
      idea: ideaId,
      agent: null,
      hypothesis,
      summary: null,
      metric: 210,
      delta: 10,
      commit: null,
      patchPath: null,
      tokensIn: null,
      tokensOut: null,
      cost: null,
      started: 0,
      durationMs: null,
      note: null,
    });
    const spec = parseSpec(
      '# Goal\nx\n\n# Metric\ncommand: node m.js\ndirection: minimize\n\n# Scope\neditable: a\n',
      'x.md',
    );
    const prompt = experimentPrompt(
      { baseline: 200, best: 200, isolation: 'worktree' } as TaskRecord,
      spec,
      3,
      [e(1, idea.id, 'cache everything'), e(2, null, 'tune the parser')],
      { idea: ideas.get(idea.id)! },
    );
    expect(prompt).toContain('# Earlier attempts at this idea');
    expect(prompt).toContain('#1 discarded 210: cache everything');
    expect(prompt.split('# Earlier attempts')[1]!.split('#')[0]).not.toContain('tune the parser');
    db.close();
  } finally {
    await dir.cleanup();
  }
});

// 0.32: a run that kept nothing says, after its result, why its agents withdrew.
test('a run that kept nothing: its report says what the agents said when they withdrew', async () => {
  const { dir, db, store, task, deps, planner } = await setup(
    'experiments: 2   agents: 1',
    'auto',
    '- halve x',
  );
  try {
    const withdraw = (reason: string) => ({
      calls: [{ tool: 'withdraw_experiment', args: { reason } }],
    });
    const agent = fakeAgent(
      {
        1: withdraw('The metric cannot respond to faster code. It stayed at 200.'),
        2: withdraw('The metric cannot respond to any change in scope.'),
        3: withdraw('Out of ideas.'),
        4: { files: { 'a.json': '{"x": 150}\n' }, submit: 'raise x' },
      },
      new Map(),
    );
    const final = await runCoordinator(task.id, { ...deps, agent, plan: planner() });
    expect(final).toMatchObject({ state: 'done', kept: 0 });
    const report = readFileSync(join(deps.artifacts, task.id, 'report.md'), 'utf8');
    expect(report).toMatch(
      /^\*\*Result:\*\* score 200 → 200 \(0\.0%\) after 2 experiments \(1 no real gain, 1 worse\)\. Agents said: The metric cannot respond to faster code\.$/m,
    );
    expect(store.experiments(task.id).map((e) => e.status)).toEqual([
      'withdrawn',
      'withdrawn',
      'discarded',
      'discarded',
    ]);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('withdrawn experiments do not count, pause their idea, and are capped', async () => {
  // Budget 2: the cap is 2 withdrawals; the third counts as discarded.
  const { dir, db, store, ideas, task, deps, planner } = await setup(
    'experiments: 2   agents: 1',
    'auto',
    '- halve x',
  );
  try {
    const withdraw = { calls: [{ tool: 'withdraw_experiment', args: { reason: 'covered' } }] };
    const agent = fakeAgent(
      {
        1: withdraw,
        2: withdraw,
        3: withdraw,
        4: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' },
      },
      new Map(),
    );
    const final = await runCoordinator(task.id, { ...deps, agent, plan: planner() });
    expect(store.experiments(task.id).map((e) => e.status)).toEqual([
      'withdrawn',
      'withdrawn',
      'discarded',
      'kept',
    ]);
    expect(store.experiments(task.id)[2]!.note).toContain('too many withdrawals');
    expect(final.experiments).toBe(2);
    const idea = ideas.list(task.id)[0]!;
    expect(idea.status).toBe('paused');
    expect(idea.summary).toContain('covered');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
