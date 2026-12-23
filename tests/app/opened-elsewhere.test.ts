// 0.35: a rule that gives somebody more and was made on another computer is said on Today, once. Somebody
// with a stolen sign-in would make one, and nothing else would show it. Only this computer says it: no
// server, no teammate, no agent and no paired browser hears of it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentUid, type TodayItem } from '@mypi/shared';
import { writeAgent } from '@mypi/team';
import { todayFeed } from '../../apps/mypi/src/daemon/home.js';
import { pushAll } from '../helpers/push.js';
import { standInBackend } from '../helpers/backend.js';
import { tempDir } from '../helpers/tmp.js';
import {
  API,
  refusal,
  twoProjects,
  type Computer,
  type TwoProjects,
} from '../helpers/two-projects.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let acme: TwoProjects;
let ben: Computer;
let desk: Computer;
beforeEach(async () => {
  dir = await tempDir('mypi-opened-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
  ({ ben } = acme);
  await acme.on(ben);
  desk = await acme.computer('ben-desk', server.fake.addComputer(ben.id));
  await desk.sync.sync();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await acme.close();
  await server.close();
  await dir.cleanup();
});
const today = async (who: Computer): Promise<TodayItem[]> =>
  (
    await todayFeed(
      {
        ...{ memory: who.memory, routes: who.routes, llm: async () => null, log: () => {} },
        context: { dirs: { agent: who.root, state: who.root } },
      } as never,
      0,
    )
  ).needs.filter((item) => item.kind === 'opened');
const titles = async (who: Computer) => (await today(who)).map((item) => item.title);
/** What somebody does at the desk, or with its sign-in, has reached Ben's computer. */
const elsewhere = async (route: string, body: Record<string, unknown>) => {
  await desk.route(`/team/agent/${route}`, body);
  await desk.sync.sync();
  await ben.sync.sync();
};

it('Chen gets more: it is on Today of the other computer until it is dismissed, and not on its own', async () => {
  await elsewhere('allow', { person: 'Chen', project: 'api', about: true });
  const uid = agentUid(ben.id, {
    ...{ what: 'allow', team: acme.team, person: acme.chen.id, project: API },
    ...{ notes: true, about: true },
  });
  expect(await today(ben)).toMatchObject([
    {
      id: `opened:${uid}`,
      here: true,
      project: { name: 'api' },
      title: 'Chen gets more from api now.',
      detail: 'It was set on another computer.',
      href: '#/you/agent/projects',
      actions: [{ label: 'Dismiss', route: 'team/agent/opened', body: { dismiss: uid } }],
    },
  ]);
  expect(await titles(desk)).toEqual([]);
  // It stays with each sync, and goes with his word.
  await ben.sync.sync();
  expect(await titles(ben)).toHaveLength(1);
  const [{ actions }] = (await today(ben)) as [TodayItem];
  await ben.route(`/${actions[0]!.route}`, actions[0]!.body);
  await ben.sync.sync();
  expect(await titles(ben)).toEqual([]);
  // The same rule again opens nothing more. Taken back and made again, it does.
  await elsewhere('allow', { person: 'Chen', project: 'api', about: true });
  expect(await titles(ben)).toEqual([]);
  await elsewhere('disallow', { person: 'Chen', project: 'api' });
  await elsewhere('allow', { person: 'Chen', project: 'api' });
  expect(await titles(ben)).toEqual(['Chen gets more from api now.']);
  await elsewhere('disallow', { person: 'Chen', project: 'api' });
  expect(await titles(ben)).toEqual([]);
});

it('a project opened to the whole team, and one person’s rule that grows', async () => {
  await ben.route('/team/agent/allow', { person: 'Chen', project: 'api' });
  await ben.sync.sync();
  await desk.sync.sync();
  await elsewhere('use', { project: 'api', use: 'team' });
  expect(await titles(ben)).toEqual(['Anyone in Acme gets answers from api now.']);
  await elsewhere('allow', { person: 'Chen', project: 'api', about: true });
  await elsewhere('allow', { person: 'people', project: 'api' });
  expect((await titles(ben)).sort()).toEqual([
    'Anyone in Acme gets answers from api now.',
    'Chen gets more from api now.',
    'Everyone in api gets more from it now.',
  ]);
  // What closes something is no news, and closes these.
  await elsewhere('use', { project: 'api', use: 'never' });
  expect(await titles(ben)).toEqual([]);
});

it('changed by himself on this computer, it is no news any more', async () => {
  await elsewhere('use', { project: 'api', use: 'team' });
  expect(await titles(ben)).toHaveLength(1);
  await ben.route('/team/agent/use', { project: 'api', use: 'team' });
  expect(await titles(ben)).toEqual([]);
});

it('a new computer of his begins with the rules he has: none of them is news', async () => {
  await desk.route('/team/agent/allow', { person: 'Chen', project: 'api' });
  await desk.sync.sync();
  const third = await acme.computer('ben-laptop', server.fake.addComputer(ben.id));
  await third.sync.sync();
  expect(await titles(third)).toEqual([]);
  await elsewhere('use', { project: 'api', use: 'team' });
  await third.sync.sync();
  expect(await titles(third)).toEqual(['Anyone in Acme gets answers from api now.']);
});

it('nobody hears of it: no call, no line in the log, nothing an agent can ask for', async () => {
  // What Ben's computer asks, tells and logs is the same for a rule that opens something and for one
  // that does not. The first of them settles what a sync does only once.
  const heard = async (use: 'team' | 'ask' | 'never') => {
    const from = { calls: server.fake.seen.length, events: ben.emitted.length };
    writeAgent(desk.sync, { what: 'project', project: API, use });
    await pushAll(desk.sync);
    const by = server.fake.seen.length;
    await ben.sync.sync();
    await today(ben);
    const calls = server.fake.seen.slice(from.calls);
    expect(calls.length).toBeGreaterThan(by - from.calls);
    return {
      calls: [...new Set(calls.map((c) => `${c.method} ${c.path.split('?')[0]}`))].sort(),
      events: [...new Set(ben.emitted.slice(from.events).map((e) => JSON.stringify(e)))].sort(),
      logged: ben.logged.length,
    };
  };
  await heard('never');
  const quiet = await heard('ask');
  expect(await titles(ben)).toEqual([]);
  expect(await heard('team')).toEqual(quiet);
  expect(await titles(ben)).toHaveLength(1);
  expect(await refusal(ben.route('/team/agent/opened', { agent: 'codex' }))).toContain('Only you');
  expect(JSON.stringify(await ben.route('/team/agent'))).not.toContain('opened');
});
