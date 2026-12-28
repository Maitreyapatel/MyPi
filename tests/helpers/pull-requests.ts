// From checked work to a pull request (tests/app/pull-requests*.test.ts): Ann's request, Ben's run, and a
// project whose `git push` and `gh` are stand-ins that note what they are given. Each test gets its own.
import { afterEach, beforeEach, expect } from 'vitest';
import type { PullRequest, TaskRecord } from '@mypi/research';
import type { PlanView, TaskView } from '@mypi/shared';
import { fakeHub, type FakeHub } from './fake-hub.js';
import { annAndBen, ASKED, DONE, request, submit, write, type Script } from './request-work.js';
import type { Computer } from './two-projects.js';

export let world: Awaited<ReturnType<typeof annAndBen>>;
export let ann: Computer;
export let ben: Computer;
export let repo: string;
export let origin: string;
export let hub: FakeHub;
export let restore: () => void;
beforeEach(async () => {
  world = await annAndBen('mypi-pull-');
  ({ ann, ben, repo, origin } = world);
  hub = fakeHub(world.dir);
  restore = hub.use();
});
afterEach(async () => {
  restore();
  await world.close();
});
/** A change with a test of the project's own, as the agents are told to make. */
export const TESTED = write(
  'test/state.test.js',
  "require('../src/orders.js').field() === 'state';\n",
);
export const WORK: Partial<Script> = {
  work: () => [
    DONE,
    TESTED,
    submit('Name the field state', { summary: 'As @dara said, see #12.' }),
  ],
};
/** A request, with its plan as Ben left it, started and done. */
export async function worked(
  script: Partial<Script> = WORK,
  plan: Partial<PlanView> = {},
  options: Parameters<typeof world.at>[1] = {},
) {
  const work = await world.at(script, options);
  const id = await request(ann, ASKED);
  const { plan: read } = await work.ready(id);
  if (Object.keys(plan).length)
    await ben.route('/threads/plan/save', { id, print: read!.print, ...plan });
  expect(await work.start(id, { unsandboxed: true })).toMatchObject({ started: true });
  const task = await work.ended(id);
  expect([task.error, task.state]).toEqual([null, 'done']);
  return { work, id, task };
}
export const press = (task: Pick<TaskRecord, 'id'>, more: Record<string, unknown> = {}) =>
  ben.route<PullRequest>('/research/pr', { task: task.id, ...more });
export const runOf = async (task: Pick<TaskRecord, 'id'>) =>
  (await ben.route<{ task: TaskView }>('/research/get', { task: task.id })).task;
/** What would open or change something out there. */
/** What a program was asked to do, without what git was told for that call alone. */
export const asked = (args: string[]) => (args[0] === '-c' ? args.slice(2) : args);
export const wentOut = () =>
  hub.changes().map(({ program, args }) => `${program} ${asked(args)[0]}`);
export const URL7 = 'https://github.com/acme/api/pull/7';
/** What Ben's service told, as his alerts hear it. */
export const events = () => world.current().told;
