import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  changeProject,
  Items,
  memoryMap,
  mergeProjects,
  moveNote,
  openDb,
  projectHub,
  projectIdentity,
  renameProject,
  resolveProject,
  upsertProject,
  type Db,
} from '@mypi/memory';
import { isTemporary, projectLabels, projectSuggestions } from '@mypi/shared';
import { git, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let db: Db;
let items: Items;
beforeEach(async () => {
  dir = await tempDir('mypi-merge-');
  db = openDb(join(dir.path, 'mypi.sqlite'));
  items = new Items(db);
});
afterEach(async () => {
  db.close();
  await dir.cleanup();
});
const project = (id: string, name: string, root: string | null, seen = 1) =>
  db
    .prepare('INSERT INTO projects(id, name, root, created, last_seen) VALUES (?, ?, ?, 1, ?)')
    .run(id, name, root, seen);
const note = (scope: string, text: string) =>
  items.add({ kind: 'project', type: 'convention', project: scope, text, source: 'user' }, 'test');
const where = (table: string, column: string, id: number | string) =>
  (db.prepare(`SELECT ${column} AS v FROM ${table} WHERE id = ?`).get(id) as { v: string }).v;

test('one folder, one project: git init and then a remote fold the older project into the new one', async () => {
  const folder = join(dir.path, 'app');
  await mkdir(folder);
  const plain = upsertProject(db, projectIdentity(folder));
  const kept = note(plain, 'Use tabs in this app.');
  git(folder, 'init', '-q');
  const gitdir = upsertProject(db, projectIdentity(folder));
  git(folder, 'remote', 'add', 'origin', 'git@github.com:me/app.git');
  const remote = upsertProject(db, projectIdentity(folder));
  expect([plain, gitdir, remote].map((id) => id.split(':')[0])).toEqual(['path', 'gitdir', 'git']);
  expect(items.require(kept.id).project).toBe(remote);
  expect(resolveProject(db, plain)).toBe(remote);
  expect(projectHub(db, plain).scope).toBe(remote);
  // A note saved under a stale id (a running worker, an old proposal) lands in the new project.
  expect(note(plain, 'Run make check before pushing.').project).toBe(remote);
  const merges = items.journal(20).filter((e) => e.op === 'merge');
  expect(merges.map((e) => e.cause)).toEqual(['same folder', 'same folder']);
  expect(merges.map((e) => String(e.before!.text))).toEqual([
    'app: merged its project from before the remote was added (1 note).',
    'app: merged its project from before git init (1 note).',
  ]);
  // Seeing the folder again changes nothing.
  expect(upsertProject(db, projectIdentity(folder))).toBe(remote);
});

test('a merge moves notes, topics, sessions, episodes and runs, and undo splits them for good', () => {
  project('path:old', 'Shop', '/mnt/disk1/work/acme/Shop');
  project('git:new', 'shop', '/mnt/disk2/work/acme/Shop', 5);
  const a = note('path:old', 'Build with pnpm.');
  const b = note('git:new', 'Tests need Docker.');
  const topic = Number(
    (
      db
        .prepare(
          "INSERT INTO topics(scope, name, created, updated) VALUES ('path:old', 'Builds', 1, 1) RETURNING id",
        )
        .get() as { id: number }
    ).id,
  );
  moveNote(db, items, a.id, topic);
  db.prepare("INSERT INTO sessions(id, file, project) VALUES ('s1', 'f', 'path:old')").run();
  const episode = Number(
    db
      .prepare(
        "INSERT INTO episodes(project, session, source, summary) VALUES ('path:old', 's1', 'extract', 'built it')",
      )
      .run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
     VALUES ('t1', 'speed', 'path:old', '/r', 's', 'h', '{}', 'loop', 'done', 'worktree', 1)`,
  ).run();
  db.prepare(
    "INSERT INTO curation(scope, summary, curated_at, full_at) VALUES ('git:new', '[]', 9, 9)",
  ).run();
  const { batch, text } = changeProject(db, { action: 'merge', from: 'path:old', into: 'git:new' });
  expect(text).toBe('Merged Shop · disk1 into shop · disk2 (1 note).');
  expect(where('items', 'project', a.id)).toBe('git:new');
  expect(where('topics', 'scope', topic)).toBe('git:new');
  expect(where('sessions', 'project', 's1')).toBe('git:new');
  expect(where('episodes', 'project', episode)).toBe('git:new');
  expect(where('tasks', 'project', 't1')).toBe('git:new');
  expect(db.prepare("SELECT curated_at FROM curation WHERE scope = 'git:new'").get()).toEqual({
    curated_at: null,
  });
  expect(projectHub(db, 'git:new').notes).toBe(2);
  expect(projectHub(db, 'git:new').groups[0]!.notes.map((n) => n.projectName)).toEqual(['shop']);
  // A note corrected after the merge stays where it is now.
  const corrected = items.supersede(b.id, 'Tests need Docker 24.', 'user correction');
  items.undo(batch);
  expect(where('items', 'project', a.id)).toBe('path:old');
  expect(where('topics', 'scope', topic)).toBe('path:old');
  expect(where('tasks', 'project', 't1')).toBe('path:old');
  expect(where('items', 'project', corrected.id)).toBe('git:new');
  expect(resolveProject(db, 'path:old')).toBe('path:old');
  // Undoing keeps the pair apart: no more suggestion.
  expect(memoryMap(db).suggestions).toEqual([]);
});

test('a team project takes in a personal one but is never merged away; its notes stay unshared', () => {
  project('git:team', 'api', '/w/api');
  project('path:mine', 'api', '/x/api');
  db.prepare(
    "INSERT INTO team_projects(id, project, name, remote, role, joined) VALUES ('t', 'git:team', 'api', 'r', 'member', 1)",
  ).run();
  note('git:team', 'The api deploys on Fridays.');
  const mine = note('path:mine', 'Old notes about the api.');
  expect(() => mergeProjects(db, 'git:team', 'path:mine', 'user')).toThrow(/can't be merged away/);
  expect(() => mergeProjects(db, 'path:mine', 'path:mine', 'user')).toThrow(/two different/);
  expect(memoryMap(db).suggestions).toEqual([
    { from: 'path:mine', into: 'git:team', why: 'Same name.' },
  ]);
  const { batch } = mergeProjects(db, 'path:mine', 'git:team', 'user');
  expect(items.require(mine.id)).toMatchObject({ project: 'git:team', share: 'local' });
  // A note shared since the merge stays in the team project when the merge is undone.
  const shared = note('path:mine', 'Run the api with make dev.');
  db.prepare("UPDATE items SET share = 'shared' WHERE id = ?").run(shared.id);
  items.undo(batch);
  expect(items.require(mine.id).project).toBe('path:mine');
  expect(items.require(shared.id).project).toBe('git:team');
});

test('rename shows everywhere and undo restores the folder name', () => {
  project('path:w', 'shop-site', '/work/acme/shop-site');
  const n = note('path:w', 'Pages are plain HTML.');
  const { batch } = renameProject(db, 'path:w', 'Website');
  expect(items.list({ project: 'path:w' })[0]!.projectName).toBe('Website');
  expect(items.require(n.id).projectName).toBe('Website');
  expect(memoryMap(db).projects[0]!.name).toBe('Website');
  items.undo(batch);
  expect(memoryMap(db).projects[0]!.name).toBe('shop-site');
});

test('labels tell same-named projects apart; suggestions pick the project to keep', () => {
  const rows = [
    {
      id: 'path:1',
      name: 'shop-site',
      root: '/mnt/disk1/work/acme/shop-site',
      remote: null,
      missing: true,
      notes: 6,
    },
    {
      id: 'path:2',
      name: 'shop-site',
      root: '/mnt/disk2/work/acme/shop-site',
      remote: null,
      notes: 8,
    },
    {
      id: 'git:3',
      name: 'shop',
      root: '/mnt/disk2/work/acme/Shop',
      remote: 'github.com/me/shop',
      notes: 204,
    },
    { id: 'path:4', name: 'Shop', root: '/mnt/disk1/work/acme/Shop', remote: null, notes: 11 },
    { id: 'path:5', name: 'sam', root: '/home/sam', remote: null },
    { id: 'legacy:x', name: 'imported project', root: null, remote: null },
    { id: 'git:6', name: 'api', root: '/a/api', remote: 'github.com/acme/api' },
    { id: 'git:7', name: 'api', root: '/a/api2/x', remote: 'github.com/other/api', label: null },
  ];
  const labels = projectLabels(rows, '/home/sam');
  expect([...labels.values()]).toEqual([
    'shop-site · disk1',
    'shop-site · disk2',
    'shop · disk2',
    'Shop · disk1',
    'Home folder',
    'From an earlier version',
    'api · api',
    'api · api2',
  ]);
  expect(projectLabels([{ ...rows[0]!, label: 'Old site' }, rows[1]!], '/h').get('path:1')).toBe(
    'Old site',
  );
  expect(projectSuggestions(rows.slice(0, 4), new Set(), '/home/sam')).toEqual([
    { from: 'path:1', into: 'path:2', why: 'Same folder on another disk.' },
    { from: 'path:4', into: 'git:3', why: 'Same folder on another disk.' },
  ]);
  expect(projectSuggestions(rows.slice(6), new Set(), '/h')).toEqual([
    { from: 'git:7', into: 'git:6', why: 'Same name.' },
  ]);
  // 0.24: a project that syncs keeps its id; when both sync, Merge is shown but blocked.
  const moved = [{ ...rows[0]!, synced: true }, { ...rows[1]! }];
  expect(projectSuggestions(moved, new Set(), '/h')).toEqual([
    { from: 'path:2', into: 'path:1', why: 'Same folder on another disk.' },
  ]);
  const both = [
    { ...rows[0]!, synced: true },
    { ...rows[1]!, synced: true },
  ];
  expect(projectSuggestions(both, new Set(), '/h')).toEqual([
    {
      from: 'path:1',
      into: 'path:2',
      why: 'Same folder on another disk.',
      blocked: expect.stringContaining('sync with your server'),
    },
  ]);
});

test('the map hides empty projects, temporary folders and runs-only projects', () => {
  project('path:real', 'shop', '/code/shop', 3);
  project('path:tmp', 'toy', join(tmpdir(), 'toy'), 2);
  project('path:runs', 'bench', '/code/bench', 1);
  project('path:empty', 'nothing', '/code/nothing');
  note('path:real', 'Deploy with fly.');
  note('path:tmp', 'Toy note.');
  db.prepare(
    `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
     VALUES ('t1', 'speed', 'path:runs', '/r', 's', 'h', '{}', 'loop', 'done', 'worktree', 1)`,
  ).run();
  const map = memoryMap(db, '/home/me/MyPi/Personal');
  expect(map.profile.name).toBe('About you');
  expect(map.projects.map((p) => p.name)).toEqual(['shop']);
  expect(map.hidden.map((p) => p.name)).toEqual(['toy', 'bench']);
  // A memory kept in a temporary folder (tests, demos) shows everything.
  expect(memoryMap(db, join(tmpdir(), 'vault')).projects.map((p) => p.name)).toEqual([
    'shop',
    'toy',
  ]);
  expect(isTemporary(join(tmpdir(), 'x'), '/home/me/vault')).toBe(true);
  expect(isTemporary('/code/x', '/home/me/vault')).toBe(false);
});

test('a note moves only to a topic of its own project', () => {
  project('path:a', 'a', '/a');
  project('path:b', 'b', '/b');
  const n = note('path:a', 'Use tabs.');
  const other = Number(
    (
      db
        .prepare(
          "INSERT INTO topics(scope, name, created, updated) VALUES ('path:b', 'Style', 1, 1) RETURNING id",
        )
        .get() as { id: number }
    ).id,
  );
  expect(() => moveNote(db, items, n.id, other)).toThrow(/another project/);
});
