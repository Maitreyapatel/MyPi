import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { TeamRecord } from '@mypi/protocol';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.20: a project in your private workspace holds notes that look personal (only you see it). When
// it moves into a team, those leave it first and stay on your own computers, and a change another
// computer made for the private workspace is checked again under the team's rules.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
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
const add = (who: Awaited<ReturnType<typeof person>>, text: string, type = 'fact') =>
  who.memory.items.add(
    {
      kind: 'project',
      type: type as 'fact',
      project: who.memory.project(repo).id,
      text,
      source: 'user',
    },
    'user',
  );
const live = (records: TeamRecord[], project: string) =>
  records
    .filter((r) => r.project === project && r.kind === 'note' && !r.deleted)
    .map((r) => String(r.data.text))
    .sort();
/** Bob's team, and Alice in it. */
async function team(alice: { id: string }) {
  const bob = await server.person('Bob', 'b@example.com');
  const made = (
    await api<{ id: string; slug: string }>(
      server.base,
      bob.token,
      'POST',
      'teams',
      { name: 'Acme' },
      3,
    )
  ).body;
  await server.joinTeam!(made.id, alice.id);
  return { bob, team: made };
}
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

describe('moving a project into a team', () => {
  it('notes that look personal stay on your own computers, never the team', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const alice = await person('alice', a.token);
    add(alice, 'The API listens on port 8080');
    const tabs = add(alice, 'I like tabs over spaces here', 'preference');
    await alice.route('/session/start', { cwd: repo });
    await until(() => alice.sync.projects().length > 0, 'the repository to join');
    await alice.sync.push();
    const before = alice.sync.projects()[0]!.id;
    expect(live(server.records(), before)).toHaveLength(2);

    const { team: acme } = await team(a);
    await alice.sync.sync();
    await alice.route('/team/share', { cwd: repo, team: acme.slug });
    const moved = alice.sync.projects()[0]!;
    expect(moved).toMatchObject({ id: before, personal: false });
    expect(live(server.records(), before)).toEqual(['The API listens on port 8080']);
    // The tombstone says it was kept, so an older MyPi elsewhere cannot bring it back.
    const tomb = server.records().find((r) => r.uid === tabs.uid && r.project === before)!;
    expect(tomb).toMatchObject({ deleted: true, data: { kept: true } });
    await alice.sync.sync();
    const me = alice.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    expect(live(server.records(), me)).toEqual(['I like tabs over spaces here']);
    expect(alice.memory.items.get(tabs.id)).toMatchObject({ privateTo: 'me', share: 'private' });
    // A restore by a client that does not know about kept notes is refused.
    const old = await api<{ results: { ok: boolean; code?: string }[] }>(
      server.base,
      a.token,
      'POST',
      'push',
      {
        ops: [
          {
            opId: 'restore-old-1',
            kind: 'note',
            uid: tabs.uid,
            project: before,
            patch: { text: 'I like tabs over spaces here', type: 'preference', status: 'active' },
          },
        ],
      },
      2,
    );
    expect(old.body.results[0]).toMatchObject({ ok: false, code: 'kept' });
  });

  it('a note you keep from teams leaves the project before it goes to one', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const alice = await person('alice', a.token);
    add(alice, 'The API listens on port 8080');
    const mine = add(alice, 'The API is sold in March');
    await alice.route('/session/start', { cwd: repo });
    await until(() => alice.sync.projects().length > 0, 'the repository to join');
    // Only she sees her private workspace, so the note stays in its project there.
    await alice.route('/memory/private', { id: mine.id });
    await alice.sync.push();
    const project = alice.sync.projects()[0]!.id;
    // One of them may have been on its way already, and the push then takes the other with the next one.
    await until(() => live(server.records(), project).length === 2, 'both notes in her workspace');

    const { team: acme } = await team(a);
    await alice.sync.sync();
    await alice.route('/team/share', { cwd: repo, team: acme.slug });
    expect(alice.sync.projects()[0]).toMatchObject({ id: project, personal: false });
    expect(live(server.records(), project)).toEqual(['The API listens on port 8080']);
    expect(JSON.stringify(server.records().filter((r) => r.project === project))).not.toContain(
      'sold in March',
    );
    // She has it still, on all her computers.
    await alice.sync.sync();
    const me = alice.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    expect(live(server.records(), me)).toEqual(['The API is sold in March']);
  });

  it('a project that changed since this computer looked is not moved', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const alice = await person('alice', a.token);
    add(alice, 'The API listens on port 8080');
    await alice.route('/session/start', { cwd: repo });
    await until(() => alice.sync.projects().length > 0, 'the repository to join');
    await alice.sync.push();
    const { team: acme } = await team(a);
    const id = alice.sync.projects()[0]!.id;
    const stale = await api(
      server.base,
      a.token,
      'POST',
      `projects/${id}/move`,
      {
        team: acme.id,
        seen: 0,
      },
      3,
    );
    expect(stale.status).toBe(409);
    expect(JSON.stringify(stale.body)).toContain('changed on another computer');
  });

  it("another computer's change made for the private workspace is checked again", async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const desktop = await person('desktop', a.token);
    add(desktop, 'The API listens on port 8080');
    await desktop.route('/session/start', { cwd: repo });
    await until(() => desktop.sync.projects().length > 0, 'the repository to join');
    await desktop.sync.push();
    const laptop = await person('laptop', a.token);
    await laptop.sync.sync();
    const id = laptop.sync.projects()[0]!.id;
    // The laptop writes a personal note while the project is still private; it waits to go.
    const mine = add(laptop, 'I deploy from my own laptop');
    laptop.memory.db.prepare('UPDATE team_outbox SET due = ? WHERE uid = ?').run(9e15, mine.uid!);
    const { team: acme } = await team(a);
    await desktop.sync.sync();
    await desktop.route('/team/share', { cwd: repo, team: acme.slug });
    // Now it goes: the server refuses it (the project moved), and the laptop checks it again.
    laptop.memory.db.prepare('UPDATE team_outbox SET due = 0 WHERE uid = ?').run(mine.uid!);
    await laptop.sync.push();
    expect(live(server.records(), id)).toEqual(['The API listens on port 8080']);
    await laptop.sync.sync();
    expect(live(server.records(), id)).toEqual(['The API listens on port 8080']);
    expect(laptop.memory.items.get(mine.id)).toMatchObject({ privateTo: 'me' });
  });
});
