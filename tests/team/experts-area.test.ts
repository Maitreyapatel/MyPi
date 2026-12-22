// Who knows an area (0.34, STEP2 R11), as an evidence card names them under "Knows this area":
// teammates who wrote a team rule whose paths meet the changed files, or shared notes naming files
// there. Handbook notes count. Never the person whose work it is. No score and no order of merit:
// by name. It runs on the computer, from the notes it holds.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { areaOf, filesByName, type Expert } from '@mypi/team';
import { startBackend, type Backend } from '../helpers/backend.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Backend;
let ann: Awaited<ReturnType<typeof teamPerson>>;
let bob: Awaited<ReturnType<typeof teamPerson>>;
let chen: Awaited<ReturnType<typeof teamPerson>>;
let repo: string;
const flush = async () => {
  await new Promise((r) => setTimeout(r, 50));
  for (const p of [ann, bob, chen]) p.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  for (const p of [ann, bob, chen, ann, bob, chen]) {
    await p.sync.push();
    await p.sync.pull();
  }
};
const remember = (
  p: typeof ann,
  text: string,
  paths?: string[],
  type: 'convention' | 'fact' = 'convention',
) => p.memory.remember(text, { cwd: repo, type, ...(paths ? { paths } : {}) });
const area = (p: typeof ann, paths: unknown) =>
  p.route<Expert[]>('/team/experts', { paths, project: p.memory.project(repo).id });
const named = (list: Expert[]) => list.map((e) => ({ name: e.name, why: e.why }));
/**
 * A teammate's rule in the team's handbook, as it arrives from the server. The team here has no
 * workspace, so this puts the project in one with a handbook, as a sync would (made after the
 * last sync, which would set the projects back).
 */
function handbookRule(p: typeof ann, author: string, text: string, paths: string[]) {
  const db = p.memory.db;
  const workspace = 't_acme';
  const handbook = `handbook:${workspace}`;
  db.prepare('UPDATE team_projects SET workspace = ? WHERE project = ?').run(
    workspace,
    p.memory.project(repo).id,
  );
  db.prepare(
    `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
     VALUES ('p_handbook', ?, 'Acme handbook', ?, 'member', 1, 0, ?)`,
  ).run(handbook, handbook, workspace);
  const { id } = db.prepare('SELECT id FROM team_users WHERE name = ?').get(author) as {
    id: string;
  };
  p.memory.items.applyRemote(
    'n_handbook1',
    {
      project: handbook,
      text,
      type: 'convention',
      status: 'active',
      supersededBy: null,
      held: false,
      author: id,
      created: Date.now(),
      paths,
    },
    'test',
  );
}

beforeEach(async () => {
  dir = await tempDir();
  server = await startBackend(dir.path);
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const a = await server.person('Ann', 'ann@example.com');
  ann = await teamPerson(dir.path, server.base, 'ann', a.token, repo);
  const shared = await ann.route<{ project: { id: string } }>('/team/share', { cwd: repo });
  const b = await server.person('Bob', 'bob@example.com', {
    project: shared.project.id,
    by: a.token,
  });
  bob = await teamPerson(dir.path, server.base, 'bob', b.token, repo);
  const c = await server.person('Chen', 'chen@example.com', {
    project: shared.project.id,
    by: a.token,
  });
  chen = await teamPerson(dir.path, server.base, 'chen', c.token, repo);
  for (const p of [ann, bob, chen]) await p.sync.sync();
});
afterEach(async () => {
  for (const p of [ann, bob, chen]) {
    p.sync.stop();
    p.memory.close();
  }
  await server.close();
  await dir.cleanup();
});

