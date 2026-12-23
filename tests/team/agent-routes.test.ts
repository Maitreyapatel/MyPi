// 0.35 (STEP3 A1): the routes of Your MyPi, as the pages and `mypi team agent` call them: the page,
// each team's switch, a project's rule, and "who gets more" with its preview.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addEpisode, getMeta, setMeta } from '@mypi/memory';
import type { MyPiView } from '@mypi/shared';
import {
  allowed,
  pageOf,
  pageText,
  rulesFor,
  stamp,
  useOf,
  type AllowAnswer,
  type UseAnswer,
} from '@mypi/team';
import { api, standInBackend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { tempDir } from '../helpers/tmp.js';

const WEB = 'github.com/acme/web';
const NOTES = 'github.com/ann/notes';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: Awaited<ReturnType<typeof teamPerson>>;
let token: string;
let acme: string;
let ben: string;
const join = async (name: string, email: string) => {
  const person = await server.person(name, email);
  server.fake.joinTeam(acme, person.id);
  return person.id;
};
const project = (name: string, remote: string, team?: string) =>
  api(server.base, token, 'POST', 'projects', { name, remote, ...(team ? { team } : {}) }, 3);
/** The words of a refusal, and what to do about it. */
const refusal = async (path: string, body: Record<string, unknown>) => {
  try {
    await ann.route(path, body);
  } catch (error) {
    return `${(error as Error).message} ${(error as { fix?: string }).fix ?? ''}`.trim();
  }
  return 'it was taken';
};
const kept = (text: string, remote = WEB) => {
  const row = ann.memory.db
    .prepare('SELECT project FROM team_projects WHERE remote = ?')
    .get(remote) as { project: string };
  const item = ann.memory.items.add(
    { kind: 'project', type: 'fact', project: row.project, text, source: 'user' },
    'user',
  );
  return ann.memory.items.update(item.id, { share: 'private', privateTo: 'me' }, 'private', 'user');
};

beforeEach(async () => {
  dir = await tempDir();
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = await server.person('Ann', 'ann@example.com');
  token = person.token;
  acme = server.fake.addTeam(person.id, 'Acme').id;
  ben = await join('Ben Ode', 'ben@example.com');
  await project('web', WEB, acme);
  await project('notes', NOTES);
  ann = await teamPerson(dir.path, server.base, 'ann', token, dir.path);
});
afterEach(async () => {
  ann.sync.stop();
  ann.memory.close();
  await server.close();
  await dir.cleanup();
});

describe('Your MyPi', () => {
  it('shows the page, each team with its switch, projects and people, and your own projects', async () => {
    const view = await ann.route<MyPiView>('/team/agent');
    expect(view).toEqual({
      page: null,
      synced: true,
      stamp: 0,
      unsent: null,
      teams: [
        {
          id: acme,
          name: 'Acme',
          slug: 'acme',
          on: false,
          answers: true,
          code: true,
          work: true,
          projects: [
            { key: `handbook:${acme}`, name: 'Acme handbook', use: 'people', chosen: false },
            { key: WEB, name: 'web', use: 'people', chosen: false },
          ],
          allow: [],
          people: [{ id: ben, name: 'Ben Ode' }],
        },
      ],
      own: [{ key: NOTES, name: 'notes', use: 'ask', chosen: false }],
    });
    expect(await ann.route('/team/agent', { team: 'acme' })).toEqual(view);
    expect(await refusal('/team/agent', { team: 'beta' })).toBe(
      'You are not in a team called beta. Your teams: acme.',
    );
  });

  it('knows your teams and their people while the server is out of reach', async () => {
    await ann.route('/team/agent');
    ann.sync.stop();
    ann.sync.workspaces = [];
    ann.sync.state = 'offline';
    const view = await ann.route<MyPiView>('/team/agent');
    expect(view.teams).toMatchObject([
      { id: acme, name: 'Acme', people: [{ id: ben, name: 'Ben Ode' }] },
    ]);
    // It can be turned off here all the same.
    expect(await ann.route('/team/agent/switch', { on: false })).toMatchObject({ on: false });
  });

  it('a teammate who shares no project with you is not taken for one by a hand-off', async () => {
    const chen = await server.person('Chen', 'chen@example.com');
    server.fake.teams.get(acme)!.members.set(chen.id, 'member');
    const later = await teamPerson(dir.path, server.base, 'ann2', token, dir.path);
    try {
      const view = await later.route<MyPiView>('/team/agent');
      expect(view.teams[0]!.people.map((p) => p.name)).toEqual(['Ben Ode', 'Chen']);
      expect(later.memory.db.prepare("SELECT 1 FROM team_users WHERE name = 'Chen'").all()).toEqual(
        [],
      );
    } finally {
      later.sync.stop();
      later.memory.close();
    }
  });
});

describe('your page', () => {
  it('is kept as you see it, and an empty one is none', async () => {
    const saved = await ann.route<{ page: { text: string }; stamp: number }>('/team/agent/page', {
      text: '\r\nI own\r\n\t- the web app\u200b 👍️  \n\nNow\u0007\n\n',
    });
    expect(saved.page.text).toBe('I own\n\t- the web app 👍️\n\nNow');
    expect(saved.stamp).toBe(stamp(ann.sync));
    expect(pageOf(ann.sync)?.text).toBe(saved.page.text);
    expect(await ann.route('/team/agent/page', { text: ' \n ' })).toMatchObject({ page: null });
    expect(pageOf(ann.sync)).toBeNull();
  });

  it('refuses a secret and names its line, too much text, and a call from an agent', async () => {
    const secret = ['sk', 'ant', 'abcdefgh12345678'].join('-');
    await ann.route('/team/agent/page', { text: 'I own the web app.' });
    expect(await refusal('/team/agent/page', { text: `I own\n- web\n- its key ${secret}` })).toBe(
      'Not saved: line 3 seems to contain an API key or token. Take it out, then save again.',
    );
    // One that starts on a line and ends on the next: the line where it is whole.
    expect(
      await refusal('/team/agent/page', { text: 'Now\npassword =\nhunter2hunter2\nDone' }),
    ).toBe(
      'Not saved: line 3 seems to contain a password or secret. Take it out, then save again.',
    );
    expect(await refusal('/team/agent/page', { text: 'x'.repeat(4001) })).toBe(
      'Your page has 4,001 characters. It can have 4,000. Shorten it, then save again.',
    );
    expect(await refusal('/team/agent/page', { text: '"'.repeat(4000) })).toContain('too large');
    expect(await refusal('/team/agent/page', {})).toBe('Missing "text".');
    for (const [path, body] of [
      ['/team/agent/page', { text: 'Mine now.' }],
      ['/team/agent/switch', { on: true }],
      ['/team/agent/use', { project: 'web', use: 'team' }],
      ['/team/agent/allow', { person: ben, project: 'web' }],
      ['/team/agent/allow', { person: ben, project: 'web', preview: true }],
      ['/team/agent/disallow', { person: ben, project: 'web' }],
    ] as const)
      for (const agent of ['claude-code', 'codex', ''])
        expect(await refusal(path, { ...body, agent }), `${path} ${agent}`).toContain('Only you');
    // Nothing of it was changed.
    expect(pageOf(ann.sync)?.text).toBe('I own the web app.');
    expect(rulesFor(ann.sync, acme)).toMatchObject({ on: false, allow: [] });
  });

  it('a refusal never repeats the secret', () => {
    const secret = ['ghp', 'abcdefghij0123456789'].join('_');
    expect(() => pageText(`Use ${secret}`)).toThrow('line 1');
    expect(() => pageText(`Use ${secret}`)).not.toThrow(secret);
  });
});

describe('the switch of a team', () => {
  it('turns on with the three ticks as they start, and changes only what is given', async () => {
    expect(await ann.route('/team/agent/switch', { on: true })).toEqual({
      id: acme,
      name: 'Acme',
      slug: 'acme',
      on: true,
      answers: true,
      code: true,
      work: true,
    });
    await ann.route('/team/agent/switch', { team: 'Acme', code: false });
    expect(rulesFor(ann.sync, acme)).toMatchObject({ on: true, code: false, work: true });
    await ann.route('/team/agent/switch', { on: false });
    expect(rulesFor(ann.sync, acme)).toMatchObject({ on: false, code: false, work: true });
    expect(await refusal('/team/agent/switch', { on: 'yes' })).toBe('"on" is true or false.');
  });

  it('asks which team when there are two', async () => {
    const { id } = server.fake.addTeam(ann.id, 'Beta');
    await ann.sync.sync();
    expect(await refusal('/team/agent/switch', { on: true })).toBe(
      'Which team? Add --team NAME. Your teams: acme, beta.',
    );
    await ann.route('/team/agent/switch', { on: true, team: 'beta' });
    expect(rulesFor(ann.sync, id).on).toBe(true);
    expect(rulesFor(ann.sync, acme).on).toBe(false);
    // Both teams' people are known once the server is out of reach.
    server.fake.joinTeam(id, ben);
    const people = (view: MyPiView) => view.teams.map((t) => [t.name, t.people.length]);
    await ann.route('/team/agent');
    expect(Object.keys(getMeta<object>(ann.memory.db, 'agent.people') ?? {}).sort()).toEqual(
      [acme, id].sort(),
    );
    ann.sync.state = 'offline';
    expect(people(await ann.route<MyPiView>('/team/agent'))).toEqual([
      ['Acme', 1],
      ['Beta', 1],
    ]);
  });
});

describe('who gets an answer from a project', () => {
  it('is found by its name, its address or the end of it', async () => {
    for (const [name, use] of [
      ['web', 'team'],
      ['acme/web', 'ask'],
      [WEB, 'never'],
      ['WEB', 'people'],
    ]) {
      const answer = await ann.route<UseAnswer>('/team/agent/use', { project: name, use });
      expect(answer).toEqual({ project: { key: WEB, name: 'web', use, chosen: true }, still: [] });
      expect(useOf(ann.sync, WEB)).toBe(use);
    }
    await project('web', 'github.com/ann/web');
    await ann.sync.sync();
    expect(await refusal('/team/agent/use', { project: 'web', use: 'ask' })).toContain(
      'More than one project is called web. Use its address instead:',
    );
    expect(await refusal('/team/agent/use', { project: 'shop', use: 'ask' })).toContain(
      'No project called shop syncs from this computer.',
    );
    expect(await refusal('/team/agent/use', { project: 'me:', use: 'team' })).toContain(
      'No project called me:',
    );
    expect(await refusal('/team/agent/use', { project: WEB, use: 'friends' })).toBe(
      'Choose people, team, ask or never.',
    );
  });

  it('a project of your private workspace is never opened to a team it may join later', async () => {
    for (const use of ['people', 'team'])
      expect(await refusal('/team/agent/use', { project: 'notes', use })).toContain(
        'notes is in your private workspace, so no team has it.',
      );
    await ann.route('/team/agent/use', { project: 'notes', use: 'never' });
    expect(useOf(ann.sync, NOTES)).toBe('never');
    await ann.route('/team/agent/use', { project: 'notes', use: 'ask' });
    // Moved into the team, it still asks first.
    const row = server.fake.projects.get(ann.sync.projects().find((p) => p.remote === NOTES)!.id)!;
    Object.assign(row, { team: acme, personal: false });
    await ann.sync.sync();
    expect(useOf(ann.sync, NOTES)).toBe('ask');
  });

  it('a rule of a project that left its team asks first, whatever it said', async () => {
    await ann.route('/team/agent/use', { project: 'web', use: 'team' });
    const row = server.fake.projects.get(ann.sync.projects().find((p) => p.remote === WEB)!.id)!;
    Object.assign(row, { team: 't_own', personal: true });
    await ann.sync.sync();
    expect(useOf(ann.sync, WEB)).toBe('ask');
  });
});

describe('who gets more', () => {
  it('shows what it opens and changes nothing; then opens it', async () => {
    const note = kept('The invoice total is rounded twice');
    kept('A plan of my own', NOTES);
    addEpisode(ann.memory.db, {
      project: note.project,
      session: 'pi:s1',
      source: 'extract',
      goal: 'Fix the header',
      summary: 'Moved it.',
      ended: 5,
    });
    ann.memory.items.add(
      { kind: 'profile', type: 'preference', project: null, text: 'Prefers tea', source: 'user' },
      'user',
    );
    const before = stamp(ann.sync);
    const look = await ann.route<AllowAnswer>('/team/agent/allow', {
      person: 'ben',
      project: 'web',
      preview: true,
    });
    expect(look).toMatchObject({
      saved: false,
      use: 'people',
      team: 'Acme',
      on: false,
      rule: { person: ben, name: 'Ben Ode', project: WEB, notes: true, about: false, holds: true },
      opens: {
        notes: [{ id: note.id, text: 'The invoice total is rounded twice' }],
        summaries: [{ goal: 'Fix the header', at: 5 }],
        about: [],
      },
    });
    expect(allowed(ann.sync)).toEqual([]);
    expect(stamp(ann.sync)).toBe(before);
    const done = await ann.route<AllowAnswer>('/team/agent/allow', {
      person: ben,
      project: WEB,
      about: true,
    });
    expect(done).toMatchObject({ saved: true, opens: { about: [{ text: 'Prefers tea' }] } });
    expect(allowed(ann.sync)).toMatchObject([{ team: acme, person: ben, about: true }]);
    // The same rule again replaces it: still one.
    await ann.route('/team/agent/allow', { person: ben, project: WEB });
    expect(allowed(ann.sync)).toMatchObject([{ person: ben, about: false }]);
    const view = await ann.route<MyPiView>('/team/agent');
    expect(view.teams[0]!.allow).toMatchObject([
      { person: ben, name: 'Ben Ode', projectName: 'web', holds: true },
    ]);
  });

  it('two people with one name: says so, with the ids to choose from', async () => {
    const other = await join('Ben Ash', 'ash@example.com');
    const twin = await join('Ben Ode', 'ode@example.com');
    const said = await refusal('/team/agent/allow', { person: 'Ben Ode', project: 'web' });
    expect(said).toContain('More than one person in Acme is called Ben Ode. Use an id instead:');
    for (const id of [ben, twin]) expect(said).toContain(`${id} (Ben Ode)`);
    expect(said).not.toContain(other);
    expect(await refusal('/team/agent/allow', { person: 'Ben', project: 'web' })).toContain(
      `${other} (Ben Ash)`,
    );
    expect(await refusal('/team/agent/allow', { person: 'Dara', project: 'web' })).toBe(
      'Nobody in Acme is called Dara. Its people: Ben Ash, Ben Ode, Ben Ode.',
    );
    await ann.route('/team/agent/allow', { person: twin, project: 'web' });
    expect(allowed(ann.sync)).toMatchObject([{ person: twin }]);
    // Yourself is nobody to open your own notes to.
    expect(await refusal('/team/agent/allow', { person: ann.id, project: 'web' })).toContain(
      'Nobody in Acme is called',
    );
  });

  it('refuses another team’s project, one set to never, everyone in a private one, and nothing', async () => {
    const beta = server.fake.addTeam(ann.id, 'Beta').id;
    await project('shop', 'github.com/beta/shop', beta);
    await ann.sync.sync();
    expect(
      await refusal('/team/agent/allow', { person: ben, project: 'shop', team: 'acme' }),
    ).toContain('shop is a project of Beta.');
    expect(await refusal('/team/agent/allow', { person: ben, project: 'shop' })).toContain(
      'Nobody in Beta is called',
    );
    await ann.route('/team/agent/use', { project: 'web', use: 'never' });
    expect(await refusal('/team/agent/allow', { person: ben, project: 'web' })).toContain(
      'web is set to never, so nothing of it can be opened.',
    );
    expect(
      await refusal('/team/agent/allow', { person: 'people', project: 'notes', team: 'acme' }),
    ).toContain('Only you are in notes, so name one person.');
    expect(
      await refusal('/team/agent/allow', {
        person: ben,
        project: 'notes',
        team: 'acme',
        notes: false,
      }),
    ).toContain('Say what to open');
    expect(allowed(ann.sync)).toEqual([]);
    // A project of her private workspace, for one person of a team she names.
    await ann.route('/team/agent/allow', { person: ben, project: 'notes', team: 'acme' });
    expect(allowed(ann.sync)).toMatchObject([{ team: acme, project: NOTES }]);
  });

  it('says who still gets more when a project is set to ask first, and none for never', async () => {
    await ann.route('/team/agent/allow', { person: ben, project: 'web' });
    const ask = await ann.route<UseAnswer>('/team/agent/use', { project: 'web', use: 'ask' });
    expect(ask.still).toMatchObject([{ person: ben, name: 'Ben Ode', holds: true }]);
    const never = await ann.route<UseAnswer>('/team/agent/use', { project: 'web', use: 'never' });
    expect(never.still).toEqual([]);
    const view = await ann.route<MyPiView>('/team/agent');
    expect(view.teams[0]!.allow).toMatchObject([{ person: ben, holds: false }]);
  });

  it('is taken back by name or id, also with no server and after they left the team', async () => {
    await ann.route('/team/agent/allow', { person: ben, project: 'web' });
    await ann.route('/team/agent/allow', { person: 'people', project: 'web' });
    expect(await refusal('/team/agent/disallow', { person: 'Dara', project: 'web' })).toContain(
      'You have no such rule.',
    );
    expect(await refusal('/team/agent/disallow', { person: 'Ben', project: 'notes' })).toContain(
      'You have no such rule.',
    );
    await ann.route('/team/agent/disallow', { person: 'people', project: 'web' });
    expect(allowed(ann.sync)).toMatchObject([{ person: ben }]);
    ann.sync.stop();
    ann.sync.state = 'offline';
    setMeta(ann.memory.db, 'agent.people', {});
    const { rule } = await ann.route<{ rule: { name: string } }>('/team/agent/disallow', {
      person: 'ben',
      project: 'acme/web',
    });
    expect(rule.name).toBe('Ben Ode');
    expect(allowed(ann.sync)).toEqual([]);
  });
});
