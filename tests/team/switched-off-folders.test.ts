import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { forgetIdentities } from '@mypi/memory';
import { api } from '../helpers/backend.js';
import { git, gitRepo } from '../helpers/tmp.js';
import {
  annsComputers,
  note,
  notesIn,
  offline,
  session,
  settle,
  told,
  where,
  work,
  type Computer,
} from '../helpers/two-computers.js';

// A folder that was switched off, and is another project since: it became a repository, or got a remote. MyPi gives
// it another name by itself then, and before 0.35.7 that one joined by itself, with all that was in the old one.
let ann: Awaited<ReturnType<typeof annsComputers>>;
beforeEach(async () => {
  ann = await annsComputers();
});
afterEach(() => ann.close());

const BEFORE = 'Written before';
const OFF = 'Written while it was off';
const SINCE = 'Written since';
const SITE = 'github.com/acme/site';
const origin = (at: string, remote: string, how = 'add') =>
  git(at, 'remote', how, 'origin', `git@${remote.replace('/', ':')}.git`);
/** She has worked there, and switched it off. */
async function off(who: Computer, at: string) {
  note(who, at, BEFORE);
  await work(who, at);
  await settle(who);
  expect(ann.words()).toEqual([BEFORE]);
  await who.route('/cloud/off', { cwd: at });
  note(who, at, OFF);
  await settle(who);
  expect(ann.words()).toEqual([]);
}
/** A team that Ben has, with this repository. Ann is in it. */
async function bensTeam(remote = SITE) {
  const ben = await ann.server.person('Ben', 'ben@example.com');
  const call = async (path: string, body: object) =>
    (await api<{ id: string; slug: string }>(ann.server.base, ben.token, 'POST', path, body, 3))
      .body;
  const team = await call('teams', { name: 'Acme' });
  await ann.server.joinTeam!(team.id, ann.ann.id);
  const project = await call('projects', { name: 'site', remote, team: team.id });
  /** What the team has, by who wrote it. */
  const has = () =>
    ann.server
      .records()
      .filter((r) => r.project === project.id && !r.deleted)
      .map((r) => String(r.data.text ?? r.kind))
      .sort();
  return { ben, team, project: project.id, has };
}

const CHANGES: [
  string,
  (desk: Computer) => Promise<{ at: string; change: () => Promise<string> }>,
][] = [
  [
    'a folder that becomes a repository',
    async (desk) => {
      const at = ann.folder('desk', 'site');
      await off(desk, at);
      return { at, change: async () => gitRepo(at, { 'a.txt': 'a' }) };
    },
  ],
  [
    'a folder that becomes a repository with a remote',
    async (desk) => {
      const at = ann.folder('desk', 'site');
      await off(desk, at);
      return {
        at,
        change: async () => {
          await gitRepo(at, { 'a.txt': 'a' });
          origin(at, SITE);
          return at;
        },
      };
    },
  ],
  [
    'a repository that gets a remote',
    async (desk) => {
      const at = await ann.repository(null, 'desk', 'site');
      await off(desk, at);
      return { at, change: () => Promise.resolve((origin(at, SITE), at)) };
    },
  ],
  [
    'a repository whose remote changes',
    async (desk) => {
      const at = await ann.repository('github.com/ann/site', 'desk', 'site');
      await off(desk, at);
      return { at, change: () => Promise.resolve((origin(at, SITE, 'set-url'), at)) };
    },
  ],
  [
    'a repository whose first commit is amended',
    async (desk) => {
      const at = await ann.repository(null, 'desk', 'site');
      await off(desk, at);
      const amend = () => (git(at, 'commit', '-q', '--amend', '-m', 'better words'), at);
      return { at, change: () => Promise.resolve(amend()) };
    },
  ],
  [
    'a repository whose .git is made anew',
    async (desk) => {
      const at = await ann.repository(null, 'desk', 'site');
      await off(desk, at);
      const anew = () => {
        rmSync(join(at, '.git'), { recursive: true });
        return gitRepo(at, { 'b.txt': 'b' });
      };
      return { at, change: anew };
    },
  ],
  [
    'a folder whose parent becomes a repository',
    async (desk) => {
      const at = ann.folder('desk', 'client', 'site');
      await off(desk, at);
      return { at, change: async () => (await gitRepo(join(at, '..'), { 'b.txt': 'b' }), at) };
    },
  ],
  [
    'a folder that never synced, whose disk moves',
    async (desk) => {
      const at = ann.folder('desk', 'disk1', 'work', 'client', 'site');
      desk.memory.project(at);
      await desk.route('/cloud/off', { cwd: at });
      note(desk, at, OFF);
      const move = () => {
        renameSync(ann.at('desk', 'disk1'), ann.at('desk', 'disk2'));
        return ann.at('desk', 'disk2', 'work', 'client', 'site');
      };
      return { at, change: () => Promise.resolve(move()) };
    },
  ],
  [
    'the first of two copies that gets a remote, when she worked in the second one last',
    async (desk) => {
      const at = await ann.repository(null, 'desk', 'one', 'site');
      await off(desk, at);
      const second = ann.clone(at, null, 'desk', 'two', 'site');
      await work(desk, second);
      await settle(desk);
      return { at, change: () => Promise.resolve((origin(at, SITE), at)) };
    },
  ],
];

