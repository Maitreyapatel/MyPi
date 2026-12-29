// 0.36 (STEP4): a team's board on people's computers, through a server. This file runs against the stand-in server here and
// against the real one in its own repository. Ben and Chen work in acme/api, Ann in acme/web, Dara owns the team.
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMeta } from '@mypi/memory';
import { TeamError, type LocalGoalPage, type ProposalView, type TeamApi } from '@mypi/team';
import type { BoardView, GoalCheck } from '@mypi/shared';
import { api, standInBackend, startBackend, type Backend } from '../helpers/backend.js';
import {
  refusal,
  twoProjects,
  until,
  type Computer,
  type TwoProjects,
} from '../helpers/two-projects.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Backend;
let acme: TwoProjects;
let ann: Computer;
let ben: Computer;
let chen: Computer;
beforeEach(async () => {
  dir = await tempDir('mypi-goals-');
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
  ({ ann, ben, chen } = acme);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await acme.close();
  await server.close();
  await dir.cleanup();
});
const TESTS: GoalCheck = { kind: 'command', command: 'pnpm test imports' };
type Board = BoardView & { offered: boolean; proposals: ProposalView[] };
const board = (who: Computer, body = {}) => who.route<Board>('/goals/board', body);
const add = (who: Computer, text: string, more: Record<string, unknown> = {}) =>
  who.route<LocalGoalPage>('/goals/add', { project: acme.api, text, check: TESTS, ...more });
const act = (who: Computer, id: string, what: string, more: Record<string, unknown> = {}) =>
  who.route<LocalGoalPage>('/goals/act', { id, act: what, ...more });
/** What someone's board shows of a goal, as soon as it is so. */
const shows = (who: Computer, id: string, column: string | null, owner: string | null = null) =>
  until(async () => {
    const card = (await board(who, { all: true })).cards.find((one) => one.id === id);
    return card?.column === column && card.ownerName === owner && card;
  });
/** The server is gone for one computer: calls fail `before` they reach it, or `after`. */
function cut(who: Computer, when: 'before' | 'after', only: RegExp = /./) {
  const link = who.sync.api as TeamApi;
  const real = link.request.bind(link);
  const spy = vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
    if (!only.test(`${method} ${path}`)) return real(method, path, body, timeout) as never;
    if (when === 'after') await real(method, path, body, timeout);
    throw new TeamError(0, "Can't reach the team server.");
  });
  return () => spy.mockRestore();
}

describe('the board', () => {
  it('a goal that Ben writes is on Chen’s board at once, and on nobody else’s', async () => {
    const made = await add(ben, 'Say why an import failed', { why: 'People ask us each week' });
    expect(made).toMatchObject({
      column: 'take',
      n: 1,
      can: ['take', 'offer', 'aside', 'edit', 'delete'],
      task: null,
    });
    const card = await shows(chen, made.id, 'take');
    expect(card).toMatchObject({
      text: 'Say why an import failed',
      why: 'People ask us each week',
      line: {
        tone: 'plain',
        parts: [{ text: 'done when' }, { code: 'pnpm test imports' }, { text: 'passes' }],
      },
      beside: 'written by Ben',
      can: ['take'],
    });
    for (const who of [ann, acme.dara]) {
      await who.sync.sync();
      expect((await board(who)).cards).toEqual([]);
      expect(await refusal(who.route('/goals/get', { id: made.id }))).toContain('There is no goal');
    }
    const { places, me } = await board(chen);
    expect(me).toBe(chen.id);
    expect(places).toEqual([
      {
        id: acme.api,
        name: 'api',
        people: [
          { id: ben.id, name: 'Ben' },
          { id: chen.id, name: 'Chen' },
        ],
      },
    ]);
  });

  it('is taken, handed over by name, and done; each sees each step', async () => {
    const { id } = await add(ben, 'Say why an import failed');
    await shows(chen, id, 'take');
    expect((await act(chen, id, 'take')).ownerName).toBe('Chen');
    await shows(ben, id, 'work', 'Chen');
    // By its number too, and by the first name of a person.
    expect((await act(chen, '#1', 'offer', { to: 'ben' })).offeredName).toBe('Ben');
    await until(async () => (await board(ben)).cards[0]?.can.includes('refuse'));
    expect((await act(ben, id, 'take')).events.map(({ parts }) => parts[0])).toEqual([
      { text: 'Ben wrote it' },
      { text: 'Chen took it' },
      { text: 'Chen offered it to Ben' },
      { text: 'Ben took it' },
    ]);
    await act(ben, id, 'done');
    expect((await shows(chen, id, 'done', 'Ben')).line.parts).toEqual([
      { text: 'Ben says it is done, not checked' },
    ]);
    expect(await refusal(act(ben, id, 'offer', { to: 'Ann' }))).toBe(
      'Nobody in api is called Ann.',
    );
  });

  it('Chen follows it, and hears when it is done', async () => {
    const { id } = await add(ben, 'Say why an import failed', { take: true });
    await shows(chen, id, 'work', 'Ben');
    await chen.route('/goals/follow', { id });
    expect((await chen.route<LocalGoalPage>('/goals/get', { id })).follows).toBe(true);
    expect((await board(chen)).news).toEqual([]);
    await act(ben, id, 'done');
    await until(async () => (await board(chen)).news.includes(id));
    await chen.route('/goals/follow', { id, on: false });
    expect((await board(chen)).news).toEqual([]);
  });

  it('a goal that is deleted goes from every computer', async () => {
    const { id } = await add(ben, 'Say why an import failed');
    await shows(chen, id, 'take');
    await ben.route('/goals/delete', { id });
    await until(async () => !(await board(chen)).cards.length);
  });

  it('two people take it at one moment: one has it, and the other sees whose it is', async () => {
    const { id } = await add(ben, 'Say why an import failed');
    await shows(chen, id, 'take');
    const both = await Promise.all([refusal(act(ben, id, 'take')), refusal(act(chen, id, 'take'))]);
    expect(both.sort()).toEqual([
      'This goal is not as you saw it. Look at it again.',
      'it was taken',
    ]);
    const owners = await Promise.all(
      [ben, chen].map(
        async (who) =>
          (await until(async () => (await board(who)).cards.find((c) => c.owner)))!.owner,
      ),
    );
    expect(owners[0]).toBe(owners[1]);
  });
});

