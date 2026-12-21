import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { addEpisode } from '@mypi/memory';
import type { TeamRecord } from '@mypi/protocol';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.20: your own computers share notes about you, notes you keep from a team and your session
// summaries, through your `me:` project. Teammates and older MyPi never receive any of it.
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
const about = (who: Awaited<ReturnType<typeof person>>, text: string) =>
  who.memory.items.add(
    { kind: 'profile', type: 'preference', project: null, text, source: 'user' },
    'user',
  );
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

describe('your own computers', () => {
  it('notes about you and session summaries reach your other computer', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const { token } = await server.person('Alice', 'a@example.com');
    const desktop = await person('desktop', token);
    const note = about(desktop, 'Prefers short answers');
    await desktop.route('/session/start', { cwd: repo });
    await until(() => desktop.sync.projects().length > 0, 'the repository to join');
    addEpisode(desktop.memory.db, {
      project: desktop.memory.project(repo).id,
      session: 'pi:s1',
      source: 'extract',
      goal: 'Fix the deploys',
      summary: 'Moved the deploy to Tuesdays and added a check.',
      decisions: ['Deploy on Tuesdays'],
      nextStep: 'Watch the next deploy',
    });
    await desktop.sync.sync();
    const laptop = await person('laptop', token);
    await laptop.sync.sync();
    const copy = laptop.memory.items.list({ kind: 'profile', limit: 50 });
    expect(copy.map((n) => n.text)).toEqual(['Prefers short answers']);
    expect(copy[0]).toMatchObject({ kind: 'profile', project: null, author: null });
    const episodes = laptop.memory.db
      .prepare('SELECT goal, project, next_step FROM episodes')
      .all() as Record<string, unknown>[];
    expect(episodes).toMatchObject([
      {
        goal: 'Fix the deploys',
        project: laptop.memory.project(repo).id,
        next_step: 'Watch the next deploy',
      },
    ]);
    // An edit on the laptop comes back; forgetting there forgets it on the desktop too.
    laptop.memory.items.update(copy[0]!.id, { text: 'Prefers very short answers' }, 'edit', 'user');
    await new Promise((r) => setTimeout(r, 2100));
    await laptop.sync.push();
    await desktop.sync.pull();
    expect(desktop.memory.items.get(note.id)?.text).toBe('Prefers very short answers');
    laptop.memory.items.forget(copy[0]!.id, 'user');
    await new Promise((r) => setTimeout(r, 2100));
    await laptop.sync.push();
    await desktop.sync.pull();
    expect(desktop.memory.items.get(note.id)).toBeUndefined();
  });

  it("a note's paths reach your other computer: in your private workspace, and kept from a team (0.34)", async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const b = await server.person('Bob', 'b@example.com');
    const team = (
      await api<{ id: string }>(server.base, b.token, 'POST', 'teams', { name: 'Acme' }, 3)
    ).body;
    await api(server.base, b.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
      team: team.id,
    });
    await server.joinTeam(team.id, a.id);
    const solo = await gitRepo(join(dir.path, 'solo'), { 'a.txt': 'solo' });
    git(solo, 'remote', 'add', 'origin', 'git@github.com:alice/solo.git');
    const desktop = await person('desktop', a.token);
    await desktop.sync.sync();
    await desktop.route('/session/start', { cwd: solo });
    await until(() => desktop.sync.projects().some((p) => p.personal), 'her own repository');
    desktop.memory.remember('Bump the schema version with each migration', {
      cwd: solo,
      type: 'convention',
      paths: ['db/migrations/'],
    });
    const shared = desktop.sync.projects().find((p) => !p.personal)!;
    const kept = desktop.memory.items.add(
      {
        kind: 'project',
        type: 'convention',
        project: shared.project,
        text: 'Run the slow tests before a release',
        source: 'user',
        paths: ['tests/slow/**'],
      },
      'user',
    );
    await desktop.route('/memory/private', { id: kept.id });
    desktop.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
    await desktop.sync.sync();
    const laptop = await person('laptop', a.token);
    await laptop.sync.sync();
    const on = (text: string) =>
      laptop.memory.items.list({ kind: 'project', limit: 50 }).find((n) => n.text === text);
    const offered = desktop.sync.features.has('note-paths');
    expect(on('Bump the schema version with each migration')?.paths).toEqual(
      offered ? ['db/migrations/'] : null,
    );
    expect(on('Run the slow tests before a release')).toMatchObject({
      privateTo: 'me',
      paths: offered ? ['tests/slow/**'] : null,
    });
  });

  it('with sync of notes about you off, they stay on this computer', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const { token } = await server.person('Alice', 'a@example.com');
    const desktop = await person('desktop', token);
    await desktop.route('/cloud/me', { on: false });
    about(desktop, 'Prefers short answers');
    await desktop.sync.sync();
    expect(server.records().filter((r) => r.data.text === 'Prefers short answers')).toEqual([]);
    expect((await desktop.route<{ me: { on: boolean } }>('/cloud/status', {})).me).toMatchObject({
      on: false,
      available: true,
    });
  });
});

describe('what never reaches a teammate', () => {
  it('a teammate and an older MyPi never receive notes about you, kept notes or summaries', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const b = await server.person('Bob', 'b@example.com');
    const team = (
      await api<{ id: string }>(server.base, b.token, 'POST', 'teams', { name: 'Acme' }, 3)
    ).body;
    await api(server.base, b.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
      team: team.id,
    });
    await server.joinTeam(team.id, a.id);
    const alice = await person('alice', a.token);
    await alice.sync.sync();
    const shared = alice.sync.projects().find((p) => !p.personal)!;
    expect(shared).toBeTruthy();
    about(alice, 'Prefers short answers');
    const kept = alice.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project: shared.project,
        text: 'My salary review is in March',
        source: 'user',
      },
      'user',
    );
    await alice.route('/memory/private', { id: kept.id });
    addEpisode(alice.memory.db, {
      project: shared.project,
      session: 'pi:s2',
      source: 'extract',
      summary: 'Talked through my review.',
    });
    // Keeping a note private is a change: it goes after the short wait for edits.
    await new Promise((r) => setTimeout(r, 2100));
    await alice.sync.sync();
    // On the server: her own copies exist, in her `me:` project only.
    const mine = server.records().filter((r) => !r.deleted && r.author === a.id);
    expect(mine.map((r) => r.kind).sort()).toEqual(['note', 'note', 'summary']);
    const me = alice.sync.allProjects().find((p) => p.remote === 'me:')!.id;
    expect(new Set(mine.map((r) => r.project))).toEqual(new Set([me]));
    // Bob, on 0.20, pulls everything he may see: none of it.
    const pulled = (
      await api<{ records: TeamRecord[]; projects: { remote: string }[] }>(
        server.base,
        b.token,
        'GET',
        'pull?since=',
        undefined,
        3,
      )
    ).body;
    const text = JSON.stringify(pulled);
    for (const secret of ['Prefers short', 'salary', 'review']) expect(text).not.toContain(secret);
    expect(pulled.projects.map((p) => p.remote)).not.toContain('me:');
    // Alice's own computer on 0.19 (API 2) does not get her `me:` project or summaries either.
    const old = (
      await api<{ records: TeamRecord[]; projects: { remote: string }[] }>(
        server.base,
        a.token,
        'GET',
        'pull?since=',
        undefined,
        2,
      )
    ).body;
    expect(old.projects.map((p) => p.remote)).not.toContain('me:');
    expect(old.records.some((r) => r.kind === 'summary')).toBe(false);
  });
});