describe('stays off', () => {
  it.each(CHANGES)('%s', async (_, start) => {
    const desk = await ann.computer('desk');
    const { change } = await start(desk);
    const at = await change();
    for (let i = 0; i < 2; i++) {
      await work(desk, at);
      await settle(desk);
    }
    note(desk, at, SINCE);
    session(desk, at, 'Went on there');
    await work(desk, at);
    await settle(desk);
    expect(ann.words()).toEqual([]);
    expect(ann.words('summary')).toEqual([]);
    expect(notesIn(desk, at)).toContain(SINCE);
    expect(await where(desk, at)).toMatchObject({ synced: null, off: true, why: 'switched off' });
    // She hears it once, with the way back. That one brings all of it.
    expect(told(desk)).toEqual([expect.stringContaining('does not sync: you switched it off')]);
    const mine = notesIn(desk, at);
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk);
    expect(ann.words()).toEqual(mine);
    expect(await where(desk, at)).toMatchObject({ off: false, why: null, personal: true });
    await work(desk, at);
    await settle(desk);
    expect(ann.words()).toEqual(mine);
  });

  it('under its new name on her other computer too', async () => {
    const desk = await ann.computer('desk');
    const at = ann.folder('desk', 'site');
    await off(desk, at);
    await gitRepo(at, { 'a.txt': 'a' });
    origin(at, SITE);
    await work(desk, at);
    await settle(desk);
    const lap = await ann.computer('lap');
    const copy = ann.clone(at, SITE, 'lap', 'site');
    note(lap, copy, 'Written at the laptop');
    await work(lap, copy);
    await settle(lap, desk);
    expect(ann.words()).toEqual([]);
    expect(told(lap)).toEqual([expect.stringContaining('site does not sync')]);
  });

  it('when she said so without a network, and the folder became a repository before that was back', async () => {
    const desk = await ann.computer('desk');
    const at = ann.folder('desk', 'site');
    note(desk, at, BEFORE);
    await work(desk, at);
    await settle(desk);
    expect(ann.words()).toEqual([BEFORE]);
    const real = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new TypeError('no network'))) as typeof fetch;
    try {
      const said = await desk.route<{ later?: boolean }>('/cloud/off', { cwd: at });
      expect(said.later).toBe(true);
      git(at, 'init', '-q');
      git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
      forgetIdentities();
      note(desk, at, OFF);
      await work(desk, at).catch(() => {});
    } finally {
      globalThis.fetch = real;
    }
    await settle(desk);
    expect(ann.words()).toEqual([]);
    expect(await where(desk, at)).toMatchObject({ synced: null, off: true });
    // And on again, all of it.
    await desk.route('/cloud/on', { cwd: at });
    await settle(desk);
    expect(ann.words()).toEqual([BEFORE, OFF]);
  });

  it('in a clone with another address, when she had said so without a network', async () => {
    const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
    const at = await ann.repository(SITE, 'desk', 'site');
    note(desk, at, BEFORE);
    await work(desk, at);
    await settle(desk);
    const online = offline(desk);
    expect(await desk.route('/cloud/off', { cwd: at })).toMatchObject({ later: true });
    online();
    await settle(desk, lap);
    // It has the same first commit, and its person hears why it does not sync.
    const copy = ann.clone(at, 'github.com/acme/moved', 'lap', 'moved');
    note(lap, copy, 'Written at the laptop');
    await work(lap, copy);
    await settle(lap, desk);
    expect(ann.words()).toEqual([]);
    expect(await where(lap, copy)).toMatchObject({ off: true, synced: null });
    expect(told(lap)).toEqual([expect.stringContaining('moved does not sync')]);
  });

  it('when she pushed the repository, and cloned it before the desk could see that', async () => {
    const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
    const at = await ann.repository(null, 'desk', 'site');
    await off(desk, at);
    const copy = ann.clone(at, SITE, 'lap', 'site');
    note(lap, copy, 'Written at the laptop');
    await work(lap, copy);
    await settle(lap, desk);
    expect(ann.words()).toEqual([]);
    // The desk's folder gets the address: still nothing of it goes, and the laptop turns it on for both.
    origin(at, SITE);
    await work(desk, at);
    await settle(desk, lap);
    expect(ann.words()).toEqual([]);
    await lap.route('/cloud/on', { cwd: copy });
    await settle(lap, desk, lap);
    expect(ann.words()).toEqual(['Written at the laptop', BEFORE, OFF].sort());
  });
});

