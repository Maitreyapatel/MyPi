import { expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeRemote, projectIdentity, remoteOf } from '@mypi/memory';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

test('remote URLs normalize across ssh/https/credentials', () => {
  const expected = 'github.com/me/repo';
  for (const url of [
    'git@github.com:me/repo.git',
    'https://github.com/me/repo',
    'https://user:tok@github.com/me/repo.git',
    'ssh://git@github.com/me/repo',
  ])
    expect(normalizeRemote(url)).toBe(expected);
});

// 0.33: evidence names a change's repository by the same remote a project is keyed by.
test("remoteOf reads a repository's remote: origin, or the only one, never one on this disk", async () => {
  const dir = await tempDir();
  try {
    const repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a' });
    expect(remoteOf(repo)).toBeNull();
    expect(remoteOf(dir.path)).toBeNull();
    // Without the sign-in, and the same for ssh and https: the key a project is matched by.
    git(repo, 'remote', 'add', 'upstream', 'https://ann:made-up@github.com/acme/api.git');
    expect(remoteOf(repo)).toBe('github.com/acme/api');
    expect(projectIdentity(repo).key).toBe(remoteOf(repo));
    // Two remotes and none called origin: there is no telling which one it is.
    git(repo, 'remote', 'add', 'fork', 'git@github.com:bob/api.git');
    expect(remoteOf(repo)).toBeNull();
    git(repo, 'remote', 'add', 'origin', 'git@github.com:Acme/API.git');
    expect(remoteOf(join(repo, '.git'))).toBe(normalizeRemote('git@github.com:Acme/API.git'));
    git(repo, 'remote', 'set-url', 'origin', join(dir.path, 'elsewhere'));
    expect(remoteOf(repo)).toBeNull();
  } finally {
    await dir.cleanup();
  }
});

test('git worktrees of one repo share a project id', async () => {
  const dir = await tempDir();
  try {
    const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
    git(repo, 'worktree', 'add', '-q', join(dir.path, 'wt'), '-b', 'feature');
    const main = projectIdentity(repo);
    const worktree = projectIdentity(join(dir.path, 'wt'));
    expect(main.id).toMatch(/^root:/);
    expect(worktree.id).toBe(main.id);
    expect(worktree.name).toBe('repo');
    git(repo, 'remote', 'add', 'origin', 'git@github.com:me/repo.git');
    expect(projectIdentity(join(dir.path, 'wt')).id).toBe(projectIdentity(repo).id);
    expect(projectIdentity(repo).id).toMatch(/^git:/);
    expect(projectIdentity(dir.path).id).toMatch(/^path:/);
  } finally {
    await dir.cleanup();
  }
});

// Someone began with a plain folder and made it a repository while MyPi ran. It stayed a folder until MyPi was
// restarted, and their notes were filed as notes about them.
test('a new repository is known by its first commit as soon as it has one', async () => {
  const dir = await tempDir();
  try {
    const repo = join(dir.path, 'shop');
    await mkdir(repo);
    expect(projectIdentity(repo).id).toMatch(/^path:/);
    git(repo, 'init', '-q');
    expect(projectIdentity(repo).id).toMatch(/^gitdir:/);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
    const first = projectIdentity(repo);
    expect(first.id).toMatch(/^root:/);
    // The first commit never changes, so later ones ask no more.
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(projectIdentity(repo).id).toBe(first.id);
  } finally {
    await dir.cleanup();
  }
});

// 0.20: a repository without a remote is the same project on every computer, by its first commit.
test('clones without a remote match by their first commit; shallow and empty ones do not', async () => {
  const dir = await tempDir();
  try {
    const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    // A clone from a folder has a remote on this disk: it says nothing elsewhere, so it is ignored.
    git(dir.path, 'clone', '-q', repo, join(dir.path, 'copy'));
    const first = projectIdentity(repo);
    const copy = projectIdentity(join(dir.path, 'copy'));
    expect(first.id).toMatch(/^root:/);
    expect(first.key).toMatch(/^gitroot:[0-9a-f]{40}$/);
    expect(copy.id).toBe(first.id);
    expect(copy.remote).toBeNull();
    // A shallow clone starts its history somewhere else: no first commit to match by.
    git(dir.path, 'clone', '-q', '--depth', '1', `file://${repo}`, join(dir.path, 'shallow'));
    expect(projectIdentity(join(dir.path, 'shallow')).id).toMatch(/^gitdir:/);
    // No commits yet: nothing to match by until the first one.
    git(dir.path, 'init', '-q', join(dir.path, 'empty'));
    expect(projectIdentity(join(dir.path, 'empty')).id).toMatch(/^gitdir:/);
    // One remote with another name counts like origin.
    git(repo, 'remote', 'add', 'upstream', 'https://github.com/acme/tool.git');
    expect(projectIdentity(repo)).toMatchObject({
      remote: 'github.com/acme/tool',
      key: 'github.com/acme/tool',
    });
  } finally {
    await dir.cleanup();
  }
});

