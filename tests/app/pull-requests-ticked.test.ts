// 0.35 (T22): a pull request that was ticked in advance opens by itself only when all is as it was ticked.
import { describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { ASKED, DONE, inState, request, submit } from '../helpers/request-work.js';
import { page, until } from '../helpers/two-projects.js';
import {
  world,
  ann,
  ben,
  hub,
  WORK,
  worked,
  press,
  URL7,
  events,
} from '../helpers/pull-requests.js';

describe('no pull request without its person (T22)', () => {
  it.each([
    [
      'a second opinion that disagrees',
      {
        checker: 'pi',
        other: { verdict: 'fail', reasons: ['It renames nothing.'] },
        work: WORK.work,
      },
      'A second opinion says that it misses the goal.',
    ],
    [
      'a second opinion that could not run',
      { checker: 'pi', other: { verdict: 'maybe' }, work: WORK.work },
      'The second opinion could not read it.',
    ],
    [
      'a change with no test of the project’s own',
      { checker: 'off', other: {}, work: () => [DONE, submit('Name the field state')] },
      'The change brings no test of the project’s own.',
    ],
  ])(
    'ticked, and %s stops it',
    async (_what, { checker, other, work: agent }, why) => {
      const { work, id, task } = await worked(
        {
          work: agent!,
          other: (system) => (/second opinion/.test(system) ? JSON.stringify(other) : '{}'),
        },
        { pr: true },
        { checker: async () => checker },
      );
      await inState(ann, id, 'checked');
      const told = await until(() => events().find((e) => e.type === 'team.work'));
      expect(told).toMatchObject({ thread: id, detail: why });
      expect((await work.plan(id)).run!.pull).toMatchObject({
        problem: { text: `MyPi opened no pull request by itself. ${why}` },
      });
      await work.requests.follow();
      await sleep(150);
      expect(hub.calls()).toEqual([]);
      expect(events().filter((e) => e.type === 'team.work')).toHaveLength(1);
      // It is his to press all the same.
      expect(await press(task)).toMatchObject({ url: URL7 });
      await inState(ann, id, 'proposed');
    },
    90_000,
  );

  it('ticked, and Ann wrote more meanwhile: it is his to press', async () => {
    let wrote: Promise<unknown> | null = null;
    const { id } = await worked(
      {
        ...WORK,
        hold: async () => {
          wrote ??= until(async () => (await page(ann, world.last())).state === 'working').then(
            () => ann.route('/threads/reply', { id: world.last(), text: 'Wait, not like this.' }),
          );
          await wrote;
          await until(async () => (await page(ben, world.last())).messages.length > 1);
        },
      },
      { pr: true },
    );
    const told = await until(() => events().find((e) => e.type === 'team.work'));
    expect(told).toMatchObject({ thread: id, detail: 'Ann wrote more since you started it.' });
    expect(hub.calls()).toEqual([]);
  }, 90_000);

  it('ticked, and MyPi stopped before it opened: it does when it starts again, once', async () => {
    const before = await world.at(WORK);
    // It stops as the run ends: nothing follows the thread any more.
    const id = await request(ann, ASKED);
    const { plan } = await before.ready(id);
    await ben.route('/threads/plan/save', { id, print: plan!.print, pr: true });
    hub.set({ push: { code: 1, says: 'fatal: unable to access: timed out' } });
    await before.start(id, { unsandboxed: true });
    const task = await before.ended(id);
    await until(() => events().find((e) => e.type === 'team.work'));
    // As if it had not come to that.
    before.store.patchPull(task.id, { problem: null });
    hub.set({});
    await world.again();
    await inState(ann, id, 'proposed');
    expect(hub.pulls()).toHaveLength(1);
  }, 90_000);
});