describe('a team has the repository that it becomes', () => {
  it.each(['a repository with that address now', 'the same repository, and the team got it'])(
    'she sees what the team has, and nothing of hers goes (%s)',
    async (way) => {
      const desk = await ann.computer('desk');
      const becomes = way.startsWith('a repository');
      const at = becomes ? ann.folder('desk', 'site') : await ann.repository(SITE, 'desk', 'site');
      await off(desk, at);
      const kept = note(desk, at, 'The client pays late');
      await desk.route('/memory/private', { id: kept.id });
      session(desk, at, 'Moved the site to the new host');
      const { ben, project, has } = await bensTeam();
      await api(
        ann.server.base,
        ben.token,
        'POST',
        'push',
        {
          ops: [
            {
              opId: 'op-of-ben-1',
              kind: 'note',
              uid: 'n-of-ben',
              project,
              patch: {
                text: 'Staging runs on port 4310',
                type: 'fact',
                status: 'active',
                learned: 1,
                source: 'manual',
              },
            },
          ],
        },
        3,
      );
      await settle(desk);
      if (becomes) {
        await gitRepo(at, { 'a.txt': 'a' });
        origin(at, SITE);
      }
      for (let i = 0; i < 2; i++) {
        await work(desk, at);
        await settle(desk);
      }
      expect(notesIn(desk, at)).toEqual(
        ['Staging runs on port 4310', 'The client pays late', BEFORE, OFF].sort(),
      );
      // Not to the team, and not to her own project on the server either.
      expect(ann.words()).toEqual(['Staging runs on port 4310']);
      expect(ann.words('summary')).toEqual([]);
      // What she writes from now on is for the team, as in any project of it.
      note(desk, at, SINCE);
      await settle(desk);
      expect(has()).toEqual(['Staging runs on port 4310', SINCE]);
      // The others when she shares them, after the list. The one she keeps is not on it.
      const { groups } = await desk.route<{ groups: { shared: { text: string }[] } }>(
        '/team/share/preview',
        { cwd: at },
      );
      expect(groups.shared.map((n) => n.text)).toEqual(expect.arrayContaining([BEFORE, OFF]));
      expect(JSON.stringify(groups.shared)).not.toContain('pays late');
      await desk.route('/team/share', { cwd: at });
      await settle(desk);
      expect(has()).toEqual(['Staging runs on port 4310', SINCE, BEFORE, OFF].sort());
      expect(ann.words()).not.toContain('The client pays late');
    },
  );

  it('there everything is as in any project of it, and when the team has it no more, it is off again', async () => {
    const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
    const at = await ann.repository(SITE, 'desk', 'site');
    await off(desk, at);
    const { ben, project } = await bensTeam();
    await settle(desk, lap);
    expect(await where(desk, at)).toMatchObject({ personal: false, off: false });
    // A note she keeps from the team, and what a session did: they reach her other computer.
    await work(desk, at);
    const kept = note(desk, at, 'Ben wants to leave the client');
    await desk.route('/memory/private', { id: kept.id });
    session(desk, at, 'Talked to the client');
    await settle(desk, lap);
    expect(ann.words()).toEqual(['Ben wants to leave the client']);
    expect(ann.words('summary')).toEqual(['Talked to the client']);
    expect(notesIn(lap, ann.clone(at, SITE, 'lap', 'site'))).toContain(
      'Ben wants to leave the client',
    );
    // Another look at the server changes nothing of that.
    await settle(desk, lap);
    expect(ann.words()).toEqual(['Ben wants to leave the client']);

    await api(ann.server.base, ben.token, 'DELETE', `projects/${project}`, {}, 3);
    await settle(desk, lap);
    note(desk, at, 'Written when the team had it no more');
    await work(desk, at);
    await settle(desk, lap);
    // The server has nothing of it any more: neither from the time after, nor what her own project got meanwhile.
    expect(ann.words()).toEqual([]);
    expect(ann.words('summary')).toEqual([]);
    expect(await where(desk, at)).toMatchObject({ synced: null, off: true });
    // On her computers it is all there.
    for (const who of [desk, lap])
      expect(who.memory.items.list({ limit: 50 }).map((n) => n.text)).toContain(
        'Ben wants to leave the client',
      );
  });
});