describe('without the server', () => {
  it('the board stays as it was last seen, and what a person does is refused, not kept', async () => {
    const { id } = await add(ben, 'Say why an import failed');
    const back = cut(ben, 'before');
    expect(await refusal(act(ben, id, 'take'))).toBe('Your server cannot be reached now.');
    expect((await board(ben)).cards.map((card) => card.column)).toEqual(['take']);
    back();
    await ben.sync.sync();
    expect((await board(ben)).cards.map((card) => card.column)).toEqual(['take']);
  });

  it('what this computer says of a check waits: the newest word goes, once', async () => {
    const { id } = await add(ben, 'Say why an import failed', { take: true });
    const goals = ben.sync.goals!;
    const back = cut(ben, 'before', /told/);
    goals.say(id, { branch: 'imports', failed: { at: Date.now() - 60_000 } });
    goals.say(id, { passed: { how: 'session', at: Date.now() } });
    await goals.flush();
    expect((await board(chen)).cards[0]?.column).not.toBe('checked');
    back();
    await ben.sync.sync();
    const card = await shows(chen, id, 'checked', 'Ben');
    expect(card).toMatchObject({ branch: 'imports', failed: null, passed: { how: 'session' } });
    // An answer that got lost: the same word again changes nothing.
    const lost = cut(ben, 'after', /told/);
    goals.say(id, { passed: { how: 'session', at: Date.now() } });
    await goals.flush();
    lost();
    await ben.sync.sync();
    const events = (await ben.route<LocalGoalPage>('/goals/get', { id })).events.map(
      ({ parts }) => parts[0],
    );
    expect(events.filter((part) => JSON.stringify(part).includes('passed'))).toHaveLength(1);
  });

  it('a goal that somebody else has by now: nothing more is said of it', async () => {
    const { id } = await add(ben, 'Say why an import failed', { take: true });
    const back = cut(ben, 'before', /told/);
    ben.sync.goals!.say(id, { passed: { how: 'session', at: Date.now() } });
    await act(ben, id, 'free');
    await shows(chen, id, 'take');
    await act(chen, id, 'take');
    back();
    await ben.sync.sync();
    expect(await shows(chen, id, 'work', 'Chen')).toMatchObject({ passed: null });
    expect(ben.memory.db.prepare('SELECT want FROM goal_work').all()).toEqual([{ want: null }]);
  });

  it('a computer that was off hears of everything at its next sync, also what was deleted', async () => {
    const [stays, goes] = [await add(ben, 'Stays'), await add(ben, 'Goes')];
    await shows(chen, goes.id, 'take');
    chen.sync.stop();
    await act(ben, stays.id, 'take');
    await ben.route('/goals/delete', { id: goes.id });
    const again = await acme.computer('chen', acme.accounts.chen.token);
    await until(async () => {
      const { cards } = await board(again);
      return cards.length === 1 && cards[0]!.column === 'work';
    });
  });

  it('somebody else signs in here: they see their own board, not the one before', async () => {
    await add(ben, 'Say why an import failed');
    expect((await board(ben)).cards).toHaveLength(1);
    // As if the memory had been Chen's until now.
    setMeta(ben.memory.db, 'goals.at', {
      account: 'elsewhere|u_x',
      epoch: 'x',
      cursor: 9,
      reads: 'x',
    });
    expect((await board(ben)).cards).toEqual([]);
    await ben.sync.sync();
    expect((await board(ben)).cards).toHaveLength(1);
  });
});

