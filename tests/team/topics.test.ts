import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { editTopic, moveNote } from '@mypi/memory';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { TOPICS_OF } from '../../packages/team/src/topics.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import type { FakeTeamServer } from '../helpers/fake-team-server.js';

// 0.22: each computer sends its topic names for the notes the server has, so the dashboard groups
// them the way this computer does. They are kept per computer, never pulled, never part of a note.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend & { fake?: FakeTeamServer };
let repo: string;
const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
const person = async (name: string, token: string) => {
  const made = await teamPerson(dir.path, server.base, name, token, repo);
  people.push(made);
  return made;
};
const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error(`timed out waiting for ${what}`);
};
type Who = Awaited<ReturnType<typeof person>>;
const add = (who: Who, text: string, kind: 'project' | 'profile' = 'project') =>
  who.memory.items.add(
    {
      kind,
      type: 'fact',
      project: kind === 'project' ? who.memory.project(repo).id : null,
      text,
      source: 'user',
    },
    'user',
  );
/** A topic on this computer (in a project, or 'profile' for notes about you). */
const topic = (who: Who, name: string, scope = who.memory.project(repo).id) =>
  Number(
    (
      who.memory.db
        .prepare(
          'INSERT INTO topics(scope, name, created, updated) VALUES (?, ?, ?, ?) RETURNING id',
        )
        .get(scope, name, Date.now(), Date.now()) as { id: number }
    ).id,
  );
const move = (who: Who, note: number, to: number | null) =>
  moveNote(who.memory.db, who.memory.items, note, to);
