import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { TeamRecord } from '@mypi/protocol';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.20: a team's handbook holds notes about the team, not one repository. Every project the team
// shares recalls them, below the project's own notes; private projects do not.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let api_: string;
let web: string;
let solo: string;
const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
const person = async (name: string, token: string) => {
  const made = await teamPerson(dir.path, server.base, name, token, api_);
  people.push(made);
  return made;
};
const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error(`timed out waiting for ${what}`);
};
const repo = async (name: string, remote: string) => {
  const path = await gitRepo(join(dir.path, name), { 'a.txt': name });
  git(path, 'remote', 'add', 'origin', remote);
  return path;
};
beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  api_ = await repo('api', 'git@github.com:acme/api.git');
  web = await repo('web', 'git@github.com:acme/web.git');
  solo = await repo('solo', 'git@github.com:bob/solo.git');
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});
/** Bob's team Acme with two projects, and Alice in it; both of them signed in. */
async function acme() {
  const a = await server.person('Alice', 'a@example.com');
  const b = await server.person('Bob', 'b@example.com');
  const team = (
    await api<{ id: string; slug: string }>(
      server.base,
      b.token,
      'POST',
      'teams',
      { name: 'Acme' },
      3,
    )
  ).body;
  for (const [name, remote] of [
    ['api', 'github.com/acme/api'],
    ['web', 'github.com/acme/web'],
  ])
    await api(server.base, b.token, 'POST', 'projects', { name, remote, team: team.id }, 3);
  await server.joinTeam!(team.id, a.id);
  const alice = await person('alice', a.token);
  const bob = await person('bob', b.token);
  await alice.sync.sync();
  await bob.sync.sync();
  return { a, b, team, alice, bob };
}

