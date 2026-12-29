// 0.36 (STEP4 A8): the server's data goes back to a copy, and a computer reads the whole board again. Against the stand-in
// server alone; the real one's restore has its own tests (goals-data.test.ts there).
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { LocalGoalPage } from '@mypi/team';
import { standInBackend } from '../helpers/backend.js';
import { tempDir } from '../helpers/tmp.js';
import { asleep } from '../helpers/two-computers.js';
import { twoProjects, until, type TwoProjects } from '../helpers/two-projects.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let acme: TwoProjects;
beforeEach(async () => {
  dir = await tempDir('mypi-goals-restored-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
});
afterEach(async () => {
  await acme.close();
  await server.close();
  await dir.cleanup();
});

it('the list breaks off in the middle, and is asked for again: nothing stays that is gone', async () => {
  const { ben, chen } = acme;
  const { goals } = server.fake;
  const add = (text: string) =>
    ben.route<LocalGoalPage>('/goals/add', { project: acme.api, text, check: { kind: 'look' } });
  for (let i = 0; i < 5; i++) await add(`Goal ${i}`);
  const copy = goals.copy();
  const { id } = await add('Written after the copy');
  await until(() => chen.sync.goals!.get(id));
  // Only the test asks from here on: the event of that last goal may ask once more, and would be counted.
  asleep(chen);
  await chen.sync.goals!.pull();
  goals.page = 2;
  goals.restore(copy);
  server.fake.epoch = 'another';
  const api = chen.sync.api!;
  const get = api.get.bind(api);
  let asked = 0;
  api.get = ((path: string) => {
    if (path.startsWith('goals?') && ++asked === 3) throw new Error('gone');
    return get(path);
  }) as typeof api.get;
  await chen.sync.goals!.pull();
  expect(asked).toBe(3);
  api.get = get;
  await chen.sync.goals!.pull();
  const texts = chen.sync.goals!.all().map((goal) => goal.text);
  expect(texts.sort()).toEqual([0, 1, 2, 3, 4].map((i) => `Goal ${i}`));
});
