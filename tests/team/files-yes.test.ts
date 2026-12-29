// 0.36 (STEP4 A5): the yes to names of files. Nothing leaves without it, it is asked for once, and it can be taken back, also
// when the server cannot be reached. And servers that take no names, or no longer.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setMeta } from '@mypi/memory';
import type { FilesState } from '@mypi/team';
import type { BoardView } from '@mypi/shared';
import { standInBackend } from '../helpers/backend.js';
import {
  acme,
  ben,
  calls,
  chen,
  cut,
  dir,
  edit,
  headsUpWorld,
  here,
  hold,
  knows,
  late,
  named,
  ORDERS,
  repos,
  rows,
  settled,
  state,
  yes,
} from '../helpers/heads-up.js';
import { refusal, twoProjects, until } from '../helpers/two-projects.js';

headsUpWorld();

describe('the yes', () => {
  it('without it nothing leaves, nothing is written down, and nothing of others is heard', async () => {
    await yes(chen);
    edit(chen, ORDERS);
    await until(() => named().length === 1);
    calls.length = 0;
    expect(edit(ben, [ORDERS, 'src/ben.ts'])).toBeNull();
    await settled(ben);
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).not.toMatch(/orders|src\/ben/);
    for (const table of ['file_names', 'teammate_files', 'heads_ups'])
      expect(rows(ben, table), table).toEqual([]);
    expect((await ben.route<BoardView>('/goals/board')).headsUp).toEqual([]);
    await settled(chen);
    expect(rows(chen, 'teammate_files')).toEqual([]);
  });

  it('is asked for once: after the first edit there, until they answer', async () => {
    expect((await state(ben)).api).toEqual({
      id: acme.api,
      name: 'api',
      yes: false,
      others: null,
      ask: false,
      waits: false,
    });
    edit(ben, 'src/quiet.ts', { paused: true });
    edit(ben, '../elsewhere.ts');
    expect((await state(ben)).api.ask).toBe(false);
    edit(ben, ORDERS);
    expect((await state(ben)).api.ask).toBe(true);
    expect(ben.emitted.filter(({ type }) => type === 'team.files')).toHaveLength(1);
    expect(await yes(ben, false)).toMatchObject({ yes: false, ask: false });
    edit(ben, ORDERS);
    await settled(ben);
    expect((await state(ben)).api.ask).toBe(false);
    // Nor after the next start.
    ben.sync.stop();
    const again = await acme.computer('ben', acme.accounts.ben.token);
    repos.set(again, repos.get(ben)!);
    edit(again, ORDERS);
    expect((await state(again)).api.ask).toBe(false);
    expect(named()).toEqual([]);
  });

  it('nobody is asked in a project where nobody else is', async () => {
    await here(acme.ann, 'ann-web', 'web');
    expect(edit(acme.ann, ORDERS)).toBeNull();
    const { projects } = await acme.ann.route<FilesState>('/files/state');
    expect(projects).toMatchObject([{ id: acme.web, ask: false }]);
  });

  it('said on one computer it holds on the other, which is not asked', async () => {
    const other = await acme.computer('ben-two', acme.accounts.ben.token);
    await here(other, 'ben-two-api');
    expect(await yes(ben)).toMatchObject({ yes: true, others: 0, ask: false });
    await until(async () => (await state(other)).api.yes);
    await yes(chen);
    await until(async () => (await state(other)).api.others === 1);
    // Taken back there: this one stops too, and does not ask again.
    await yes(other, false);
    await until(async () => !(await state(ben)).api.yes);
    edit(ben, ORDERS);
    await settled(ben);
    expect(named()).toEqual([]);
    expect((await state(ben)).api.ask).toBe(false);
  });

  it('taken back: the names are gone here and there at once, and nothing more goes', async () => {
    await yes(ben);
    await yes(chen);
    edit(ben, ORDERS);
    edit(chen, 'src/chen.ts');
    await knows(chen, ORDERS);
    await knows(ben, 'src/chen.ts');
    edit(ben, 'src/chen.ts');
    expect(await yes(ben, false)).toMatchObject({ yes: false, others: null, waits: false });
    for (const table of ['file_names', 'teammate_files', 'heads_ups'])
      expect(rows(ben, table), table).toEqual([]);
    await knows(chen);
    calls.length = 0;
    edit(ben, ORDERS);
    await settled(ben);
    expect(named()).toEqual([]);
    expect(edit(ben, 'src/chen.ts')).toBeNull();
  });

  it('taken back without the server: nothing goes from here, and it hears of it when it is back', async () => {
    await yes(ben);
    await yes(chen);
    edit(ben, ORDERS);
    await knows(chen, ORDERS);
    const back = cut(ben);
    expect(await yes(ben, false)).toMatchObject({ yes: false, waits: true });
    expect(rows(ben, 'file_names')).toEqual([]);
    back();
    calls.length = 0;
    // Its own list still says yes at this moment. That does not count.
    await ben.sync.files!.pull();
    expect((await state(ben)).api).toMatchObject({ yes: false, waits: true });
    edit(ben, ORDERS);
    await settled(ben);
    expect((await state(ben)).api).toMatchObject({ yes: false, waits: false });
    expect(named()).toEqual([]);
    await knows(chen);
  });

  it('taken back while names are on their way out: they stay', async () => {
    await yes(ben);
    edit(ben, ORDERS);
    // Git is being asked of the name.
    const going = ben.sync.files!.flush();
    await Promise.all([yes(ben, false), going]);
    await settled(ben);
    expect(named()).toEqual([]);
  });

  it('a list of the server from before the no does not bring the yes back', async () => {
    await yes(ben);
    const [first, second] = [hold(/^GET .*\/files$/), hold(/^GET .*\/files$/)];
    const pulled = ben.sync.files!.pull();
    await until(() => late.length === 1);
    await yes(ben, false);
    first();
    await until(() => late.length === 0);
    expect((await state(ben)).api.yes).toBe(false);
    second();
    await pulled;
    expect((await state(ben)).api.yes).toBe(false);
  });

  it('after a start no name goes before the server said that the yes still stands', async () => {
    await yes(ben);
    ben.sync.stop();
    await acme.as('ben', 'PUT', `projects/${acme.api}/files/yes`, { on: false });
    const go = hold(/^GET .*\/files$/);
    await ben.sync.start();
    await until(() => late.length === 0);
    // What this computer remembers says yes, and an agent is faster than the server.
    edit(ben, ORDERS);
    await ben.sync.files!.flush();
    expect(rows(ben, 'file_names')).toEqual([ORDERS]);
    go();
    await ben.sync.ready;
    expect((await state(ben)).api.yes).toBe(false);
    expect(rows(ben, 'file_names')).toEqual([]);
    expect(named()).toEqual([]);
  });

  it('a no while the server is still being told of the yes: the no holds', async () => {
    const go = hold(/^PUT .*\/files\/yes$/);
    const first = yes(ben);
    await until(() => late.length === 0);
    await yes(ben, false);
    go();
    expect(await first).toMatchObject({ yes: false, waits: false });
    await settled(ben);
    expect((await state(ben)).api.yes).toBe(false);
  });

  it('is a person’s: no agent says it, and it needs a project of a team', async () => {
    for (const on of [true, false])
      expect(
        await refusal(ben.route('/files/yes', { project: acme.api, on, agent: 'claude-code' })),
      ).toBe('Only you decide whether names of files go to your team.');
    expect(await refusal(ben.route('/files/yes', { project: acme.api }))).toContain(
      'Say yes or no',
    );
    expect(await refusal(ben.route('/files/yes', { on: true }))).toContain('Say which project');
    expect(await refusal(ben.route('/files/yes', { project: acme.web, on: true }))).toContain(
      'not a project of a team',
    );
    expect((await state(ben)).api.yes).toBe(false);
    // By its folder, as the terminal asks.
    const cwd = repos.get(ben)!;
    expect(await ben.route('/files/yes', { cwd, on: true })).toMatchObject({ id: acme.api });
    expect(await ben.route('/files/state', { cwd })).toMatchObject({ here: acme.api });
  });

  it('somebody else signs in here: nothing of the one before is said, or goes', async () => {
    await yes(ben);
    await yes(chen);
    edit(chen, ORDERS);
    await knows(ben, ORDERS);
    // As if the memory had been somebody else's until now.
    setMeta(ben.memory.db, 'files.at', {
      account: 'elsewhere|u_x',
      yes: [{ project: acme.api, others: 1 }],
      from: null,
      ask: [],
    });
    ben.memory.db
      .prepare('INSERT INTO file_names(project, path, at) VALUES (?, ?, ?)')
      .run(acme.api, 'src/theirs.ts', Date.now());
    expect(edit(ben, ORDERS)).toBeNull();
    // Even when the new one says yes before their first sync.
    await yes(ben);
    await settled(ben);
    expect(JSON.stringify(calls)).not.toContain('src/theirs.ts');
    expect(rows(ben, 'file_names')).toEqual([]);
    expect(edit(ben, ORDERS)).toContain('Heads-up');
  });

  it('who leaves the project takes all of it along', async () => {
    await yes(ben);
    await yes(chen);
    edit(chen, ORDERS);
    await knows(ben, ORDERS);
    await acme.as('ben', 'DELETE', `projects/${acme.api}/members/${chen.id}`, {});
    await settled(chen);
    await knows(ben);
    calls.length = 0;
    expect(edit(chen, ORDERS)).toBeNull();
    await settled(chen);
    expect(named()).toEqual([]);
  });
});