describe('who knows an area', () => {
  it('teammates with rules or notes for the files, by name; never the person asking', async (ctx) => {
    if (!ann.sync.features.has('note-paths')) return ctx.skip();
    remember(bob, 'Reset the database for each test file.', ['tests/**']);
    remember(bob, 'No sleeps in tests.', ['tests/']);
    remember(bob, 'The pool in src/db/pool.ts leaks under load.', undefined, 'fact');
    remember(ann, 'Name a test after what it checks.', ['tests/**']);
    // A rule with no paths, or for other files, says nothing of this area.
    remember(chen, 'Commit messages say why.');
    remember(chen, 'Docs use plain words.', ['docs/**']);
    await flush();
    // Chen's rule is in the team's handbook, as Ann's computer holds it: it counts too.
    handbookRule(ann, 'Chen', 'Keep fixtures next to their test.', ['**/*.test.ts']);
    const tests = ['tests/db.test.ts', 'tests/unit/a.test.ts'];
    expect(named(await area(ann, tests))).toEqual([
      { name: 'Bob', why: 'wrote 2 rules for tests/' },
      { name: 'Chen', why: 'wrote 1 rule for tests/' },
    ]);
    // Bob asking: Ann is one, and Bob never is. His computer holds no handbook rule of Chen's.
    expect(named(await area(bob, tests))).toEqual([
      { name: 'Ann', why: 'wrote 1 rule for tests/' },
    ]);
    // A note that names a file in its words counts as a note about it.
    expect(named(await area(ann, ['src/db/pool.ts', 'tests/db.test.ts']))).toEqual([
      { name: 'Bob', why: 'wrote 2 rules and shared 1 note about these files' },
      { name: 'Chen', why: 'wrote 1 rule for tests/db.test.ts' },
    ]);
    expect(named(await area(ann, ['src/db/pool.ts']))).toEqual([
      { name: 'Bob', why: 'shared 1 note about src/db/pool.ts' },
    ]);
    expect(await area(ann, ['README.md'])).toEqual([]);
    expect(await area(ann, [])).toEqual([]);
    // A project no team shares: nobody.
    expect(await ann.route('/team/experts', { paths: tests, project: 'git:elsewhere' })).toEqual(
      [],
    );
    // Asked by words, a handbook note now counts too.
    expect(await ann.route('/team/experts', { query: 'fixtures' })).toMatchObject([
      { name: 'Chen', notes: 1 },
    ]);
  });

  it('asked by words, names people by name with why, never the one with most first', async () => {
    for (const text of ['Deploys go out on Tuesday', 'Deploys need the staging check'])
      remember(chen, text);
    remember(chen, 'Never skip a deploy window');
    remember(bob, 'The deploy script lives in tools/');
    remember(ann, 'I run the deploy from main');
    await flush();
    const people = await ann.route<Expert[]>('/team/experts', { query: ' deploy ' });
    expect(named(people)).toEqual([
      { name: 'Bob', why: 'shared 1 note about deploy' },
      { name: 'Chen', why: 'shared 3 notes about deploy' },
    ]);
    remember(ann, 'Releases are tagged after each deploy');
    // Your own come last: you are the one who asks.
    expect(named(await ann.route<Expert[]>('/team/experts', { query: 'deploy' })).at(-1)).toEqual({
      name: 'You',
      why: 'shared 1 note about deploy',
    });
  });

  it('refuses paths that are not a list of file paths', async () => {
    await expect(async () => ann.route('/team/experts', { paths: 'tests/' })).rejects.toThrow(
      'Give "paths" as a list of file paths.',
    );
  });
});

describe('filesByName', () => {
  it('finds a file by its path, a folder of it, or its end, and by nothing else', () => {
    const files = ['src/db/pool.ts', 'src/app.ts', 'pool.ts'];
    const found = (name: string) => filesByName(files).get(name) ?? [];
    expect(found('src/db/pool.ts')).toEqual(['src/db/pool.ts']);
    expect(found('src')).toEqual(['src/db/pool.ts', 'src/app.ts']);
    expect(found('src/db')).toEqual(['src/db/pool.ts']);
    expect(found('db/pool.ts')).toEqual(['src/db/pool.ts']);
    expect(found('pool.ts')).toEqual(['src/db/pool.ts', 'pool.ts']);
    expect(found('sr')).toEqual([]);
    expect(found('ool.ts')).toEqual([]);
    // Each file has two names for each folder it is in, and its own: little to keep.
    expect(filesByName(['a/b/c/d.ts']).size).toBe(7);
  });
});

describe('areaOf', () => {
  it('the folder the files share, the one file, or "these files"', () => {
    expect(areaOf(['tests/db.test.ts', 'tests/unit/a.test.ts'])).toBe('tests/');
    expect(areaOf(['src/db/a.ts', 'src/db/b.ts'])).toBe('src/db/');
    expect(areaOf(['src/db/pool.ts'])).toBe('src/db/pool.ts');
    expect(areaOf(['src/a.ts', 'tests/b.ts'])).toBe('these files');
    expect(areaOf(['README.md', 'LICENSE'])).toBe('these files');
  });
});
