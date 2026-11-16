import { expect, test } from 'vitest';
import {
  createLead,
  createPlanner,
  Playbook,
  runCoordinator,
  type AgentOptions,
  type AgentResult,
} from '@mypi/research';
import { empty, fakeAgent, setup } from '../helpers/research.js';

type Call = { tool: string; args: Record<string, unknown> };
/** A scripted lead: picks tool calls from what its digest says. Records every digest. */
function fakeLead(script: (digest: string) => Call[], digests: string[], seen: string[]) {
  return async (o: AgentOptions): Promise<AgentResult> => {
    digests.push(o.prompt);
    const calls = script(o.prompt);
    for (const call of calls) {
      const tool = o.tools.find((t) => t.name === call.tool)!;
      const result = await tool.execute('c', call.args, undefined, undefined, undefined as never);
      seen.push(...result.content.map((c) => ('text' in c ? c.text : '')));
    }
    return empty();
  };
}

test('the lead makes the first plan, agents follow it, and an owner note wakes it at once', async () => {
  const { dir, db, store, board, inbox, ideas, task, deps } = await setup(
    'experiments: 3   agents: 1',
    'auto',
  );
  store.update(task.id, { lead: true });
  const digests: string[] = [];
  const seen: string[] = [];
  const lead = fakeLead(
    (digest) =>
      digest.includes('make the first plan')
        ? [
            {
              tool: 'plan',
              args: {
                ops: [
                  { op: 'add', title: 'Halve x', priority: 1 },
                  { op: 'add', title: 'Halve y', priority: 2 },
                ],
              },
            },
            {
              tool: 'focus',
              args: {
                headline: 'Starting with x',
                narrative: 'x is the bigger term.',
                next: ['then y'],
              },
            },
            { tool: 'end_wake', args: {} },
          ]
        : digest.includes('owner gave new directions')
          ? [
              { tool: 'tell', args: { target: 'all', text: 'Focus on y next.' } },
              {
                tool: 'plan',
                args: { ops: [{ op: 'close', id: 1, outcome: 'positive', summary: 'x halved' }] },
              },
              { tool: 'inspect', args: { experiment: 1 } },
              { tool: 'end_wake', args: { next_check_minutes: 30 } },
            ]
          : [{ tool: 'end_wake', args: {} }],
    digests,
    seen,
  );
  const prompts = new Map<number, string>();
  let noted = false;
  const agent = fakeAgent(
    {
      1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' },
      2: {
        onStart: () => {
          if (noted) return;
          noted = true;
          const note = board.addNote({
            task: task.id,
            target: 'task',
            text: 'Only y matters now',
            author: 'owner',
          });
          board.event(task.id, 'research.note', {
            id: note.id,
            target: 'task',
            text: note.text,
            author: 'owner',
          });
        },
        until: () => digests.some((d) => d.includes('Only y matters now')),
        files: { 'b.json': '{"y": 50}\n' },
        submit: 'halve y',
      },
      3: { files: { 'b.json': '{"y": 40}\n' }, submit: 'y to 40' },
    },
    prompts,
  );
  const plan = createPlanner({
    store,
    board,
    inbox,
    ideas,
    lead: createLead({
      store,
      board,
      inbox,
      ideas,
      agentDir: deps.agentDir,
      model: deps.model,
      agent: lead,
      limits: { minGapMs: 0 },
    }),
  });
  try {
    const final = await runCoordinator(task.id, { ...deps, agent, plan });
    expect(final).toMatchObject({ state: 'done', kept: 3 });
    expect(digests[0]).toContain('the run started; make the first plan');
    expect(digests[0]).toContain('No ideas yet');
    expect(prompts.get(1)).toContain('Idea #1: Halve x');
    expect(prompts.get(2)).toContain('Idea #2: Halve y');
    const noted = digests.find((d) => d.includes('Only y matters now'))!;
    expect(noted).toContain('the owner gave new directions');
    expect(digests.some((d) => d.includes('#1 kept'))).toBe(true);
    expect(seen.join('\n')).toContain('Hypothesis: halve x');
    expect(ideas.list(task.id).map((i) => [i.title, i.status, i.createdBy])).toEqual([
      ['Halve x', 'positive', 'lead'],
      ['Halve y', 'positive', 'lead'],
    ]);
    const after = store.get(task.id)!;
    expect(after.leadState.nextCheck).toBeGreaterThan(Date.now());
    const leads = board.agents(task.id).filter((a) => a.role === 'lead');
    expect(leads.length).toBeGreaterThanOrEqual(2);
    expect(
      board
        .since(0, 500, task.id)
        .some((e) => e.type === 'research.note' && e.data.author === 'lead'),
    ).toBe(true);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a failing lead rests for an hour and the scheduler keeps the agents busy', async () => {
  const { dir, db, store, board, inbox, ideas, task, deps } = await setup(
    'experiments: 3   agents: 1',
    'auto',
  );
  store.update(task.id, { lead: true });
  let wakes = 0;
  const broken = async (): Promise<AgentResult> => {
    wakes++;
    return { ...empty(), error: 'model error' };
  };
  const agent = fakeAgent(
    {
      1: { files: { 'a.json': '{"x": 90}\n' }, submit: 'x 90' },
      2: { files: { 'a.json': '{"x": 80}\n' }, submit: 'x 80' },
      3: { files: { 'a.json': '{"x": 70}\n' }, submit: 'x 70' },
    },
    new Map(),
  );
  const plan = createPlanner({
    store,
    board,
    inbox,
    ideas,
    lead: createLead({
      store,
      board,
      inbox,
      ideas,
      agentDir: deps.agentDir,
      model: deps.model,
      agent: broken,
      limits: { minGapMs: 0, perHour: 100 },
    }),
  });
  try {
    const final = await runCoordinator(task.id, { ...deps, agent, plan });
    expect(final).toMatchObject({ state: 'done', kept: 3 });
    expect(wakes).toBe(3);
    expect(store.get(task.id)!.leadState.disabledUntil).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(
      board
        .since(0, 500, task.id)
        .some((e) => e.type === 'research.lead' && e.data.state === 'resting'),
    ).toBe(true);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('owner changes win: wakes leave owner-touched ideas alone, chat edits do not wake, a re-plan ask does', async () => {
  const { dir, db, store, board, inbox, ideas, task, deps } = await setup(
    'experiments: 3   agents: 1',
  );
  try {
    const { leadTools } = await import('@mypi/research');
    const env = (actor: 'lead' | 'chat') => ({
      id: task.id,
      emit: (type: string, data: Record<string, unknown> = {}) => board.event(task.id, type, data),
      store,
      board,
      inbox,
      ideas,
      actor,
    });
    const call = async (actor: 'lead' | 'chat', args: Record<string, unknown>) => {
      const plan = leadTools(env(actor), { done: false }).find((t) => t.name === 'plan')!;
      const r = await plan.execute('c', args as never, undefined, undefined, undefined as never);
      return r.content.map((c) => ('text' in c ? c.text : '')).join('');
    };
    const idea = ideas.add({
      task: task.id,
      title: 'Cache results',
      priority: 2,
      createdBy: 'lead',
    })!;
    expect(await call('chat', { ops: [{ op: 'set', id: idea.id, priority: 1 }] })).toContain(
      `set #${idea.id}`,
    );
    expect(ideas.ownerRecent(idea.id)).toBe(true);
    expect(
      await call('lead', { ops: [{ op: 'close', id: idea.id, outcome: 'abandoned' }] }),
    ).toContain('left');
    expect(ideas.get(idea.id)!.status).not.toBe('abandoned');
    const planEvent = board.since(0, 50, task.id).find((e) => e.type === 'research.plan')!;
    expect(planEvent.data).toMatchObject({ owner: true, via: 'chat' });

    // The lead's scheduler: a chat edit is not urgent; an explicit re-plan request is.
    const digests: string[] = [];
    store.update(task.id, { lead: true, state: 'running' });
    store.patchLeadState(task.id, {
      lastWake: Date.now(),
      digestSeq: 0,
      chatUntil: Date.now() + 60_000,
    });
    const lead = createLead({
      store,
      board,
      inbox,
      ideas,
      agentDir: deps.agentDir,
      model: deps.model,
      agent: fakeLead(() => [{ tool: 'end_wake', args: {} }], digests, []),
    });
    const run = {
      id: task.id,
      emit: () => {},
      dir: dir.path,
      live: new Map(),
      signal: undefined,
    } as never;
    await lead.tick(run);
    await lead.finish?.(run);
    expect(digests).toHaveLength(0);
    board.event(task.id, 'research.chat', { owner: 'rethink everything', reply: 'ok', wake: true });
    await lead.tick(run);
    await lead.finish?.(run);
    expect(digests).toHaveLength(1);
    expect(digests[0]).toContain('the owner asked you to re-plan');
    expect(digests[0]).toContain('you talked with the lead: “rethink everything”');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 30_000);

test("a new run starts with what teammates' runs learned", async () => {
  const { dir, db, store, board, inbox, ideas, task, deps } = await setup(
    'experiments: 1   agents: 1',
    'auto',
  );
  const agent = fakeAgent({ 1: { files: { 'a.json': '{"x": 90}\n' }, submit: 'x 90' } }, new Map());
  try {
    await runCoordinator(task.id, {
      ...deps,
      agent,
      plan: createPlanner({ store, board, inbox, ideas }),
      teamPlaybook: async () => [
        { section: 'failed', text: 'Bob\'s run "speed": doubling the cache size did not help' },
      ],
    });
    const entries = new Playbook(db).list(task.id);
    expect(entries.find((e) => e.source === 'team')).toMatchObject({
      section: 'failed',
      text: 'Bob\'s run "speed": doubling the cache size did not help',
    });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
