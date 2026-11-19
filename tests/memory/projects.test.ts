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