describe('what syncs is never switched off because it looks like something that is', () => {
  it('a repository, by a copy of it without its address', async () => {
    const desk = await ann.computer('desk');
    const at = await ann.repository(SITE, 'desk', 'site');
    note(desk, at, BEFORE);
    await work(desk, at);
    await settle(desk);
    const copy = ann.clone(at, null, 'desk', 'trial', 'site');
    git(copy, 'remote', 'remove', 'origin');
    note(desk, copy, 'A trial');
    await work(desk, copy);
    await settle(desk);
    await desk.route('/cloud/off', { cwd: copy });
    for (const folder of [at, copy]) {
      await work(desk, folder);
      await settle(desk);
    }
    expect(ann.words()).toEqual([BEFORE]);
    expect(await where(desk, at)).toMatchObject({ off: false, personal: true });
    expect(await where(desk, copy)).toMatchObject({ off: true, synced: null });
  });

  it('a project of her other computer, by the folder where another one was', async () => {
    const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
    const blog = await ann.repository('github.com/ann/blog', 'lap', 'blog');
    note(lap, blog, 'The blog is built with Astro');
    await work(lap, blog);
    const at = await ann.repository(null, 'desk', 'work');
    note(desk, at, BEFORE);
    await work(desk, at);
    await settle(lap, desk);
    await desk.route('/cloud/off', { cwd: at });
    note(desk, at, OFF);
    // That folder goes, and the blog is cloned into one of the same name.
    rmSync(at, { recursive: true });
    ann.clone(blog, 'github.com/ann/blog', 'desk', 'work');
    await work(desk, at);
    note(desk, at, 'The blog has a new post');
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual(['The blog has a new post', 'The blog is built with Astro']);
    expect(told(lap)).toEqual([]);
  });

  it('nor does what was off go with it, until she says `cloud on`', async () => {
    const [desk, lap] = [await ann.computer('desk'), await ann.computer('lap')];
    const at = await ann.repository(null, 'desk', 'site');
    await off(desk, at);
    // On the laptop the same address is a project of its own, with another history.
    const there = await ann.repository(SITE, 'lap', 'elsewhere');
    note(lap, there, 'The site needs Node 24');
    await work(lap, there);
    await settle(lap, desk);
    origin(at, SITE);
    for (let i = 0; i < 2; i++) {
      await work(desk, at);
      await settle(desk, lap);
    }
    expect(ann.words()).toEqual(['The site needs Node 24']);
    // It syncs in that folder now. She has her notes there, reads that they stay on this computer, and how they go too.
    expect(await where(desk, at)).toMatchObject({ off: false, personal: true });
    expect(notesIn(desk, at)).toEqual(['The site needs Node 24', BEFORE, OFF].sort());
    expect(told(desk)).toEqual([expect.stringContaining('What was written here while it was off')]);
    note(desk, at, 'Written since it syncs');
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual(['The site needs Node 24', 'Written since it syncs']);
    expect((await desk.route<{ added: string[] }>('/cloud/on', { cwd: at })).added).toHaveLength(1);
    await settle(desk, lap, desk);
    expect(ann.words()).toEqual(
      ['The site needs Node 24', 'Written since it syncs', BEFORE, OFF].sort(),
    );
    // That was her word: it goes on syncing.
    await work(desk, at);
    await settle(desk, lap, desk);
    expect(await where(desk, at)).toMatchObject({ off: false, personal: true });
    expect(ann.words()).toHaveLength(4);
  });
});

it('it is off for whoever signs in on this computer', async () => {
  const desk = await ann.computer('desk');
  const at = await ann.repository(SITE, 'desk', 'site');
  await off(desk, at);
  ann.stop(desk);
  const other = await ann.server.person('Ann', 'ann@work.example.com');
  const again = await ann.computer('desk', undefined, other.token);
  await work(again, at);
  await settle(again);
  await work(again, at);
  await settle(again);
  expect(ann.words()).toEqual([]);
  expect(await where(again, at)).toMatchObject({ synced: null, off: true });
});