describe('who reads it', () => {
  it('someone comes into the team: the whole board is there. They leave the project: it is gone', async () => {
    const { id } = await add(ben, 'Say why an import failed');
    const eve = await server.person('Eve', 'eve@example.com');
    const theirs = await acme.computer('eve', eve.token);
    expect((await board(theirs)).cards).toEqual([]);
    await server.joinTeam!(acme.team, eve.id);
    await theirs.sync.sync();
    await shows(theirs, id, 'take');
    // Everybody knows that they can be asked now.
    await ben.sync.sync();
    await until(async () =>
      (await board(ben)).places[0]!.people.some(({ name }) => name === 'Eve'),
    );
    await act(ben, id, 'offer', { to: 'Eve' });
    await act(theirs, id, 'take');
    await api(server.base, eve.token, 'DELETE', `projects/${acme.api}/members/${eve.id}`, {}, 3);
    await theirs.sync.sync();
    expect((await board(theirs)).cards.filter((card) => card.id === id)).toEqual([]);
    await shows(ben, id, 'take');
  });

  it('an older server: there is no board, and it is said in a sentence', async () => {
    const old = await standInBackend('Acme', { privateWorkspaces: true });
    old.fake.noGoals = true;
    const team = await twoProjects(join(dir.path, 'old'), old);
    try {
      expect(await board(team.ben)).toMatchObject({ offered: false, cards: [], places: [] });
      expect(await refusal(add(team.ben, 'Say why'))).toBe('This server has no board yet.');
    } finally {
      await team.close();
      await old.close();
    }
  });
});

describe('an agent', () => {
  it('reads the board of a project and proposes a goal, which stays here until its person puts it there', async () => {
    const { id } = await add(ben, 'Say why an import failed');
    await shows(chen, id, 'take');
    const agent = 'claude-code';
    const seen = await chen.route<{ cards: unknown[] }>('/goals/read', {
      project: acme.api,
      agent,
    });
    expect(seen.cards).toMatchObject([
      { n: 1, text: 'Say why an import failed', column: 'take', yours: false },
    ]);
    for (const [route, body] of [
      ['/goals/act', { id, act: 'take' }],
      ['/goals/add', { project: acme.api, text: 'x' }],
      ['/goals/delete', { id }],
      ['/goals/board', {}],
    ] as const)
      expect(await refusal(chen.route(route, { ...body, agent })), route).toMatch(/^Only you /);
    await chen.route('/goals/propose', {
      project: acme.api,
      text: 'Retry failed uploads',
      check: TESTS,
      agent,
    });
    const [one] = (await board(chen)).proposals;
    expect(one).toMatchObject({
      agent,
      place: { name: 'api' },
      body: { text: 'Retry failed uploads', from: 'agent' },
    });
    await ben.sync.sync();
    expect((await board(ben)).cards).toHaveLength(1);
    expect(await refusal(chen.route('/goals/proposal', { id: one!.id, put: true, agent }))).toMatch(
      /^Only you /,
    );
    const made = await chen.route<LocalGoalPage>('/goals/proposal', {
      id: one!.id,
      put: true,
      text: 'Try uploads again',
    });
    expect(made).toMatchObject({ text: 'Try uploads again', from: 'agent', column: 'take' });
    expect((await board(chen)).proposals).toEqual([]);
    await shows(ben, made.id, 'take');
  });

  it('one that says what Chen keeps to themselves goes only when Chen says so, or with other words', async () => {
    acme.keepBack(chen, 'We merge with Initech in March, tell nobody');
    const propose = (text: string) =>
      chen.route('/goals/propose', { project: acme.api, text, why: 'See /home/chen/plan' });
    await propose('Prepare the Initech merge in March');
    await propose('Retry failed uploads');
    const [hers, other] = (await board(chen)).proposals;
    expect([hers!.private, other!.private]).toEqual([true, false]);
    expect(hers!.body.why).toBe('See ~/plan');
    expect(await refusal(chen.route('/goals/proposal', { id: hers!.id, put: true }))).toBe(
      'It says what one of your private notes says, and your team would read it.',
    );
    await ben.sync.sync();
    expect((await board(ben)).cards).toEqual([]);
    const { text } = await chen.route<LocalGoalPage>('/goals/proposal', {
      id: hers!.id,
      put: true,
      text: 'Prepare the release of March',
    });
    expect(text).toBe('Prepare the release of March');
    await propose('Prepare the Initech merge in March');
    const again = (await board(chen)).proposals.find((one) => one.private)!;
    await chen.route('/goals/proposal', { id: again.id, put: true, private: true });
    await shows(ben, again.id, 'take');
  });

  it('one that its person does not want goes, and nobody ever hears of it', async () => {
    await chen.route('/goals/propose', { project: acme.api, text: 'Rewrite it all', agent: 'pi' });
    const [one] = (await board(chen)).proposals;
    await chen.route('/goals/proposal', { id: one!.id });
    expect((await board(chen)).proposals).toEqual([]);
    expect(await refusal(chen.route('/goals/proposal', { id: one!.id, put: true }))).toBe(
      'That goal was decided on already.',
    );
    await ben.sync.sync();
    expect((await board(ben)).cards).toEqual([]);
  });
});

it('words that could be a secret stay here, and home folders are not named', async () => {
  expect(await refusal(add(ben, 'the key is sk-ant-0123456789abcdef'))).toContain('Not sent');
  expect((await add(ben, 'Move /home/ben/notes into docs')).text).toBe('Move ~/notes into docs');
});
