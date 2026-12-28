import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { forgetIdentities, memoryMap } from '@mypi/memory';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { mergeAsShown, teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.25: two projects that both sync (a folder that moved made a second one) merge on the server,
// and every computer of yours merges its copy the same way.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
const person = async (name: string, token: string) => {
  const made = await teamPerson(dir.path, server.base, name, token, dir.path);
  people.push(made);
  return made;
};
const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error(`timed out waiting for ${what}`);
};
type Person = Awaited<ReturnType<typeof person>>;
const note = (who: Person, cwd: string, text: string, type = 'fact') =>
  who.memory.items.add(
    {
      kind: 'project',
      type: type as 'fact',
      project: who.memory.project(cwd).id,
      text,
      source: 'user',
    },
    'user',
  );
const texts = (who: Person, project: string) =>
  who.memory.items
    .list({ project, kind: 'project', limit: 50 })
    .map((n) => n.text)
    .sort();
const teamId = (who: Person, local: string) =>
  (
    who.memory.db.prepare('SELECT id FROM team_projects WHERE project = ?').get(local) as
      | { id: string }
      | undefined
  )?.id;
const repo = async (name: string, remote: string) => {
  const path = await gitRepo(join(dir.path, name), { 'a.txt': name });
  git(path, 'remote', 'add', 'origin', remote);
  return path;
};
beforeEach(async () => {
  dir = await tempDir();
  forgetIdentities();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('merging projects that sync', () => {
  it('merges on the server, and your other computer follows with nothing left over', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const alice = await server.person('Alice', 'a@example.com');
    const folder = join(dir.path, 'ssd1', 'data', 'site');
    mkdirSync(folder, { recursive: true });
    const site = await repo('site', 'git@github.com:alice/site.git');
    const desktop = await person('desktop', alice.token);
    note(desktop, folder, 'The site deploys from main');
    note(desktop, site, 'Images live in public/img');
    await until(() => desktop.sync.projects().length >= 2, 'both projects to join');
    await desktop.sync.push();
    const laptop = await person('laptop', alice.token);
    await laptop.sync.sync();
    const from = desktop.memory.project(folder).id;
    const into = desktop.memory.project(site).id;
    const serverFrom = teamId(desktop, from)!;
    const serverInto = teamId(desktop, into)!;
    // Memories offers it as a merge on the server too (it asks first).
    expect(memoryMap(desktop.memory.db).suggestions).toEqual([
      { from, into, why: 'Same name.', synced: true },
    ]);
    // Before the laptop hears of the merge, it edits a note of the old project.
    const lapFrom = laptop.memory.db
      .prepare('SELECT project FROM team_projects WHERE id = ?')
      .get(serverFrom) as { project: string };
    const edited = laptop.memory.items
      .list({ project: lapFrom.project, kind: 'project', limit: 10 })
      .find((n) => n.text === 'The site deploys from main')!;
    await desktop.route('/team/merge', { from, into });
    laptop.memory.items.update(
      edited.id,
      { text: 'The site deploys from main after review' },
      'edit',
      'user',
    );
    // Its push to the old project is refused as moved; the next sync follows and sends it there.
    await laptop.sync.push();
    // On the server: every note is in the project it went into.
    expect(server.records().filter((r) => r.project === serverFrom)).toEqual([]);
    expect(
      server
        .records()
        .filter((r) => r.project === serverInto && r.kind === 'note')
        .map((r) => r.data.text)
        .sort(),
    ).toEqual(['Images live in public/img', 'The site deploys from main']);
    // Here: the folder's notes are recalled with the repository's.
    expect(desktop.memory.project(folder).id).toBe(into);
    expect(texts(desktop, into)).toEqual([
      'Images live in public/img',
      'The site deploys from main',
    ]);
    // The other computer follows on its next sync, and has nothing left to send.
    await laptop.sync.sync();
    const lapInto = laptop.memory.db
      .prepare('SELECT project FROM team_projects WHERE id = ?')
      .get(serverInto) as { project: string };
    expect(texts(laptop, lapInto.project)).toEqual([
      'Images live in public/img',
      'The site deploys from main after review',
    ]);
    expect(laptop.sync.projects().map((p) => p.id)).not.toContain(serverFrom);
    // A refused change is tried again after two seconds.
    await new Promise((r) => setTimeout(r, 2100));
    await laptop.sync.push();
    expect(laptop.sync.pending().count).toBe(0);
    // The laptop's edit made before it followed reached the merged project, once.
    const onServer = server
      .records()
      .filter((r) => r.kind === 'note' && r.uid === edited.uid && !r.deleted);
    expect(onServer.map((r) => [r.project, r.data.text])).toEqual([
      [serverInto, 'The site deploys from main after review'],
    ]);
    // A note written on the laptop afterwards goes to the merged project.
    laptop.memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project: lapInto.project,
        text: 'Fonts are self-hosted',
        source: 'user',
      },
      'user',
    );
    await laptop.sync.push();
    expect(
      server
        .records()
        .filter((r) => r.project === serverInto && r.data.text === 'Fonts are self-hosted'),
    ).toHaveLength(1);
  });

  it('into a team project: notes that look personal stay yours; teammates get the rest', async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const a = await server.person('Alice', 'a@example.com');
    const b = await server.person('Bob', 'b@example.com');
    const team = (
      await api<{ id: string }>(server.base, b.token, 'POST', 'teams', { name: 'Acme' }, 3)
    ).body;
    await api(
      server.base,
      b.token,
      'POST',
      'projects',
      { name: 'api', remote: 'github.com/acme/api', team: team.id },
      3,
    );
    await server.joinTeam(team.id, a.id);
    const shared = await repo('api', 'git@github.com:acme/api.git');
    const scratch = join(dir.path, 'scratch', 'api-notes');
    mkdirSync(scratch, { recursive: true });
    const alice = await person('alice', a.token);
    const bob = await person('bob', b.token);
    note(alice, scratch, 'I prefer small pull requests', 'preference');
    note(alice, scratch, 'The api retries uploads three times');
    await until(
      () => alice.sync.projects().some((p) => p.personal && p.remote.startsWith('folder:')),
      'the folder to join',
    );
    await alice.sync.sync();
    const [from, into] = [alice.memory.project(scratch).id, alice.memory.project(shared).id];
    // Not without the list of what the team gets (0.35.7). It is the one that `mypi team share` has.
    await expect(Promise.resolve(alice.route('/team/merge', { from, into }))).rejects.toThrow(
      'share your notes with the team',
    );
    const gives = await alice.route<{ team: string; groups: { shared: { text: string }[] } }>(
      '/team/merge/preview',
      { from, into },
    );
    expect(gives.team).toBe('Acme');
    expect(gives.groups.shared.map((n) => n.text)).toEqual(['The api retries uploads three times']);
    await mergeAsShown(alice, from, into);
    await bob.sync.sync();
    expect(texts(bob, bob.memory.project(shared).id)).toEqual([
      'The api retries uploads three times',
    ]);
    const kept = alice.memory.items
      .list({ project: alice.memory.project(shared).id, kind: 'project', limit: 50 })
      .find((n) => n.text === 'I prefer small pull requests');
    expect(kept?.privateTo).toBe('me');
  });

  it('a server without merges says so, and Memories shows why Merge is off', async (ctx) => {
    const fake = (server as Backend & { fake?: { noMerge: boolean } }).fake;
    if (!fake || !server.privateWorkspaces) return ctx.skip();
    fake.noMerge = true;
    const alice = await server.person('Alice', 'a@example.com');
    const folder = join(dir.path, 'ssd1', 'data', 'site');
    mkdirSync(folder, { recursive: true });
    const site = await repo('site', 'git@github.com:alice/site.git');
    const desktop = await person('desktop', alice.token);
    note(desktop, folder, 'The site deploys from main');
    note(desktop, site, 'Images live in public/img');
    await until(() => desktop.sync.projects().length >= 2, 'both projects to join');
    await expect(
      desktop.route('/team/merge', {
        from: desktop.memory.project(folder).id,
        into: desktop.memory.project(site).id,
      }),
    ).rejects.toThrow("Your server can't merge projects that sync yet.");
  });
});