/** A signed-in person whose repository has joined their private workspace. */
async function joined(name: string, email: string) {
  const account = await server.person(name, email);
  const who = await person(name.toLowerCase(), account.token);
  await who.route('/session/start', { cwd: repo });
  await until(() => who.sync.projects().length > 0, 'the repository to join');
  return { account, who, project: () => who.sync.projects()[0]!.id };
}
const topicCalls = () =>
  server.fake?.seen.filter((s) => s.method === 'PUT' && s.path.startsWith('topics/')).length ?? 0;
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe("this computer's topics on the server", () => {
  it('go once, follow a rename without changing any note, and leave with Unsorted or a forget', async (ctx) => {
    if (!server.topics) return ctx.skip();
    const { account, who: alice, project } = await joined('Alice', 'a@example.com');
    const build = add(alice, 'Build with make release');
    const tests = add(alice, 'Run the tests with make check');
    await alice.sync.sync();
    const t1 = topic(alice, 'Build');
    const t2 = topic(alice, 'Testing');
    move(alice, build.id, t1);
    move(alice, tests.id, t2);
    await alice.sync.sync();
    expect(server.topics(account.token, project())).toEqual({
      [build.uid!]: 'Build',
      [tests.uid!]: 'Testing',
    });
    const versions = () =>
      Object.fromEntries(server.records().map((r) => [r.uid, r.version] as const));
    const before = versions();
    const calls = topicCalls();
    await alice.sync.sync();
    if (server.fake) expect(topicCalls()).toBe(calls);
    // A rename reaches the server; no note changes for it.
    editTopic(alice.memory.db, t1, { name: 'Build and release' });
    await alice.sync.sync();
    expect(server.topics(account.token, project())[build.uid!]).toBe('Build and release');
    expect(versions()).toEqual(before);
    // Back to Unsorted, and forgotten: both leave the server.
    move(alice, tests.id, null);
    alice.memory.items.forget(build.id, 'user');
    await alice.sync.sync();
    await alice.sync.sync();
    expect(server.topics(account.token, project())).toEqual({});
  });

  it('notes about you carry topics while they sync to your other computers, not after "cloud me off"', async (ctx) => {
    if (!server.topics) return ctx.skip();
    const { account, who: alice } = await joined('Alice', 'a@example.com');
    const me = () => alice.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    await until(() => alice.sync.allProjects().some((p) => p.remote === 'me:'), 'the me: project');
    const short = add(alice, 'Prefers short answers', 'profile');
    await alice.sync.sync();
    move(alice, short.id, topic(alice, 'Style', 'profile'));
    await alice.sync.sync();
    expect(server.topics(account.token, me())).toEqual({ [short.uid!]: 'Style' });
    alice.memory.updateSettings({ cloudSyncMe: false } as never);
    const tabs = add(alice, 'Likes tabs', 'profile');
    move(alice, tabs.id, topic(alice, 'Editors', 'profile'));
    await alice.sync.sync();
    expect(server.topics(account.token, me())).toEqual({ [short.uid!]: 'Style' });
  });

  it('a teammate never gets your topic names, and an older server gets no topics call', async (ctx) => {
    if (!server.topics || !server.joinTeam) return ctx.skip();
    const { account: a, who: alice } = await joined('Alice', 'a@example.com');
    const note = add(alice, 'The API listens on port 8080');
    await alice.sync.sync();
    const b = await server.person('Bob', 'b@example.com');
    const made = (
      await api<{ id: string; slug: string }>(
        server.base,
        b.token,
        'POST',
        'teams',
        { name: 'Acme' },
        3,
      )
    ).body;
    await server.joinTeam(made.id, a.id);
    await alice.sync.sync();
    await alice.route('/team/share', { cwd: repo, team: made.slug });
    move(alice, note.id, topic(alice, 'Ports and secrets'));
    await alice.sync.sync();
    const team = alice.sync.projects()[0]!.id;
    expect(server.topics(a.token, team)).toEqual({ [note.uid!]: 'Ports and secrets' });
    await server.joinTeam(made.id, b.id);
    const bob = await person('bob', b.token);
    await bob.sync.sync();
    expect(JSON.stringify(server.records())).not.toContain('Ports and secrets');
    const pulled = bob.memory.db.prepare('SELECT data FROM team_records').all();
    expect(JSON.stringify(pulled)).not.toContain('Ports and secrets');
    expect(server.topics(b.token, team)).toEqual({});
    // A server from before 0.22 offers no topics: nothing is sent there.
    if (!server.fake) return;
    server.fake.noTopics = true;
    const c = await server.person('Carol', 'c@example.com');
    const carol = await person('carol', c.token);
    const calls = topicCalls();
    add(carol, 'Carol builds with npm');
    await carol.route('/session/start', { cwd: repo });
    await carol.sync.sync();
    expect(topicCalls()).toBe(calls);
  });

  it('a name that looks like a secret stays here; when the server lost some, all go again', async (ctx) => {
    if (!server.topics) return ctx.skip();
    const { account, who: alice, project } = await joined('Alice', 'a@example.com');
    const one = add(alice, 'Deploys go through the release job');
    const two = add(alice, 'Staging lives on the second host');
    await alice.sync.sync();
    move(alice, one.id, topic(alice, `ghp_${'a1B2c3D4e5'.repeat(4)}`));
    move(alice, two.id, topic(alice, 'Deploys'));
    await alice.sync.sync();
    expect(server.topics(account.token, project())).toEqual({ [two.uid!]: 'Deploys' });
    if (!server.fake) return;
    // The server lost this computer's topics (a restore of an older copy, say).
    server.fake.topics.clear();
    move(alice, one.id, topic(alice, 'Releases'));
    await alice.sync.sync();
    await alice.sync.sync();
    expect(server.topics(account.token, project())).toEqual({
      [one.uid!]: 'Releases',
      [two.uid!]: 'Deploys',
    });
  });

  it('finds each note by its id, so a sync does not take longer with every note', async () => {
    const { who } = await joined('Ann', 'ann@example.com');
    const plan = who.memory.db.prepare(`EXPLAIN QUERY PLAN ${TOPICS_OF}`).all('p_any') as {
      detail: string;
    }[];
    expect(plan.map((row) => row.detail).join('; ')).toMatch(/SEARCH i USING INDEX items_uid/);
  });
});
