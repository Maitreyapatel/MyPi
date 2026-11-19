import { expect, test } from 'vitest';
import { join } from 'node:path';
import { normalizeRemote, projectIdentity } from '@mypi/memory';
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