// 0.20.2: two copies of one repository without a remote on one computer share its first commit,
// so they are one project, and the second copy's older notes come along (as clones of one remote).
test('a second copy of a repository brings its older project into the shared one', async () => {
  const dir = await tempDir();
  const { Memory, forgetIdentities } = await import('@mypi/memory');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir.path, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
  try {
    const a = await gitRepo(join(dir.path, 'auto-test'), { 'a.txt': 'a' });
    git(dir.path, 'clone', '-q', a, join(dir.path, 'tbench'));
    const b = join(dir.path, 'tbench');
    git(b, 'remote', 'remove', 'origin');
    // Before 0.20 both folders had their own project, by their git folder.
    const older = (cwd: string, text: string) => {
      const id = `gitdir:${cwd.length.toString(16).padStart(16, '0')}`;
      memory.db
        .prepare(
          'INSERT INTO projects(id, name, root, remote, created, last_seen) VALUES (?, ?, ?, NULL, 1, 1)',
        )
        .run(id, cwd.split('/').at(-1)!, cwd);
      memory.items.add(
        { kind: 'project', type: 'fact', project: id, text, source: 'user' },
        'user',
      );
    };
    older(a, 'auto-test runs the eval in 20 minutes');
    older(b, 'tbench keeps its results in runs/');
    forgetIdentities();
    memory.reidentify();
    const one = memory.project(a).id;
    expect(memory.project(b).id).toBe(one);
    const texts = memory.items
      .list({ project: one, kind: 'project', limit: 10 })
      .map((n) => n.text);
    expect(texts.sort()).toEqual([
      'auto-test runs the eval in 20 minutes',
      'tbench keeps its results in runs/',
    ]);
  } finally {
    memory.close();
    await dir.cleanup();
  }
});

// 0.24: a folder known by its path that moved (a disk mounted elsewhere) keeps its notes. A disk
// remount split two real projects (61 notes no longer recalled) until this.
test('a plain folder that moved to another disk keeps its notes; a synced one keeps its id', async () => {
  const dir = await tempDir();
  const { Memory, forgetIdentities, mergeProjects } = await import('@mypi/memory');
  const { mkdirSync, renameSync } = await import('node:fs');
  mkdirSync(join(dir.path, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
  const folder = (disk: string, name: string) => {
    const path = join(dir.path, disk, 'data', 'ann', name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const notes = (id: string) =>
    memory.items.list({ project: id, kind: 'project', limit: 10 }).map((n) => n.text);
  try {
    // A plain folder: its project id is its path, so the move made a new project before.
    const plain = folder('ssd1', 'game');
    const before = memory.project(plain).id;
    expect(before).toMatch(/^path:/);
    memory.remember('Episodes cap at 200 steps', { cwd: plain, kind: 'project', type: 'fact' });
    // A folder that syncs (a linked folder): its id stays, it only gets the new place.
    const synced = folder('ssd1', 'shop');
    const byPath = memory.project(synced).id;
    memory.db
      .prepare(
        'INSERT INTO projects(id, name, root, remote, key, created, last_seen) VALUES (?, ?, ?, NULL, ?, 1, 1)',
      )
      .run('folder:abc', 'shop', synced, 'folder:abc');
    mergeProjects(memory.db, byPath, 'folder:abc', 'it syncs now');
    memory.db
      .prepare(
        "INSERT INTO team_projects(id, project, name, remote, role, joined, personal) VALUES ('p_1', 'folder:abc', 'shop', 'folder:abc', 'owner', 1, 1)",
      )
      .run();
    memory.items.add(
      {
        kind: 'project',
        type: 'fact',
        project: 'folder:abc',
        text: 'Live mode uses its own database',
        source: 'user',
      },
      'user',
    );
    // The disk is mounted somewhere else now.
    renameSync(join(dir.path, 'ssd1'), join(dir.path, 'ssd2'));
    forgetIdentities();
    const moved = memory.project(join(dir.path, 'ssd2', 'data', 'ann', 'game')).id;
    expect(notes(moved)).toEqual(['Episodes cap at 200 steps']);
    const shop = memory.project(join(dir.path, 'ssd2', 'data', 'ann', 'shop')).id;
    expect(shop).toBe('folder:abc');
    expect(notes(shop)).toEqual(['Live mode uses its own database']);
    expect(
      (
        memory.db.prepare("SELECT root FROM projects WHERE id = 'folder:abc'").get() as {
          root: string;
        }
      ).root,
    ).toBe(join(dir.path, 'ssd2', 'data', 'ann', 'shop'));
    // The move is in the journal, so `memory undo` can split them again.
    expect(
      memory.db
        .prepare("SELECT count(*) AS n FROM journal WHERE op = 'merge' AND cause = 'folder moved'")
        .get(),
    ).toEqual({ n: 2 });
    // And back again: the project that syncs has the folder where it is now, not where it was in between.
    renameSync(join(dir.path, 'ssd2'), join(dir.path, 'ssd1'));
    forgetIdentities();
    expect(memory.project(synced).id).toBe('folder:abc');
    expect(memory.db.prepare("SELECT root FROM projects WHERE id = 'folder:abc'").get()).toEqual({
      root: synced,
    });
  } finally {
    memory.close();
    await dir.cleanup();
  }
});

test('no move when the old folder is still there, or when two old folders could be it', async () => {
  const dir = await tempDir();
  const { Memory, forgetIdentities } = await import('@mypi/memory');
  const { mkdirSync, rmSync } = await import('node:fs');
  mkdirSync(join(dir.path, 'vault'), { recursive: true });
  const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
  const folder = (disk: string) => {
    const path = join(dir.path, disk, 'data', 'ann', 'site');
    mkdirSync(path, { recursive: true });
    return path;
  };
  try {
    // A copy on another disk while the first is still there: two projects, as before.
    const a = memory.project(folder('ssd1')).id;
    const b = memory.project(folder('ssd2')).id;
    expect(b).not.toBe(a);
    // Both disks gone, then a third copy: it could be either, so it stays apart.
    rmSync(join(dir.path, 'ssd1'), { recursive: true });
    rmSync(join(dir.path, 'ssd2'), { recursive: true });
    forgetIdentities();
    const c = memory.project(folder('ssd3')).id;
    expect([a, b]).not.toContain(c);
  } finally {
    memory.close();
    await dir.cleanup();
  }
});
