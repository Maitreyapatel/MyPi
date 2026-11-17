import { lstatSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sha256, UserError } from '@mypi/shared';
import { run } from './process.js';
import { globMatcher } from './spec.js';

const env = () => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? 'MyPi research',
  GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? 'mypi-research@localhost',
  GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? 'MyPi research',
  GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? 'mypi-research@localhost',
});
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return gitWith(cwd, {}, args);
}
/** git with extra environment (e.g. a temporary GIT_INDEX_FILE) and optional stdin. */
export async function gitWith(
  cwd: string,
  extra: NodeJS.ProcessEnv,
  args: string[],
  input?: string,
): Promise<string> {
  const result = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: { ...env(), ...extra },
    timeout: 120_000,
    maxBytes: 8 * 1024 * 1024,
    ...(input !== undefined ? { input } : {}),
  });
  if (result.code !== 0)
    throw new UserError(
      `git ${args[0]} failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`,
    );
  return result.stdout.trim();
}
export async function repoRoot(cwd: string): Promise<string> {
  try {
    return await git(cwd, 'rev-parse', '--show-toplevel');
  } catch {
    throw new UserError(
      'Research needs a git repository.',
      'Run it from inside a git repo (git init if needed).',
    );
  }
}
export async function removeWorktree(repo: string, path: string) {
  await git(repo, 'worktree', 'remove', '--force', path).catch(() => {});
}
/** A worktree with a detached HEAD at `commit` (lanes never hold the result branch). */
export async function addDetachedWorktree(repo: string, path: string, commit: string) {
  await git(repo, 'worktree', 'prune').catch(() => {});
  await git(repo, 'worktree', 'add', '-q', '--detach', '-f', path, commit);
  await seedWorktree(repo, path);
}
/**
 * `cp` flags that copy a tree as it is. GNU cp (Linux) shares file blocks where the filesystem
 * can; macOS ships BSD cp, which does not know `--reflink` and makes a plain copy.
 */
export const copyTreeArgs = (platform: NodeJS.Platform = process.platform) =>
  platform === 'darwin' ? ['-a'] : ['-a', '--reflink=auto'];
/** Copy what the checkout has but git ignores: installed packages (node_modules) and top-level links. */
export async function seedWorktree(repo: string, path: string) {
  const ignored = await git(
    repo,
    'ls-files',
    '-z',
    '-o',
    '-i',
    '--exclude-standard',
    '--directory',
  );
  for (const name of ignored
    .split('\0')
    .filter(Boolean)
    .map((e) => e.replace(/\/$/, ''))) {
    const link = !name.includes('/') && lstatSync(join(repo, name), { throwIfNoEntry: false });
    if (!(/(^|\/)node_modules$/.test(name) || (link && link.isSymbolicLink()))) continue;
    await mkdir(dirname(join(path, name)), { recursive: true });
    const copy = await run('cp', [...copyTreeArgs(), join(repo, name), join(path, name)], {
      timeout: 10 * 60_000,
    });
    if (copy.code !== 0)
      throw new UserError(`Could not copy ${name} into the run's copy: ${copy.stderr.trim()}`);
  }
}
export const readRef = (cwd: string, branch: string) =>
  git(cwd, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`);
/** Compare-and-swap the branch: move it to `next` only if it still points at `prev`. */
export async function moveRef(cwd: string, branch: string, next: string, prev: string) {
  try {
    await git(cwd, 'update-ref', `refs/heads/${branch}`, next, prev);
    return true;
  } catch {
    return false;
  }
}
/**
 * Apply a patch on top of `parent` without touching any worktree (temporary index), and return
 * the new commit, or null if the patch does not apply.
 */
export async function commitOnto(
  cwd: string,
  parent: string,
  patch: string,
  message: string,
): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), 'mypi-index-'));
  const index = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    await gitWith(cwd, index, ['read-tree', parent]);
    try {
      // git() trims output; a patch needs its final newline.
      const body = patch.endsWith('\n') ? patch : `${patch}\n`;
      await gitWith(
        cwd,
        index,
        ['apply', '--cached', '--binary', '--whitespace=nowarn', '-'],
        body,
      );
    } catch {
      return null;
    }
    const tree = await gitWith(cwd, index, ['write-tree']);
    return await gitWith(cwd, index, ['commit-tree', tree, '-p', parent, '-m', message]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export const head = (cwd: string) => git(cwd, 'rev-parse', 'HEAD');
/** Files changed (tracked or new) relative to `base`, as repo-relative paths. */
export async function changedFiles(cwd: string, base: string): Promise<string[]> {
  const tracked = (await git(cwd, 'diff', '--name-only', base)).split('\n');
  const untracked = (await git(cwd, 'ls-files', '--others', '--exclude-standard')).split('\n');
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}
export async function diff(cwd: string, base: string): Promise<string> {
  await git(cwd, 'add', '-A', '-N');
  return git(cwd, 'diff', '--binary', base);
}
export async function commitAll(cwd: string, message: string): Promise<string> {
  await git(cwd, 'add', '-A');
  await git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
  return head(cwd);
}
export async function resetTo(cwd: string, commit: string) {
  await git(cwd, 'reset', '-q', '--hard', commit);
  await git(cwd, 'clean', '-qfd');
}
/** Hash files matching the read-only globs, to detect tampering with the evaluation. */
export async function checksums(cwd: string, globs: string[]): Promise<Map<string, string>> {
  const match = globMatcher(globs);
  const files = (await git(cwd, 'ls-files')).split('\n').filter((f) => f && match(f));
  const sums = new Map<string, string>();
  for (const file of files) {
    try {
      sums.set(file, sha256(await readFile(join(cwd, file))));
    } catch {
      sums.set(file, 'missing');
    }
  }
  return sums;
}
export const sameChecksums = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a].every(([file, sum]) => b.get(file) === sum);