describe('the team handbook', () => {
  it('a note for the team is recalled in every team project, not in private ones', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { alice, bob, team } = await acme();
    expect(alice.sync.handbookProjects()).toHaveLength(1);
    const added = await alice.route<{ item: { id: number } }>('/team/handbook/add', {
      text: 'We squash-merge pull requests',
      cwd: api_,
    });
    expect(added.item.id).toBeGreaterThan(0);
    await alice.sync.push();
    await bob.sync.sync();
    const book = await bob.route<{ notes: { text: string }[] }>('/team/handbook', {
      team: team.slug,
    });
    expect(book.notes.map((n) => n.text)).toEqual(['We squash-merge pull requests']);
    const recalled = async (cwd: string) =>
      (
        await bob.memory.recall({
          session: `s-${cwd}`,
          cwd,
          prompt: 'how do we merge pull requests here',
          first: false,
        })
      ).lines;
    for (const cwd of [api_, web]) {
      const lines = await recalled(cwd);
      expect(lines.find((l) => l.text.includes('squash-merge'))?.label).toContain('team handbook');
    }
    // Bob's own repository in his private workspace does not recall the team's handbook.
    await bob.route('/session/start', { cwd: solo });
    await until(() => bob.sync.projects().some((p) => p.personal), 'his private project');
    expect((await recalled(solo)).some((l) => l.text.includes('squash-merge'))).toBe(false);
  });

  it('a guest invited to one project of the team reads the handbook too', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { alice, b } = await acme();
    await alice.route('/team/handbook/add', { text: 'We squash-merge pull requests', cwd: api_ });
    await alice.sync.push();
    const project = alice.sync.projects().find((p) => p.remote === 'github.com/acme/api')!.id;
    const c = await server.person('Carol', 'c@example.com', { project, by: b.token });
    const carol = await person('carol', c.token);
    await carol.sync.sync();
    const book = await carol.route<{ notes: { text: string }[] }>('/team/handbook', { cwd: api_ });
    expect(book.notes.map((n) => n.text)).toContain('We squash-merge pull requests');
    const lines = (
      await carol.memory.recall({
        session: 'carol-1',
        cwd: api_,
        prompt: 'how do we merge pull requests here',
        first: false,
      })
    ).lines;
    expect(lines.some((l) => l.text.includes('squash-merge'))).toBe(true);
  });

  it('members add and edit their own; team owners remove anyone’s', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { a, b, alice, bob } = await acme();
    await bob.route('/team/handbook/add', { text: 'Deploys are on Tuesdays', cwd: api_ });
    await bob.sync.push();
    await alice.sync.sync();
    const handbook = alice.sync.handbookProjects()[0]!.id;
    const bobs = server
      .records()
      .find(
        (r: TeamRecord) => r.project === handbook && r.data.text === 'Deploys are on Tuesdays',
      )!;
    const push = (token: string, op: Record<string, unknown>) =>
      api<{ results: { ok: boolean; error?: string }[] }>(
        server.base,
        token,
        'POST',
        'push',
        {
          ops: [
            { opId: `op-${Math.random().toString(36).slice(2, 12)}`, project: handbook, ...op },
          ],
        },
        3,
      );
    // Alice (a member) can't change Bob's text or remove it.
    expect(
      (await push(a.token, { kind: 'note', uid: bobs.uid, patch: { text: 'Mondays' } })).body
        .results[0]!.ok,
    ).toBe(false);
    expect(
      (await push(a.token, { kind: 'note', uid: bobs.uid, deleted: true })).body.results[0]!.ok,
    ).toBe(false);
    // Bob owns the team: he removes a note Alice added.
    await alice.route('/team/handbook/add', { text: 'Tabs in this team', cwd: api_ });
    await alice.sync.push();
    const alices = server.records().find((r) => r.data.text === 'Tabs in this team')!;
    expect(
      (await push(b.token, { kind: 'note', uid: alices.uid, deleted: true })).body.results[0]!.ok,
    ).toBe(true);
  });

  it('a team rule names where it applies; teammates get it, and moving a note there keeps it (0.34)', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { alice, bob } = await acme();
    const added = await bob.route<{ item: { uid: string; paths: string[] | null } }>(
      '/team/handbook/add',
      { text: 'Reset the database for each test file', cwd: api_, paths: ['tests/**'] },
    );
    expect(added.item.paths).toEqual(['tests/**']);
    await bob.sync.push();
    await alice.sync.sync();
    const book = await alice.route<{ notes: { uid: string; paths: string[] | null }[] }>(
      '/team/handbook',
      { cwd: api_ },
    );
    const there = book.notes.find((n) => n.uid === added.item.uid);
    // A server from before 0.34 has the rule without its paths: it applies everywhere there.
    expect(there?.paths).toEqual(alice.sync.features.has('note-paths') ? ['tests/**'] : null);
    // Moving a project's rule to the handbook keeps where it applies.
    const own = bob.memory.remember('Name each migration after its table', {
      cwd: api_,
      type: 'convention',
      paths: ['db/migrations/'],
    });
    const moved = await bob.route<{ item: { paths: string[] | null } }>('/memory/team-wide', {
      id: own.id,
    });
    expect(moved.item.paths).toEqual(['db/migrations/']);
  });

  it('the same note in two projects of a team suggests the handbook', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const { bob } = await acme();
    for (const cwd of [api_, web])
      bob.memory.items.add(
        {
          kind: 'project',
          type: 'convention',
          project: bob.memory.project(cwd).id,
          text: 'Run pnpm lint before every push',
          source: 'user',
        },
        'user',
      );
    const view = await bob.route<{ needs: { teamWide: { text: string; projects: string[] }[] } }>(
      '/team/view',
    );
    expect(view.needs.teamWide).toMatchObject([
      { text: 'Run pnpm lint before every push', projects: expect.arrayContaining(['api', 'web']) },
    ]);
    // Moving one there: the handbook has it, and the suggestion is gone.
    const id = bob.memory.items
      .list({ project: bob.memory.project(api_).id, kind: 'project', limit: 10 })
      .find((n) => n.text.startsWith('Run pnpm lint'))!.id;
    await bob.route('/memory/team-wide', { id });
    const after = await bob.route<{
      needs: { teamWide: unknown[] };
      handbooks: { notes: { text: string }[] }[];
    }>('/team/view');
    expect(after.handbooks[0]!.notes.map((n) => n.text)).toContain(
      'Run pnpm lint before every push',
    );
    expect(after.needs.teamWide).toEqual([]);
  });
});
