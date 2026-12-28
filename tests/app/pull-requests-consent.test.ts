// 0.35 (T22): no pull request without its person, also for a run of his own and for a request that is gone.
// What is ticked in advance is in pull-requests-ticked.test.ts.
import { describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TaskView } from '@mypi/shared';
import { offeredOps, OPS, refusal as refusedRemotely } from '@mypi/remote';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';
import { messageFor } from '../../apps/mypi/src/daemon/notify.js';
import { inState, refusal } from '../helpers/request-work.js';
import { git } from '../helpers/tmp.js';
import { page, until } from '../helpers/two-projects.js';
import {
  world,
  ann,
  ben,
  repo,
  origin,
  hub,
  WORK,
  worked,
  press,
  runOf,
  wentOut,
  URL7,
  events,
} from '../helpers/pull-requests.js';

describe('no pull request without its person (T22)', () => {
  it('not by an agent, a paired browser, a chat, or a run that is not theirs to propose', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    expect(OPS['research/pr']).toBe('never');
    expect(EXPOSED_ROUTES).toContain('research/pr');
    expect(offeredOps('full', true)).not.toContain('research/pr');
    expect(refusedRemotely('research/pr', {}, 'full', () => [])).toBe(
      'Only the person at this computer can do that.',
    );
    for (const agent of ['claude-code', 'codex', 'pi', ''])
      expect(await refusal(press(task, { agent }))).toBe('Only you open a pull request.');
    // Work that goes on, and work that passed nothing.
    work.store.update(task.id, { state: 'running' });
    expect(await refusal(press(task))).toContain('still works');
    work.store.update(task.id, {
      state: 'done',
      confirmation: { ...task.confirmation, effect: 2 },
    });
    expect(await refusal(press(task))).toContain('did not pass its check');
    work.store.update(task.id, { kept: 0 });
    expect(await refusal(press(task))).toContain('kept no change');
    expect(hub.calls()).toEqual([]);
  }, 90_000);

  it('ticked for one request, it opens by itself once the work passed, and Ben hears of it at once', async () => {
    const { id, task } = await worked(WORK, { pr: true });
    const seen = await inState(ann, id, 'proposed');
    expect(seen.messages.at(-1)!.text).toContain(URL7);
    expect(wentOut()).toEqual(['git push', 'gh pr']);
    expect(await runOf(task)).toMatchObject({ pull: { auto: true, url: URL7 } });
    const told = await until(() => events().find((e) => e.type === 'team.work'));
    expect(told).toMatchObject({
      thread: id,
      message: 'MyPi opened the pull request for Ann’s request, as you said.'.replace('’', "'"),
      detail: URL7,
    });
    expect(messageFor(told as never, {})!.body).toContain('MyPi opened the pull request');
  }, 90_000);

  it('the tick is for that one start: a tick made later opens nothing', async () => {
    const { work, id } = await worked();
    await inState(ann, id, 'checked');
    const { print } = (await work.plan(id)).plan!;
    await ben.route('/threads/plan/save', { id, print, pr: true });
    await work.requests.follow();
    await sleep(200);
    expect(hub.calls()).toEqual([]);
  }, 90_000);
});

describe('a Build run of his own', () => {
  const SPEC = `# Goal
The orders route names its field \`state\`.

# Acceptance
command: node -e "process.exit(require('./src/orders.js').field() === 'state' ? 0 : 1)"

# Scope
editable: src/**, test/**

# Budget
experiments: 1
`;
  const own = async (more: Record<string, unknown> = {}) => {
    const work = await world.at(WORK);
    const { task } = await ben.route<{ task: TaskView }>('/research/launch', {
      ...{ repo, name: 'state', text: SPEC, ...more },
    });
    const ended = await until(() => {
      const now = work.store.get(task.id)!;
      return ['done', 'failed'].includes(now.state) && now.pid === null && now;
    }, 60_000);
    expect([ended.error, ended.state, ended.kept]).toEqual([null, 'done', 1]);
    return ended;
  };

  it('is proposed by the same button, as `mypi research pr` does it, and says nothing of a teammate', async () => {
    const task = await own();
    expect(await press(task)).toEqual({ url: URL7, number: 7 });
    const [pull] = hub.pulls();
    expect(pull!.title).toBe('research: state');
    expect(pull!.body).toMatch(/^<!-- mypi-evidence v1 -->\n### MyPi evidence: /);
    expect(pull!.body).not.toContain('teammate');
    expect(git(origin, 'rev-parse', task.branch!)).toBe(task.bestCommit);
    expect(await runOf(task)).toMatchObject({ recall: 'team', pull: { url: URL7 } });
    // It is no request: no thread hears of it.
    expect(ben.threads.all()).toEqual([]);
  }, 60_000);

  it('a private one read all his notes, so its report goes only with a yes of its own', async () => {
    const task = await own({ private: true });
    expect((await runOf(task)).recall).toBe('private');
    expect(await refusal(press(task))).toBe(
      'This run may have read all your notes, and its report goes into the pull request.',
    );
    expect(hub.calls()).toEqual([]);
    expect(await press(task, { private: true })).toMatchObject({ number: 7 });
  }, 60_000);
});

describe('a request that is gone while its run works', () => {
  it('the run goes on, says so, and its pull request is still his to open; nobody else is told', async () => {
    let gone: Promise<unknown> | null = null;
    /** Ann deletes it as soon as she reads that the work goes on. */
    const removed = async () => {
      const thread = world.last();
      await until(async () => (await page(ann, thread)).state === 'working');
      await ann.route('/threads/delete', { id: thread });
      await until(() => !ben.threads.get(thread));
    };
    const { work, id, task } = await worked(
      { ...WORK, hold: async () => void (await (gone ??= removed())) },
      { pr: true },
    );
    expect(ben.threads.get(id)).toBeNull();
    const run = await runOf(task);
    expect(run).toMatchObject({ state: 'done', requestGone: true, request: id });
    await work.requests.follow();
    await sleep(200);
    // The tick was for the request, and there is none now.
    expect(hub.calls()).toEqual([]);
    const before = world.server.fake.seen.length;
    expect(await press(task)).toMatchObject({ url: URL7 });
    expect(hub.pulls()[0]!.body).toMatch(/^Asked for by a teammate through MyPi\./);
    await work.requests.follow();
    await sleep(200);
    const sent = world.server.fake.seen
      .slice(before)
      .filter(
        (call: { method: string; path: string }) =>
          call.path.startsWith('threads') && call.method !== 'GET',
      );
    expect(sent).toEqual([]);
  }, 90_000);
});
