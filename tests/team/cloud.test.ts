import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { TeamRecord } from '@mypi/protocol';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// A server where every account has a private workspace (MyPi Cloud): repositories you work in
// sync there on their own, can be switched off, and can move into a team.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let repo: string;
let alice: Awaited<ReturnType<typeof teamPerson>>;
let token: string;
const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
const person = async (name: string, signIn: string) => {
  const made = await teamPerson(dir.path, server.base, name, signIn, repo);
  people.push(made);
  return made;
};
const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error(`timed out waiting for ${what}`);
};
const texts = (records: TeamRecord[]) =>
  records
    .filter((r) => r.kind === 'note' && !r.deleted)
    .map((r) => String(r.data.text))
    .sort();
const add = (who: typeof alice, text: string, extra: Record<string, unknown> = {}) =>
  who.memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project: who.memory.project(repo).id,
      text,
      source: 'user',
      ...extra,
    } as never,
    'user',
  );
/** Start a session in the repository and wait until it syncs. */
async function work(who: typeof alice, cwd = repo) {
  await who.route('/session/start', { cwd });
  await until(() => who.sync.projects().length > 0, 'the repository to be added');
  await who.sync.push();
}
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  token = (await server.person('Alice', 'a@example.com')).token;
  alice = await person('alice', token);
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('your private workspace', () => {
  it('a repository you work in joins it, with the project notes you already had', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    add(alice, 'The API listens on port 8080');
    add(alice, 'I like tabs over spaces here', { type: 'preference' });
    alice.memory.items.add(
      {
        kind: 'profile',
        type: 'preference',
        project: null,
        text: 'Prefers short answers',
        source: 'user',
      },
      'user',
    );
    expect(alice.sync.projects()).toEqual([]);
    await work(alice);
    expect(alice.sync.projects()).toMatchObject([{ name: 'api', personal: true }]);
    // 0.20: every project note goes, even one that looks personal: only you see this workspace.
    const own = alice.sync.projects()[0]!.id;
    expect(texts(server.records().filter((r) => r.project === own))).toEqual([
      'I like tabs over spaces here',
      'The API listens on port 8080',
    ]);
    // Notes about you go to your own `me:` project there, never into the repository's.
    await alice.sync.sync();
    const about = server.records().find((r) => r.data.text === 'Prefers short answers');
    expect(about?.data.scope).toBe('');
    expect(about?.project).toBe(alice.sync.allProjects().find((p) => p.remote === 'me:')?.id);
    expect(alice.emitted.find((e) => e.type === 'notify')?.message).toContain(
      'now syncs to your private workspace',
    );
    // Nothing waits for a teammate's OK in a workspace of one.
    add(alice, 'Batch size 64 is fastest', { source: 'research:t1' });
    await alice.sync.push();
    const batch = server.records().find((r) => String(r.data.text).includes('Batch'))!;
    expect(batch.data.held).toBeUndefined();
    // Asking again adds nothing twice.
    await alice.route('/session/start', { cwd: repo });
    await new Promise((r) => setTimeout(r, 200));
    expect(alice.emitted.filter((e) => e.type === 'notify')).toHaveLength(1);
    const status = await alice.route<{
      here: { synced: string; personal: boolean };
      projects: { id: string; scope?: string }[];
    }>('/cloud/status', { cwd: repo });
    expect(status.here).toMatchObject({ personal: true });
    expect(status.here.synced).toBeTruthy();
    // 0.29: each project says its id on this computer, so a browser need not work it out.
    expect(status.projects).toEqual([
      expect.objectContaining({ id: status.here.synced, scope: alice.memory.project(repo).id }),
    ]);
    // The Team page lists it apart from shared projects, and there is no team digest about it.
    const view = await alice.route<{
      projects: unknown[];
      private: { name: string; notes: number }[];
    }>('/team/view');
    expect(view.projects).toEqual([]);
    expect(view.private).toMatchObject([{ name: 'api', notes: 3 }]);
    expect((await alice.route<{ text: string | null }>('/team/digest')).text).toBeNull();
  });

  it('arrives on your second computer, and an edit there comes back', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const note = add(alice, 'Deploys go out on Tuesdays');
    await work(alice);
    const laptop = await person('alice-laptop', token);
    await laptop.sync.sync();
    const copy = laptop.memory.items.list({ limit: 100 }).find((n) => n.uid === note.uid)!;
    expect(copy).toMatchObject({ text: 'Deploys go out on Tuesdays' });
    expect(copy.author ?? null).toBeNull();
    laptop.memory.items.update(copy.id, { text: 'Deploys go out on Wednesdays' }, 'edit', 'user');
    await new Promise((r) => setTimeout(r, 2100));
    await laptop.sync.push();
    await alice.sync.pull();
    expect(alice.memory.items.get(note.id)!.text).toBe('Deploys go out on Wednesdays');
  });

  it('`cloud off` deletes the copy and it is not added again; `cloud on` brings it back', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const note = add(alice, 'The API listens on port 8080');
    await work(alice);
    expect(texts(server.records())).toHaveLength(1);
    const off = await alice.route<{ deleted: boolean }>('/cloud/off', { cwd: repo });
    expect(off.deleted).toBe(true);
    expect(server.records()).toEqual([]);
    expect(alice.memory.items.get(note.id)).toMatchObject({ share: 'local', status: 'active' });
    await alice.route('/session/start', { cwd: repo });
    await new Promise((r) => setTimeout(r, 300));
    expect(alice.sync.projects()).toEqual([]);
    const on = await alice.route<{ added: string[] }>('/cloud/on', { cwd: repo });
    expect(on.added).toEqual(['api']);
    expect(texts(server.records())).toEqual(['The API listens on port 8080']);
  });

  it('with cloud-sync off, only projects you turn on sync, a folder without a remote too', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    alice.memory.updateSettings({ cloudSyncAll: false } as never);
    add(alice, 'The API listens on port 8080');
    await alice.route('/session/start', { cwd: repo });
    await new Promise((r) => setTimeout(r, 300));
    expect(alice.sync.projects()).toEqual([]);
    expect(server.records()).toEqual([]);
    await alice.route('/cloud/on', { cwd: repo });
    expect(texts(server.records())).toHaveLength(1);
    // 0.20: a repository with no git remote is matched by its first commit.
    const loose = await gitRepo(join(dir.path, 'loose'), { 'a.txt': 'a' });
    const on = await alice.route<{ added: string[] }>('/cloud/on', { cwd: loose });
    expect(on.added).toEqual(['loose']);
    expect(alice.sync.projects().find((p) => p.name === 'loose')?.remote).toMatch(/^gitroot:/);
  });
});

