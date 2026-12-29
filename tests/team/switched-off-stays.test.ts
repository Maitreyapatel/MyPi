import { TeamError } from '@mypi/team';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git, gitRepo } from '../helpers/tmp.js';
import {
  annsComputers,
  note,
  notesIn,
  session,
  settle,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// After `mypi cloud off` the server has nothing of the project (0.35.8), and gets nothing of it: whatever the folder is,
// whatever becomes of it, and whatever was on its way.
let ann: Awaited<ReturnType<typeof annsComputers>>;
beforeEach(async () => {
  ann = await annsComputers();
});
afterEach(() => ann.close());

const SITE = 'github.com/acme/site';
const NEW = 'github.com/acme/website';
const BEFORE = 'Written before';
const KEPT = 'The client pays late';
const origin = (at: string, remote: string, how = 'add') =>
  git(at, 'remote', how, 'origin', `git@${remote.replace('/', ':')}.git`);
const keep = async (who: Computer, at: string) =>
  who.route('/memory/private', { id: note(who, at, KEPT).id });
const there = () => [ann.words(), ann.words('summary')];
const NOTHING = [[], []];

describe('a note that she keeps, of a project that never synced itself', () => {
  it.each(['a repository without a commit', 'a plain folder, with sync turned off'])(
    '%s: it is gone from the server, too',
    async (what) => {
      const desk = await ann.computer('desk');
      if (what.startsWith('a plain')) desk.memory.updateSettings({ cloudSyncAll: false } as never);
      const at = ann.folder('desk', 'novel');
      if (what.startsWith('a repository')) git(at, 'init', '-q');
      await keep(desk, at);
      await work(desk, at);
      await settle(desk);
      expect(ann.words()).toEqual([KEPT]);
      await desk.route('/cloud/off', { cwd: at });
      await settle(desk);
      expect(there()).toEqual(NOTHING);
      expect(await where(desk, at)).toMatchObject({ off: true });
      expect(notesIn(desk, at)).toEqual([KEPT]);
    },
  );
});

describe('another address, and a note that she keeps there', () => {
  it.each(['without a network, before she works there again', 'with sync turned off'])(
    '%s: nothing goes',
    async (how) => {
      const desk = await ann.computer('desk');
      const at = await ann.repository(SITE, 'desk', 'site');
      note(desk, at, BEFORE);
      await work(desk, at);
      await settle(desk);
      await desk.route('/cloud/off', { cwd: at });
      await settle(desk);
      const server = desk.sync.api!;
      const { request } = server;
      if (how.startsWith('with sync')) desk.memory.updateSettings({ cloudSyncAll: false } as never);
      else {
        server.request = (() => Promise.reject(new TeamError(0, 'offline'))) as never;
        await desk.sync.sync().catch(() => {});
        expect(desk.sync.state).toBe('offline');
      }
      origin(at, NEW, 'set-url');
      await work(desk, at);
      await keep(desk, at);
      server.request = request;
      await settle(desk);
      expect(there()).toEqual(NOTHING);
    },
  );
});

describe('she says "off" while the project joins', () => {
  it.each(['answers', 'does not answer'])('and the server %s that call', async (how) => {
    const desk = await ann.computer('desk');
    const at = await ann.repository(SITE, 'desk', 'site');
    const server = desk.sync.api!;
    const { post } = server;
    let [made, arrives] = [() => {}, () => {}];
    const joining = new Promise<void>((done) => (made = done));
    const answer = new Promise<void>((done) => (arrives = done));
    const joined = new Promise<void>((done) => {
      server.post = (async (path: string, body: unknown) => {
        if (path === 'switches' && how !== 'answers') throw new TeamError(0, 'offline');
        const said = await post(path, body);
        if (path === 'projects') {
          made();
          await answer;
          setTimeout(done, 50);
        }
        return said;
      }) as typeof post;
    });
    note(desk, at, BEFORE);
    await work(desk, at);
    await joining;
    await desk.route('/cloud/off', { cwd: at });
    arrives();
    await joined;
    server.post = post;
    await settle(desk);
    expect(await where(desk, at)).toMatchObject({ off: true, synced: null });
    expect(there()).toEqual(NOTHING);
  });
});

it('a folder that is off becomes a repository that was off and on again: what is of the folder stays here', async () => {
  const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
  const site = await ann.repository(SITE, 'lap', 'site');
  note(lap, site, 'The site needs Node 24');
  await work(lap, site);
  await settle(lap);
  await lap.route('/cloud/off', { cwd: site });
  await lap.route('/cloud/on', { cwd: site });
  await settle(lap, desk);
  // `mypi cloud off` of an older MyPi deletes the project, and says nothing of it.
  await desk.sync.api!.request('DELETE', `projects/${lap.sync.projects()[0]!.id}`);
  ann.stop(lap);
  await settle(desk);
  const at = ann.folder('desk', 'diary');
  note(desk, at, BEFORE);
  session(desk, at, 'A session in the diary');
  await work(desk, at);
  await settle(desk);
  await desk.route('/cloud/off', { cwd: at });
  await settle(desk);
  await gitRepo(at, { 'a.txt': 'a' });
  origin(at, SITE);
  await work(desk, at);
  await settle(desk);
  expect(there()).toEqual(NOTHING);
});
