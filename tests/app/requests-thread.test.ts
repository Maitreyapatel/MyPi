// 0.35 (STEP3 A9): the thread between Ann and Ben says where the work is, until its end.
import { describe, expect, it, vi } from 'vitest';
import { TaskStore } from '@mypi/research';
import { ASKED, inState, refusal, request, submit, write } from '../helpers/request-work.js';
import { page, until } from '../helpers/two-projects.js';
import { world, ann, ben, runs } from '../helpers/requests.js';

describe('the thread follows the run', () => {
  const one = async (patch: Parameters<typeof world.at>[0] = {}) => {
    const parts = await world.at(patch);
    const id = await request(ann, ASKED);
    await parts.ready(id);
    await parts.start(id, { unsandboxed: true });
    return { ...parts, id };
  };

  it('no attempt passes the check: it failed, in one line, with nothing of why for Ann', async () => {
    const { id, ended, plan } = await one({
      work: (n) => [
        write('src/orders.js', `exports.field = () => 'no${n}';\n`),
        submit(`Try ${n}`),
      ],
    });
    const task = await ended(id);
    expect([task.state, task.kept, task.experiments]).toEqual(['done', 0, 3]);
    const thread = await inState(ann, id, 'failed');
    expect(thread.words).toBe('The work did not pass its check.');
    expect(thread.messages).toHaveLength(1);
    expect((await plan(id)).run!.line).toBe('None of 3 attempts passed the check.');
    // He adds what he likes. The plan is still there for another try.
    await ben.route('/threads/reply', { id, text: 'I will look at it myself.' });
    await until(async () => (await page(ann, id)).messages.length === 2);
    expect(await plan(id)).toMatchObject({ state: 'ready', run: { ended: true } });
  }, 90_000);

  it('he stops the run: that is "not now"', async () => {
    let go!: () => void;
    const hold = new Promise<void>((resolve) => (go = resolve));
    const { id, ended, store } = await one({
      hold: () => hold,
    });
    await until(() => store.forRequest(id)!.state === 'running');
    expect(await refusal(ben.route('/threads/decline', { id }))).toContain('goes on already');
    // Nor by the way a paired browser has: Ann would read "not now" while the work goes on.
    const other = ben.route('/threads/state', { id, state: 'declined' });
    expect(await refusal(other)).toContain('goes on already');
    expect((await page(ann, id)).state).toBe('working');
    await ben.route('/research/stop', { task: store.forRequest(id)!.id });
    go();
    expect((await ended(id)).state).toBe('stopped');
    expect((await inState(ann, id, 'declined')).words).toBe('Ben said: not now.');
  }, 90_000);

  it('MyPi starts again while it works, or after it ended unseen: the thread and the run agree', async () => {
    const parts = await world.at({}, { spawn: () => {} });
    const states = [
      [{ state: 'running' }, 'working'],
      [{ state: 'paused' }, 'working'],
      [
        { state: 'done', kept: 1, confirmation: { effect: 3, verdict: 'confirmed', line: 'x' } },
        'checked',
      ],
      [{ state: 'done', kept: 1, confirmation: { effect: 2, line: 'x' } }, 'failed'],
      [{ state: 'done', kept: 1, confirmation: null }, 'failed'],
      [{ state: 'done', kept: 0 }, 'failed'],
      [{ state: 'failed', error: 'No model' }, 'failed'],
      [{ state: 'stopped' }, 'declined'],
    ] as const;
    const ids: string[] = [];
    for (const [patch] of states) {
      const id = await request(ann, ASKED);
      await parts.ready(id);
      await parts.start(id, { unsandboxed: true });
      ids.push(id);
      void patch;
    }
    const { store } = parts;
    await parts.close(true);
    // Its runs went on without it, as they do.
    states.forEach(([patch], i) => store.update(store.forRequest(ids[i]!)!.id, patch));
    await world.again({ spawn: () => {} });
    for (const [i, [patch, state]] of states.entries())
      expect((await inState(ann, ids[i]!, state)).state, JSON.stringify(patch)).toBe(state);
    expect(runs()).toBe(states.length);
  }, 120_000);

  it('the plan says who gives a second opinion, before Start: somebody, or nobody here', async () => {
    let by = 'off';
    const { ready, plan } = await world.at({}, { checker: async () => by });
    const id = await request(ann, ASKED);
    expect((await ready(id)).opinion).toBeNull();
    by = 'codex/default';
    const { now } = Date;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 61_000);
    expect((await plan(id)).opinion).toBe('Codex');
    clock.mockRestore();
  });

  it('a second opinion that disagrees is told to Ben, and the check stays the check', async () => {
    const { id, ended, plan } = await one({});
    const task = await ended(id);
    const store = new TaskStore(ben.memory.db);
    store.addOpinion(task.id, {
      at: 1,
      experiment: 1,
      commit: null,
      verdict: 'fail',
      reasons: ['It leaves the list as it was.'],
      model: null,
    });
    expect((await plan(id)).run!.line).toBe(
      'The check passed 3 of 3 times. A second opinion says it misses the goal: It leaves the list as it was.',
    );
  }, 90_000);
});
it('"Not now", with why: Ann reads both, and the plan can still be started', async () => {
  const { ready, start } = await world.at({}, { spawn: () => {} });
  const id = await request(ann, ASKED);
  await ready(id);
  await ben.route('/threads/decline', { id, why: 'After the release, please.' });
  const thread = await inState(ann, id, 'declined');
  await until(async () => (await page(ann, id)).messages.length === 2);
  expect(thread.words).toBe('Ben said: not now.');
  expect((await page(ann, id)).messages[1]).toMatchObject({
    by: 'Ben',
    text: 'After the release, please.',
  });
  expect((await page(ann, id)).state).toBe('declined');
  expect(await start(id, { unsandboxed: true })).toMatchObject({ started: true });
  await inState(ann, id, 'working');
}, 60_000);

it('his words in place of work answer it, and the plan goes', async () => {
  const { ready, plan } = await world.at({}, { spawn: () => {} });
  const id = await request(ann, ASKED);
  await ready(id);
  await ben.route('/threads/send', { id, text: 'It is called state since yesterday.' });
  await inState(ann, id, 'answered');
  expect(await plan(id)).toMatchObject({ state: 'none', plan: null });
  expect(ben.memory.db.prepare('SELECT * FROM thread_drafts').all()).toEqual([]);
  expect(await refusal(ben.route('/threads/start', { id }))).toContain('does not wait for you');
});