describe('research results in your private workspace', () => {
  it('a finished run goes when its project joins, or the next time if it could not be read', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const project = alice.memory.project(repo).id;
    alice.memory.db
      .prepare(
        `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
         VALUES ('t1', 'speed', ?, ?, 'spec.md', 'h', 'spec', 'loop', 'done', 'worktree', 1)`,
      )
      .run(project, repo);
    // Research is still starting: its snapshot can't be read yet.
    add(alice, 'The API listens on port 8080');
    await work(alice);
    const runs = () => server.records().filter((r) => r.kind === 'run');
    expect(runs()).toEqual([]);
    alice.routes.set('/research/snapshot', () => ({
      task: {
        id: 't1',
        name: 'speed',
        kind: 'optimize',
        goal: 'Make the tests faster',
        state: 'done',
        project,
        metricName: 'seconds',
        direction: 'minimize',
        baseline: 90,
        best: 40,
        experiments: 4,
        kept: 1,
        branch: 'mypi/speed',
        focus: null,
        confirmation: { verdict: 'confirmed' },
      },
      experiments: [{ n: 1, status: 'kept', hypothesis: 'Run tests in parallel', metric: 40 }],
      findings: [],
      playbook: [],
    }));
    alice.routes.set('/research/report', () => ({ text: '# Speed\nParallel won.\n' }));
    await alice.sync.sync();
    await until(() => runs().length === 1, 'the run result');
    expect(runs()[0]!.data).toMatchObject({ name: 'speed', best: 40 });
  });
});

describe('from your private workspace to a team', () => {
  it('`team share --team` moves the repository; teammates get it, and web notes wait again', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    add(alice, 'Calibrate the arm before each run');
    add(alice, 'The vendor docs moved', { source: 'web:docs' });
    await work(alice);
    const before = alice.sync.projects()[0]!;
    const team = await alice.route<{ id: string; slug: string }>('/team/create', { name: 'Acme' });
    const b = await server.person('Bob', 'b@example.com');
    await server.joinTeam(team.id, b.id);
    const shared = await alice.route<{ project: { id: string; personal: boolean } }>(
      '/team/share',
      { cwd: repo, team: team.slug },
    );
    expect(shared.project).toMatchObject({ id: before.id, personal: false });
    expect(alice.sync.projects()).toMatchObject([{ id: before.id, personal: false }]);
    const view = await alice.route<{ projects: { name: string }[]; private: unknown[] }>(
      '/team/view',
    );
    expect(view.private).toEqual([]);
    expect(view.projects).toMatchObject([{ name: 'api' }]);
    const bob = await person('bob', b.token);
    await bob.sync.sync();
    const notes = bob.memory.items.list({ limit: 100, status: ['active', 'pinned'] });
    expect(notes.map((n) => [n.text, !!n.held]).sort()).toEqual([
      ['Calibrate the arm before each run', false],
      ['The vendor docs moved', true],
    ]);
    expect(notes[0]!.authorName).toBe('Alice');
  });

  it('a team project wins over your private one for the same repository', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const note = add(alice, 'The staging database is on port 5433');
    await work(alice);
    expect(texts(server.records())).toHaveLength(1);
    // Bob's team already has this repository; Alice joins that team.
    const b = await server.person('Bob', 'b@example.com');
    const team = (
      await api<{ id: string }>(server.base, b.token, 'POST', 'teams', { name: 'Acme' })
    ).body;
    await api(server.base, b.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
      team: team.id,
    });
    await server.joinTeam(team.id, alice.id);
    await alice.sync.sync();
    expect(alice.sync.projects()).toMatchObject([{ personal: false }]);
    // Her earlier note did not go to the team by itself, and the private copy is gone. It is kept
    // to her own computers instead (0.20), in her `me:` project.
    const shared = alice.sync.projects()[0]!.id;
    expect(server.records().filter((r) => r.project === shared)).toEqual([]);
    expect(texts(server.records())).toEqual(['The staging database is on port 5433']);
    expect(server.records().find((r) => !r.deleted)?.uid).toBe(`${note.uid}.me`);
    expect(alice.memory.items.get(note.id)).toMatchObject({ share: 'private', privateTo: 'me' });
  });
});
