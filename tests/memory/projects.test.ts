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
    expect(main.id).toMatch(/^gitdir:/);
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
