import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { forgetIdentities } from '@mypi/memory';
import { startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// 0.20: projects without a git remote are the same project on every computer too: a repository
// by its first commit, a plain folder once you say it is the same one.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let token: string;
const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
const person = async (name: string) => {
  const made = await teamPerson(dir.path, server.base, name, token, dir.path);
  people.push(made);
  return made;
};
const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error(`timed out waiting for ${what}`);
};
const note = (who: Awaited<ReturnType<typeof person>>, cwd: string, text: string) =>
  who.memory.items.add(
    { kind: 'project', type: 'fact', project: who.memory.project(cwd).id, text, source: 'user' },
    'user',
  );
const notesIn = (who: Awaited<ReturnType<typeof person>>, cwd: string) =>
  who.memory.items
    .list({ project: who.memory.project(cwd).id, kind: 'project', limit: 50 })
    .map((n) => n.text);
beforeEach(async () => {
  dir = await tempDir();
  forgetIdentities();
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  token = (await server.person('Alice', 'a@example.com')).token;
});
afterEach(async () => {
  for (const p of people.splice(0)) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('projects without a git remote', () => {
  it('two clones of a repository without a remote are one project, by its first commit', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const repo = await gitRepo(join(dir.path, 'desk', 'tool'), { 'a.txt': 'a' });
    const clone = join(dir.path, 'lap', 'tool');
    git(dir.path, 'clone', '-q', repo, clone);
    const desktop = await person('desktop');
    note(desktop, repo, 'The tool reads config from tool.toml');
    await until(() => desktop.sync.projects().length > 0, 'the repository to join');
    expect(desktop.sync.projects()[0]!.remote).toMatch(/^gitroot:/);
    await desktop.sync.push();
    const laptop = await person('laptop');
    await laptop.sync.sync();
    expect(notesIn(laptop, clone)).toEqual(['The tool reads config from tool.toml']);
  });

  it('a plain folder asks once on your other computer before it links', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const desk = join(dir.path, 'desk', 'site');
    const lap = join(dir.path, 'lap', 'site');
    const other = join(dir.path, 'lap2', 'site');
    for (const folder of [desk, lap, other]) mkdirSync(folder, { recursive: true });
    const desktop = await person('desktop');
    note(desktop, desk, 'The site builds with npm run build');
    await until(() => desktop.sync.projects().length > 0, 'the folder to join');
    expect(desktop.sync.projects()[0]!.remote).toMatch(/^folder:/);
    // The folder keeps its synced project from now on.
    expect(desktop.memory.project(desk).id).toMatch(/^folder:/);
    await desktop.sync.push();

    const laptop = await person('laptop');
    await laptop.sync.sync();
    // A folder of that name the person says is different: it syncs as its own project.
    await laptop.route('/session/start', { cwd: other });
    const asked = await laptop.route<{ links: { folder: string; name: string }[] }>(
      '/cloud/status',
      { cwd: other },
    );
    expect(asked.links).toMatchObject([{ name: 'site' }]);
    expect(laptop.emitted.some((e) => String(e.message).includes('same as site'))).toBe(true);
    // Nothing joins while the question waits.
    expect(laptop.sync.projects()).toHaveLength(1);
    await laptop.route('/cloud/link', { cwd: other, answer: 'no' });
    note(laptop, other, 'This site is a draft');
    await until(() => laptop.sync.projects().length === 2, 'the other folder to join');
    // The folder that is the same one: asked too, and linked on yes. Its own earlier note joins
    // the project and goes to the server with the next sync (0.20.3).
    await laptop.route('/session/start', { cwd: lap });
    note(laptop, lap, 'The laptop copy deploys with rsync');
    await laptop.route('/cloud/link', { cwd: lap });
    expect(notesIn(laptop, lap).sort()).toEqual([
      'The laptop copy deploys with rsync',
      'The site builds with npm run build',
    ]);
    await laptop.sync.sync();
    await laptop.sync.push();
    expect(server.records().some((r) => r.data.text === 'The laptop copy deploys with rsync')).toBe(
      true,
    );
    expect(notesIn(laptop, other)).toEqual(['This site is a draft']);
    expect((await laptop.route<{ links: unknown[] }>('/cloud/status', {})).links).toEqual([]);
  });

  it('a repository that gets a remote later keeps its notes, on every computer', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const repo = await gitRepo(join(dir.path, 'desk', 'tool'), { 'a.txt': 'a' });
    const clone = join(dir.path, 'lap', 'tool');
    git(dir.path, 'clone', '-q', repo, clone);
    git(clone, 'remote', 'remove', 'origin');
    const desktop = await person('desktop');
    note(desktop, repo, 'Release with make release');
    await until(() => desktop.sync.projects().length > 0, 'the repository to join');
    await desktop.sync.push();
    const laptop = await person('laptop');
    await laptop.sync.sync();
    await laptop.route('/session/start', { cwd: clone });
    expect(notesIn(laptop, clone)).toEqual(['Release with make release']);

    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/tool.git');
    forgetIdentities();
    await desktop.route('/session/start', { cwd: repo });
    await until(
      () => desktop.sync.projects().some((p) => p.remote === 'github.com/acme/tool'),
      'the key to change',
    );
    expect(desktop.sync.projects()).toHaveLength(1);
    expect(notesIn(desktop, repo)).toEqual(['Release with make release']);
    // The laptop's clone still has no remote; its notes follow the project all the same.
    await laptop.sync.sync();
    expect(laptop.sync.projects()).toMatchObject([{ remote: 'github.com/acme/tool' }]);
    forgetIdentities();
    expect(notesIn(laptop, clone)).toEqual(['Release with make release']);
  });

  it('a plain folder that becomes a repository with a remote keeps its notes', async (ctx) => {
    if (!server.privateWorkspaces) return ctx.skip();
    const site = join(dir.path, 'desk', 'site');
    mkdirSync(site, { recursive: true });
    const desktop = await person('desktop');
    note(desktop, site, 'The site builds with npm run build');
    await until(() => desktop.sync.projects().length > 0, 'the folder to join');
    expect(desktop.sync.projects()[0]!.remote).toMatch(/^folder:/);
    await desktop.sync.push();

    await gitRepo(site, { 'a.txt': 'a' });
    git(site, 'remote', 'add', 'origin', 'git@github.com:acme/site.git');
    forgetIdentities();
    await desktop.route('/session/start', { cwd: site });
    await until(
      () => desktop.sync.projects().some((p) => p.remote === 'github.com/acme/site'),
      'the key to change',
    );
    expect(desktop.sync.projects()).toHaveLength(1);
    expect(notesIn(desktop, site)).toEqual(['The site builds with npm run build']);
  });
});
