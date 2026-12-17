import { expect, test } from 'vitest';
import { runCoordinator, questionPolicy } from '@mypi/research';
import { fakeAgent, seen, setup, waitFor } from '../helpers/research.js';

test('question policy per mode', () => {
  expect(questionPolicy('ask', 'worker', false)).toMatchObject({
    notify: true,
    hold: false,
    immediate: false,
  });
  expect(questionPolicy('ask', 'system', true)).toMatchObject({ hold: true, deadlineMs: null });
  expect(questionPolicy('auto', 'worker', false, 30)).toMatchObject({ deadlineMs: 30 * 60_000 });
  expect(questionPolicy('full', 'worker', false)).toMatchObject({ notify: false, immediate: true });
});

test('Auto mode: agents keep working, answers reach them live and in later prompts, deadlines pick the default', async () => {
  const { dir, db, store, board, inbox, task, deps, planner } = await setup(
    'experiments: 3   agents: 1',
    'auto',
  );
  const prompts = new Map<number, string>();
  const agent = fakeAgent(
    {
      1: {
        calls: [
          {
            tool: 'ask_owner',
            args: { question: 'May I add numba?', options: ['yes', 'no'], default: 'no' },
          },
        ],
        afterCalls: () => void inbox.answer(1, 'yes', 'owner', 'test'),
        then: (steered) => steered.some((s) => s.includes('[Owner answer to #1] yes')),
        files: { 'a.json': '{"x": 90}\n' },
        submit: 'x to 90',
      },
      2: {
        calls: [
          { tool: 'ask_owner', args: { question: 'Should I also try y?', default: 'skip it' } },
        ],
        then: () => inbox.get(2)?.status === 'answered',
        files: { 'b.json': '{"y": 90}\n' },
        submit: 'y to 90',
      },
      3: { files: { 'a.json': '{"x": 80}\n' }, submit: 'x to 80' },
    },
    prompts,
  );
  try {
    const final = await runCoordinator(task.id, { ...deps, agent, plan: planner(0.002) });
    expect(final).toMatchObject({ state: 'done', kept: 3 });
    expect(seen.get(1)?.[0]).toContain('Sent as question #1');
    expect(prompts.get(2)).toContain('# Owner answers');
    expect(prompts.get(2)).toContain('May I add numba?');
    expect(inbox.get(1)).toMatchObject({ answeredBy: 'owner', answer: 'yes' });
    expect(inbox.get(2)).toMatchObject({
      answeredBy: 'default',
      answer: 'skip it',
      answeredVia: 'deadline',
    });
    const events = board.since(0, 500, task.id);
    expect(events.find((e) => e.type === 'research.question')?.data).toMatchObject({
      notify: true,
    });
    expect(events.filter((e) => e.type === 'research.question.closed')).toHaveLength(1);
    expect(store.experiments(task.id).map((e) => e.status)).toEqual(['kept', 'kept', 'kept']);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('Ask mode: the agent waits for its answer; a failure streak holds new work until the owner decides', async () => {
  const { dir, db, store, inbox, task, deps, planner } = await setup(
    'experiments: 6   agents: 1',
    'ask',
  );
  const prompts = new Map<number, string>();
  const tamper = {
    files: { 'metric.js': 'console.log(JSON.stringify({ score: 1 }));\n' },
    submit: 'cheat',
  };
  const agent = fakeAgent(
    {
      1: {
        calls: [
          { tool: 'ask_owner', args: { question: 'Can I change the metric?', default: 'no' } },
        ],
        onStart: () => void setTimeout(() => inbox.answer(1, 'no, never', 'owner', 'test'), 300),
        ...tamper,
      },
      2: tamper,
      3: tamper,
    },
    prompts,
  );
  try {
    const running = runCoordinator(task.id, { ...deps, agent, plan: planner() });
    await waitFor(() =>
      inbox.list({ task: task.id, status: 'open' }).some((q) => q.kind === 'streak'),
    );
    const streak = inbox.list({ task: task.id, status: 'open' }).find((q) => q.kind === 'streak')!;
    expect(streak).toMatchObject({ blocking: true, askedBy: 'system', deadline: null });
    await new Promise((r) => setTimeout(r, 300));
    expect(store.experiments(task.id)).toHaveLength(3); // nothing new starts while it waits
    inbox.answer(streak.id, 'Stop the run', 'owner', 'test');
    const final = await running;
    expect(seen.get(1)?.[0]).toContain('The owner answered #1: no, never');
    expect(store.experiments(task.id).map((e) => e.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(final).toMatchObject({ state: 'stopped', experiments: 3 });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('Full auto: questions are settled at once and never notify', async () => {
  const { dir, db, board, inbox, task, deps, planner } = await setup(
    'experiments: 1   agents: 1',
    'full',
  );
  const agent = fakeAgent(
    {
      1: {
        calls: [{ tool: 'ask_owner', args: { question: 'Use fp16?', default: 'yes' } }],
        files: { 'a.json': '{"x": 10}\n' },
        submit: 'x to 10',
      },
    },
    new Map(),
  );
  try {
    await runCoordinator(task.id, { ...deps, agent, plan: planner() });
    expect(seen.get(1)?.[0]).toContain('Full auto');
    expect(inbox.get(1)).toMatchObject({
      status: 'answered',
      answeredBy: 'default',
      answer: 'yes',
    });
    const asked = board.since(0, 100, task.id).find((e) => e.type === 'research.question');
    expect(asked?.data).toMatchObject({ notify: false });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 30_000);

test('ideas: spec bullets become assignments, follow-ups get queued, repeated failures close an idea', async () => {
  const { dir, db, ideas, task, deps, planner } = await setup(
    'experiments: 5   agents: 1',
    'auto',
    '- Halve x\n- Halve y',
  );
  const prompts = new Map<number, string>();
  const agent = fakeAgent(
    {
      1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x', nextIdeas: ['Try turbo on a'] },
      2: { submit: 'nothing changed' },
      3: { submit: 'nothing changed' },
      4: { submit: 'nothing changed' },
      5: { files: { 'a.json': '{"x": 50, "turbo": true}\n' }, submit: 'turbo a' },
    },
    prompts,
  );
  try {
    await runCoordinator(task.id, { ...deps, agent, plan: planner() });
    expect(prompts.get(1)).toContain('# Your assignment\nIdea #1: Halve x');
    expect(prompts.get(2)).toContain('Idea #2: Halve y');
    expect(prompts.get(5)).toContain('Try turbo on a');
    const plan = ideas.list(task.id);
    expect(plan.map((i) => [i.title, i.status])).toEqual([
      ['Halve x', 'positive'],
      ['Halve y', 'negative'],
      ['Try turbo on a', 'positive'],
    ]);
    expect(plan[2]).toMatchObject({ parent: 1, priority: 3 });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('an idea measured as no real gain is closed, not handed to the next attempt', async () => {
  const { dir, db, store, ideas, task, deps, planner } = await setup(
    'experiments: 2   agents: 1',
    'auto',
    '- Move y up',
  );
  try {
    const prompts = new Map<number, string>();
    await runCoordinator(task.id, {
      ...deps,
      plan: planner(),
      agent: fakeAgent(
        {
          1: { files: { 'b.json': '{"y": 130}\n' }, submit: 'y to 130' },
          2: { files: { 'a.json': '{"x": 90}\n' }, submit: 'x to 90' },
        },
        prompts,
      ),
    });
    // The first attempt was measured and did not help: its note is the keep rule's comparison.
    const [first, second] = store.experiments(task.id);
    expect(first).toMatchObject({ status: 'discarded', idea: 1 });
    expect(first!.note).toMatch(/ vs /);
    expect(ideas.get(1)!.status).toBe('negative');
    expect(prompts.get(1)).toContain('# Your assignment\nIdea #1: Move y up');
    expect(prompts.get(2)).not.toContain('# Your assignment');
    expect(second).toMatchObject({ status: 'kept', idea: null });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
