// 0.35 (T22): the work of a request starts when Ben starts it, and in no other way.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ASKED,
  inState,
  planFor,
  refusal,
  request,
  type Workplace,
} from '../helpers/request-work.js';
import { list, page, until } from '../helpers/two-projects.js';
import { world, ann, ben, runs } from '../helpers/requests.js';

describe('nothing starts without Ben (T22)', () => {
  let work1: Workplace;
  let id: string;
  beforeEach(async () => {
    work1 = await world.at({}, { spawn: () => {} });
    id = await request(ann, ASKED);
    await work1.ready(id);
  });
  const start = (body: Record<string, unknown>) =>
    ben.route('/threads/start', { id, unsandboxed: true, ...body });
  const print = async () => (await work1.plan(id)).plan!.print;
  const nothing = async () => {
    await sleep(150);
    expect(runs()).toBe(0);
    expect((await inState(ann, id, 'passed', 'waiting', 'declined', 'closed')).state).not.toBe(
      'working',
    );
  };

  it('not by an agent, which may not even read that there is a plan', async () => {
    for (const route of ['plan', 'plan/make', 'plan/save', 'start', 'decline'])
      expect(
        await refusal(
          ben.route(`/threads/${route}`, { id, agent: 'claude-code', print: await print() }),
        ),
        route,
      ).toContain('Only you');
    const read = await ben.route('/threads/read', { id, agent: 'claude-code' });
    expect(JSON.stringify([read, (await list(ben)).map(({ draft: _d, ...t }) => t)])).not.toMatch(
      /plan|names its field/i,
    );
    await nothing();
  });

  it('not without the print of the plan he read, nor with that of one that changed since', async () => {
    for (const body of [{}, { print: '' }, { print: 'x' }, { print: null }])
      expect(await refusal(start(body))).toBe(
        'The plan changed since you read it, so nothing started.',
      );
    const before = await print();
    for (const change of [
      { condition: 'Keep the old name too.' },
      { network: true },
      { pr: true },
      { goal: 'Something else.' },
      { files: ['src/orders.js'] },
      { tests: '' },
    ]) {
      const read = await print();
      await ben.route('/threads/plan/save', { id, print: read, ...change });
      expect(await refusal(start({ print: read })), JSON.stringify(change)).toContain(
        'changed since',
      );
    }
    // Who changes it must have read it as it is.
    expect(
      await refusal(ben.route('/threads/plan/save', { id, print: before, goal: 'x' })),
    ).toContain('changed since');
    // His own standards go with it: with others it is another plan.
    const now = await print();
    await ben.route('/team/agent/page', { text: 'My standards\n- No new package' });
    expect(await refusal(start({ print: now }))).toContain('changed since');
    await nothing();
  });

  it('not when Ann wrote on, took it to an end, or he turned it off', async () => {
    const read = await print();
    await ann.route('/threads/reply', { id, text: 'And the invoices too.' });
    await until(async () => (await page(ben, id)).messages.length === 2);
    expect(await refusal(start({ print: read }))).toMatch(/does not wait|no plan|changed since/);
    await until(async () => (await work1.plan(id)).state === 'ready');
    // Her words are in the print though the plan may read the same.
    expect(await print()).not.toBe(read);
    expect(await refusal(start({ print: read }))).toContain('changed since');
    await ben.route('/team/agent/use', { project: 'api', use: 'never' });
    expect(await work1.plan(id)).toMatchObject({ plan: null, state: 'none' });
    expect(await refusal(start({ print: read }))).toBe('There is no plan to start.');
    await ben.route('/team/agent/use', { project: 'api', use: 'people' });
    await world.acme.on(ben, { work: false });
    expect(await refusal(start({ print: await print().catch(() => 'x') }))).toContain(
      'does not take on work',
    );
    await world.acme.on(ben, { work: true });
    await ann.route('/threads/state', { id, state: 'closed' });
    await until(async () => (await page(ben, id)).state === 'closed');
    expect(await refusal(start({ print: read }))).toContain('does not wait for you');
    expect(ben.memory.db.prepare('SELECT * FROM thread_drafts').all()).toEqual([]);
    await nothing();
  });

  it('not when what he read changes while it is being started', async () => {
    const read = await print();
    // The check takes a moment: meanwhile Ann writes on, on her own computer.
    const starting = refusal(start({ print: read }));
    await until(async () => (await work1.plan(id)).state === 'starting');
    expect(await refusal(start({ print: read }))).toContain('being started already');
    await ann.route('/threads/reply', { id, text: 'Wait, I mean the invoices.' });
    expect(await starting).toMatch(/changed since|moved on/);
    await nothing();
  });

  it('not after MyPi starts again: a Start that was broken off is undone, on both sides', async () => {
    const read = await print();
    // It stopped after the server took the thread, and before there was a run.
    ben.memory.db.prepare("UPDATE thread_drafts SET state = 'starting'").run();
    await ben.threads.moveNow(ben.threads.get(id)!, 'working');
    work1 = await world.again({ spawn: () => {} });
    expect((await inState(ann, id, 'failed')).state).toBe('failed');
    await until(async () => (await work1.plan(id)).state === 'ready');
    expect(runs()).toBe(0);
    // It stopped before the server heard of it: the request waits for him as before.
    const other = await request(ann, ASKED);
    await work1.ready(other);
    ben.memory.db
      .prepare("UPDATE thread_drafts SET state = 'starting' WHERE thread = ?")
      .run(other);
    work1 = await world.again({ spawn: () => {} });
    await until(async () => (await work1.plan(other)).state === 'ready');
    expect([(await page(ben, other)).state, runs()]).toEqual(['passed', 0]);
    // He presses Start again, and it is one run.
    expect((await work1.plan(id)).plan!.print).toBe(read);
    await start({ print: read });
    expect(runs()).toBe(1);
  }, 60_000);

  it('twice at once is once, and no other computer of his starts it as well', async () => {
    const read = await print();
    const both = await Promise.all([
      refusal(start({ print: read })),
      refusal(start({ print: read })),
    ]);
    expect(both.filter((said) => said.startsWith('it was taken'))).toHaveLength(1);
    expect(runs()).toBe(1);
    expect(await refusal(start({ print: read }))).toContain('goes on already');

    const other = await request(ann, ASKED);
    const plan = await work1.ready(other);
    // Another computer of his was faster, and this one has not heard of it yet.
    const thread = [...world.server.fake.threads.threads.values()].find((t) => t.id === other)!;
    const pull = vi
      .spyOn(ben.threads, 'read')
      .mockImplementation(async () => ben.threads.get(other));
    Object.assign(thread, { state: 'working' });
    expect(await refusal(start({ id: other, print: plan.plan!.print }))).toBe(
      'The request moved on meanwhile, so nothing started.',
    );
    pull.mockRestore();
    expect(runs()).toBe(1);
  }, 60_000);

  it('not while the server cannot be asked: another computer of his may be at it', async () => {
    const read = await print();
    const api = ben.sync.api!;
    const post = vi.spyOn(api, 'post').mockRejectedValue(Object.assign(new Error('gone')));
    expect(await refusal(start({ print: read }))).toBe(
      'Your server cannot be reached now, so nothing started.',
    );
    post.mockRestore();
    await until(async () => (await work1.plan(id)).state === 'ready');
    await nothing();
  });

  it('a run for her goes on only from her request, never from a page, a tool or a command of runs', async () => {
    await start({ print: await print() });
    const task = work1.store.forRequest(id)!;
    work1.store.update(task.id, { state: 'failed', error: 'x', ended: Date.now() });
    expect(await refusal(ben.route('/research/resume', { task: task.id }))).toContain(
      'it starts from their request',
    );
    await inState(ann, id, 'failed');
    // From there he may try once more, and reads the plan before.
    expect(await start({ print: await print() })).toMatchObject({ started: true });
    expect(runs()).toBe(2);
  });
});
it('without a sandbox, a check that passes already is found at Start, and nothing starts', async () => {
  const { ready, plan, start } = await world.at(
    { plan: () => ({ ...planFor(world.last()), check: { command: 'npm test' } }) },
    { spawn: () => {}, sandboxed: false },
  );
  const id = await request(ann, ASKED);
  await ready(id);
  expect((await plan(id)).plan).toMatchObject({ trial: { state: 'later' }, stops: null });
  expect(await refusal(start(id, { unsandboxed: true }))).toBe(
    'Nothing started. It passes already, so it cannot say when the work is done.',
  );
  expect(runs()).toBe(0);
  expect((await plan(id)).plan).toMatchObject({
    trial: { state: 'passes' },
    stops: 'Change the check first. It passes already, so it cannot say when the work is done.',
  });
}, 60_000);