describe('another server', () => {
  const on = async (set: (fake: Awaited<ReturnType<typeof standInBackend>>['fake']) => void) => {
    const other = await standInBackend('Acme', { privateWorkspaces: true });
    set(other.fake);
    const team = await twoProjects(join(dir.path, 'other'), other);
    await here(team.ben, 'other-api');
    return {
      ...team,
      fake: other.fake,
      close: async () => {
        await team.close();
        await other.close();
      },
    };
  };

  it('one that takes no names yet: nothing goes, nobody is asked, and it says from which day', async () => {
    const team = await on((fake) => (fake.noFiles = true));
    try {
      expect(edit(team.ben, ORDERS)).toBeNull();
      await settled(team.ben);
      expect(await team.ben.route<FilesState>('/files/state')).toMatchObject({
        open: false,
        from: '13 January 2027',
        projects: [{ yes: false, ask: false }],
      });
      expect((await team.ben.route<BoardView>('/goals/board')).files).toEqual({
        open: false,
        from: '13 January 2027',
      });
      expect(await refusal(team.ben.route('/files/yes', { project: team.api, on: true }))).toBe(
        'Names of files can go here from 13 January 2027 on. The privacy page says why.',
      );
      expect(JSON.stringify(team.fake.seen)).not.toContain('orders');
      // The day has come.
      team.fake.noFiles = false;
      await team.ben.sync.sync();
      await team.ben.sync.sync();
      edit(team.ben, ORDERS);
      expect(await team.ben.route<FilesState>('/files/state')).toMatchObject({
        open: true,
        from: null,
        projects: [{ ask: true }],
      });
      expect(JSON.stringify(team.fake.seen)).not.toContain('orders');
    } finally {
      await team.close();
    }
  });

  it('an older one: it is never asked, and it is said in a sentence', async () => {
    const team = await on((fake) => (fake.noGoals = true));
    try {
      expect(edit(team.ben, ORDERS)).toBeNull();
      await settled(team.ben);
      expect(await team.ben.route<FilesState>('/files/state')).toMatchObject({
        open: false,
        from: null,
        projects: [{ yes: false, ask: false }],
      });
      expect(await refusal(team.ben.route('/files/yes', { project: team.api, on: true }))).toBe(
        'This server has no board yet.',
      );
      expect(await team.ben.route('/files/yes', { project: team.api, on: false })).toMatchObject({
        yes: false,
        waits: false,
      });
      expect(team.fake.seen.filter(({ path }) => path.includes('files'))).toEqual([]);
    } finally {
      await team.close();
    }
  });

  it('one whose yes was taken back elsewhere: the name is refused there, and is gone here', async () => {
    const team = await on(() => {});
    try {
      await team.ben.route('/files/yes', { project: team.api, on: true });
      // On the dashboard, and the live channel did not say so.
      team.fake.goals.yes.clear();
      edit(team.ben, ORDERS);
      await until(() => !rows(team.ben, 'file_names').length);
      await until(async () => !(await team.ben.route<FilesState>('/files/state')).projects[0]!.yes);
      expect(team.fake.goals.touches.size).toBe(0);
    } finally {
      await team.close();
    }
  });
});
