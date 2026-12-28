import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveToken, writeLink } from '@mypi/team';
import { cloudWorld, DAY, ownWorld, type Computer } from '../helpers/still-world.js';

// Two teams have the same repository: Acme's, which Ann shares her notes with, and Globex's. What she said to one is no
// word for the other, whichever way the project comes to it.
describe.skipIf(!!process.env.MYPI_TEST_BACKEND)('two teams with one repository', () => {
  let w: Awaited<ReturnType<typeof cloudWorld>>;
  let cleo: { id: string; token: string };
  let globex: { id: string };
  const old = { created: Date.now() - 30 * DAY };
  beforeEach(async () => {
    w = await cloudWorld({ api: true });
    cleo = await w.server.person('Cleo', 'c@example.com');
    globex = await w.call(cleo.token, 'POST', 'teams', { name: 'Globex' });
  });
  afterEach(() => w.close());
  /** What a team has of a word, in whichever state. */
  const has = (word: string, team: string) =>
    w.server
      .records()
      .filter((r) => w.fake.projects.get(r.project)?.team === team)
      .filter((r) => !r.deleted && JSON.stringify(r).includes(word));
  const theirs = (name = 'api') =>
    w.call(cleo.token, 'POST', 'projects', {
      name,
      remote: `github.com/acme/${name}`,
      team: globex.id,
    });
  /** She shares one by itself, one by the list, writes one there, and one waits still. */
  async function fill(ann: Computer, repo: string) {
    const act = w.note(ann, repo, 'The QUARTZ export is slow', old);
    w.note(ann, repo, 'The QUARTZ parser is a mess', old);
    await w.signIn(ann);
    await w.settle(ann);
    await ann.route('/memory/share', { id: act.id });
    const { print } = await ann.route<{ print: string }>('/team/share/preview', { cwd: repo });
    await ann.route('/team/share', { cwd: repo, print });
    await w.settle(ann);
    w.note(ann, repo, 'The QUARTZ deploy is on Friday');
    await w.settle(ann);
    ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
    w.note(ann, repo, 'The QUARTZ client is angry');
    await ann.sync.sync();
    expect(has('QUARTZ', w.team.id)).toHaveLength(3);
  }
  const alone = (memory: Computer['memory']) =>
    memory.updateSettings({ cloudSyncAll: false } as never);

  it('she is out of the first team’s project: the second gets nothing of it unasked', async () => {
    await w.server.joinTeam!(globex.id, w.a.id);
    const repo = await w.repo('ann/api');
    const ann = await w.computer('ann', w.a.token, alone);
    await w.settle(ann);
    await w.signOut(ann, w.a.token);
    await fill(ann, repo);
    await theirs();
    await w.settle(ann);
    expect(has('QUARTZ', globex.id)).toEqual([]);
    w.fake.projects.get(w.project)!.members.delete(w.a.id);
    await w.settle(ann);
    expect(w.places(ann).join()).toContain('TEAM');
    expect(has('QUARTZ', globex.id)).toEqual([]);
    // What she writes from then on is for them, and the rest is on the list.
    w.note(ann, repo, 'The API listens on port 8080');
    await w.settle(ann);
    expect(has('8080', globex.id)).toHaveLength(1);
    const list = await ann.route<{ groups: { shared: unknown[] } }>('/team/share/preview', {
      cwd: repo,
    });
    expect(list.groups.shared).toHaveLength(5);
  });

  it('she signs in with her other account, which is in the second team', async () => {
    const other = await w.server.person('Ann at Globex', 'ann@globex.example');
    await w.server.joinTeam!(globex.id, other.id);
    await theirs();
    const repo = await w.repo('ann/api');
    const ann = await w.computer('ann', w.a.token, alone);
    await w.settle(ann);
    await w.signOut(ann, w.a.token);
    await fill(ann, repo);
    await w.signOut(ann, w.a.token);
    const [state, config] = [join(ann.root, 'state'), join(ann.root, 'config')];
    await saveToken(config, w.server.base, other.token);
    await writeLink(state, {
      server: w.server.base,
      team: 'MyPi Cloud',
      user: { id: other.id, name: 'Ann at Globex', email: 'ann@globex.example' },
    } as never);
    await ann.route('/team/reload');
    w.still(ann);
    await w.settle(ann);
    expect(w.places(ann).join()).toContain('TEAM');
    expect(has('QUARTZ', globex.id)).toEqual([]);
  });

  it('a project of hers that the first team had is merged into one of the second: the list of the first was not for them', async () => {
    await w.server.joinTeam!(globex.id, w.a.id);
    await theirs('web');
    const [repo, web] = [
      await w.repo('ann/api'),
      await w.repo('ann/web', 'git@github.com:acme/web.git'),
    ];
    const ann = await w.computer('ann', w.a.token, alone);
    w.note(ann, web, 'The site is built with Astro', old);
    await w.settle(ann);
    await w.signOut(ann, w.a.token);
    await fill(ann, repo);
    w.fake.projects.get(w.project)!.members.delete(w.a.id);
    await w.settle(ann);
    await ann.route('/memory/project/change', {
      action: 'merge',
      from: ann.memory.project(repo).id,
      into: ann.memory.project(web).id,
    });
    await w.settle(ann);
    expect(w.texts(ann, web)).toHaveLength(5);
    expect(has('QUARTZ', globex.id)).toEqual([]);
  });

  it('the same team makes its project anew, on a server of its own too: nothing has changed for her notes', async () => {
    await w.close();
    const own = await ownWorld();
    w = own as never;
    const repo = await own.repo('ann/api');
    const ann = await own.computer('ann', own.a.token);
    await own.settle(ann);
    ann.memory.updateSettings({ teamPublishDelay: 10 } as never);
    own.note(ann, repo, 'The parser reads YAML');
    await ann.sync.sync();
    expect(own.teamHas('YAML')).toEqual([]);
    own.fake.projects.delete(own.project);
    const { id } = await own.call<{ id: string }>(own.b.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
    });
    own.fake.addMember(id, own.a.id);
    await own.settle(ann);
    expect(own.teamHas('YAML')).toHaveLength(1);
  });
});
