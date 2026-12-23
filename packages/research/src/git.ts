import { lstatSync } from 'node:fs';
import { copyFile, lstat, mkdtemp, readlink, realpath, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sha256, UserError, type EvidenceFile } from '@mypi/shared';
import { copyInside, readInside } from './inside.js';
import { run } from './process.js';
import { behindLink } from './sandbox.js';
import { globMatcher } from './spec.js';

/**
 * git runs no program that a repository names: no hook, no watcher of files, nothing in a repository inside
 * this one. The person's own filters are another matter: see `foreignCopies`.
 */
const NOTHING_RUNS = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'submodule.recurse=false',
].flatMap((setting) => ['-c', setting]);
/** The copies that hold someone else's commit, with what turns off the person's filters in each. */
const foreignCopies = new Map<string, Awaited<ReturnType<typeof filtersOff>>>();
/** From now on every git call in this copy runs none of the person's filters (0.35). */
export async function holdForeign(repo: string, path: string) {
  foreignCopies.set(path, await filtersOff(repo));
}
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
  return (await gitRaw(cwd, extra, args, input)).trim();
}
/** For a list of files that decides what is guarded: of a very long one, not only the end is kept. */
const WHOLE = 512 * 1024 * 1024;
/** As gitWith, with the output as git wrote it: a list ended by NUL keeps every byte of a name. */
async function gitRaw(
  cwd: string,
  extra: NodeJS.ProcessEnv,
  args: string[],
  input?: string,
  most = 8 * 1024 * 1024,
): Promise<string> {
  const off = foreignCopies.get(cwd);
  const result = await run('git', [...NOTHING_RUNS, ...(off?.args ?? []), ...args], {
    cwd,
    env: { ...env(), ...off?.env, ...extra },
    timeout: 120_000,
    maxBytes: most,
    ...(input !== undefined ? { input } : {}),
  });
  if (result.code !== 0)
    throw new UserError(
      `git ${args[0]} failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`,
    );
  return result.stdout;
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
  foreignCopies.delete(path);
  await git(repo, 'worktree', 'remove', '--force', path).catch(() => {});
}
/**
 * Where a copy holds someone else's commit (0.33, a repeat of a pull request's check; 0.35, a teammate's
 * request): no filter driver runs on its checkout or later, and no link of the person's folder is copied
 * in. (No git hook runs for any copy: `git` turns them off.)
 */
export interface Foreign {
  foreign?: boolean | undefined;
}
/**
 * What turns off every filter driver the person's git config names (`filter.NAME.*`), for the
 * checkout of someone else's commit (0.33). Its `.gitattributes` could pick git-lfs, whose smudge
 * fetches from an address the commit chooses. Each driver gets no smudge, no clean and no process, and
 * is not required: a file is checked out as it is stored, and stored as it is.
 */
export async function filtersOff(
  repo: string,
): Promise<{ args: string[]; env: NodeJS.ProcessEnv }> {
  const listed = await git(repo, 'config', '--get-regexp', '^filter\\.').catch(() => '');
  const names = new Set<string>();
  for (const line of listed.split('\n')) {
    const key = /^filter\.(.+)\.(?:clean|smudge|process|required)(?:\s|$)/i.exec(line);
    if (key) names.add(key[1]!);
  }
  const args = [...names].flatMap((name) => [
    '-c',
    `filter.${name}.smudge=`,
    '-c',
    `filter.${name}.clean=`,
    '-c',
    `filter.${name}.process=`,
    '-c',
    `filter.${name}.required=false`,
  ]);
  return { args, env: { GIT_LFS_SKIP_SMUDGE: '1' } };
}
/** A worktree with a detached HEAD at `commit` (lanes never hold the result branch). */
export async function addDetachedWorktree(
  repo: string,
  path: string,
  commit: string,
  /** `seed` false (0.35): the committed files only, with no installed packages and no links. */
  o: Foreign & { seed?: boolean } = {},
) {
  await git(repo, 'worktree', 'prune').catch(() => {});
  // Someone else's commit: none of the person's filters runs on it (review 3, F4).
  if (o.foreign) await holdForeign(repo, path);
  const off = foreignCopies.get(path) ?? { args: [], env: {} };
  await gitWith(repo, off.env, [
    ...off.args,
    'worktree',
    'add',
    '-q',
    '--detach',
    '-f',
    path,
    commit,
  ]);
  if (o.seed !== false) await seedWorktree(repo, path, o);
}
/**
 * `cp` flags that copy a tree as it is. GNU cp (Linux) shares file blocks where the filesystem
 * can; macOS ships BSD cp, which does not know `--reflink` and makes a plain copy.
 */
export const copyTreeArgs = (platform: NodeJS.Platform = process.platform) =>
  platform === 'darwin' ? ['-a'] : ['-a', '--reflink=auto'];
/** Whether `name` in `path` is there already, or has a link on its way: the commit brought it. */
function takenOrLinked(path: string, name: string): boolean {
  const parts = name.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const at = lstatSync(join(path, ...parts.slice(0, i)), { throwIfNoEntry: false });
    if (!at) return false;
    if (at.isSymbolicLink() || i === parts.length) return true;
  }
  return false;
}
/**
 * Copy what the checkout has but git ignores: installed packages (node_modules) and top-level links. A copy
 * of someone else's commit gets no link: packages behind one are copied themselves.
 */
export async function seedWorktree(repo: string, path: string, o: Foreign = {}) {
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
    const link = !!lstatSync(join(repo, name), { throwIfNoEntry: false })?.isSymbolicLink();
    const packages = /(^|\/)node_modules$/.test(name);
    if (!packages && !(link && !name.includes('/') && !o.foreign)) continue;
    // What the commit has there wins. A link on the way would lead the copy to another place.
    if (takenOrLinked(path, name)) continue;
    const from = link && o.foreign ? behindLink(join(repo, name)) : join(repo, name);
    if (!from) continue;
    await copyInside(from, path, name, async (to) => {
      const copy = await run('cp', [...copyTreeArgs(), from, to], { timeout: 10 * 60_000 });
      if (copy.code !== 0)
        throw new UserError(`Could not copy ${name} into the run's copy: ${copy.stderr.trim()}`);
    });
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
/** The branch that is checked out, or null when HEAD is detached or this is no repository. */
export async function currentBranch(cwd: string): Promise<string | null> {
  return (await git(cwd, 'symbolic-ref', '--short', '-q', 'HEAD').catch(() => '')) || null;
}
/** Whether commit `a` is `b` or one `b` descends from. False when either is unknown. */
export async function isAncestor(cwd: string, a: string, b: string): Promise<boolean> {
  return git(cwd, 'merge-base', '--is-ancestor', a, b).then(
    () => true,
    () => false,
  );
}
/** The full id of a commit, or null when this repository has no such commit. */
export async function commitOf(cwd: string, ref: string): Promise<string | null> {
  return (await git(cwd, 'rev-parse', '--verify', '-q', `${ref}^{commit}`).catch(() => '')) || null;
}
/** The newest commit both `a` and `b` descend from, or null when they share none. */
export async function mergeBase(cwd: string, a: string, b: string): Promise<string | null> {
  return (await git(cwd, 'merge-base', a, b).catch(() => '')) || null;
}
/**
 * The commit a branch's work starts from (0.33): where `head` left the remote's default branch
 * (`origin/HEAD`), else `main`, else `master`, each as the remote has it and then as this
 * repository does. Null when none of them is there, or none shares history with `head`.
 */
export async function baseOf(cwd: string, head = 'HEAD'): Promise<string | null> {
  const remote = await git(cwd, 'symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD').catch(
    () => '',
  );
  for (const ref of [remote, 'origin/main', 'main', 'origin/master', 'master']) {
    const base = ref ? await mergeBase(cwd, ref, head) : null;
    if (base) return base;
  }
  return null;
}
/** The commit work for a teammate starts from (0.35, STEP3 A9): a branch of the remote. */
export interface RemoteBase {
  /** The remote's default branch, or this repository's own when it has no remote. */
  branch: string;
  commit: string;
  /** When that commit was made. */
  at: number;
  /**
   * `fetched`: as the remote has it now. `last`: as this repository last got it from there. `own`: there
   * is no remote, so it is the branch here.
   */
  from: 'fetched' | 'last' | 'own';
}
/**
 * Nobody is asked for a password: a background service has no terminal, and a window that opens by itself
 * would be worse than "could not be reached".
 */
export async function quietRemote(cwd: string): Promise<NodeJS.ProcessEnv> {
  const own =
    process.env.GIT_SSH_COMMAND ||
    process.env.GIT_SSH ||
    (await git(cwd, 'config', '--get', 'core.sshCommand').catch(() => ''));
  return {
    GIT_ASKPASS: 'false',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    ...(own ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
  };
}
/** Every address `git push origin` would send to that a fetch does not read from, as git works them out. */
export async function pushedElsewhere(repo: string): Promise<string[]> {
  const of = async (...how: string[]) =>
    (await git(repo, 'remote', 'get-url', '--all', ...how, 'origin').catch(() => ''))
      .split('\n')
      .filter(Boolean);
  const read = await of();
  return (await of('--push')).filter((url) => !read.includes(url));
}
const BRANCH = /^[\w][\w./+@-]{0,199}$/;
/**
 * The remote's default branch: what `origin` says now when it is asked, else what this repository last
 * heard, else `main` or `master`.
 */
export async function remoteBase(
  repo: string,
  options: { fetch?: boolean } = {},
): Promise<RemoteBase | null> {
  const at = async (ref: string, branch: string, from: RemoteBase['from']) => {
    const said = await git(repo, 'log', '-1', '--format=%H %ct', ref, '--').catch(() => '');
    const [commit, seconds] = said.split(' ');
    return commit && seconds ? { branch, commit, at: Number(seconds) * 1000, from } : null;
  };
  const known = (
    await git(repo, 'symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD').catch(() => '')
  ).replace(/^origin\//, '');
  const guesses = [...new Set([known, 'main', 'master'])].filter((name) => BRANCH.test(name));
  const remote = await git(repo, 'config', '--get', 'remote.origin.url').catch(() => '');
  if (!remote) {
    for (const name of guesses) {
      const found = await at(`refs/heads/${name}`, name, 'own');
      if (found) return found;
    }
    return null;
  }
  if (options.fetch) {
    const env = await quietRemote(repo);
    const heads = await gitWith(repo, env, ['ls-remote', '--symref', 'origin', 'HEAD']).catch(
      () => '',
    );
    const said = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(heads)?.[1];
    for (const name of said && BRANCH.test(said) ? [said] : heads ? guesses : []) {
      const ref = `refs/remotes/origin/${name}`;
      const went = await gitWith(repo, env, [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-recurse-submodules',
        'origin',
        `+refs/heads/${name}:${ref}`,
      ]).then(
        () => true,
        () => false,
      );
      const found = went ? await at(ref, name, 'fetched') : null;
      if (found) return found;
    }
  }
  for (const name of guesses) {
    const found = await at(`refs/remotes/origin/${name}`, name, 'last');
    if (found) return found;
  }
  return null;
}
/**
 * The committed files of a repository: at a commit, or as they are staged here. With their plain names,
 * whatever is in them.
 */
export async function trackedFiles(cwd: string, commit?: string | null): Promise<string[]> {
  const args = commit
    ? ['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit]
    : ['ls-files', '-z'];
  return listed(await gitRaw(cwd, {}, args, undefined, WHOLE));
}
/**
 * Everything but the spec's folder (0.32). The spec and its helper files under `.mypi/` are a
 * run's inputs, read-only in it: MyPi never stages or commits them, so merging a result branch
 * brings none, and never meets the person's own untracked copy.
 */
const NO_INPUTS = ['--', '.', ':(exclude).mypi'];
/**
 * The same for a copy that commands ran in, without the repositories inside it (submodules). git would look
 * into one with git itself, by the settings it finds there, and a command may have written those (0.35).
 */
async function ownFiles(cwd: string): Promise<string[]> {
  const entries = listed(await gitRaw(cwd, {}, ['ls-files', '-s', '-z'], undefined, WHOLE));
  return [
    ...NO_INPUTS,
    ...entries
      .filter((entry) => entry.startsWith('160000 '))
      .map((entry) => `:(exclude,literal)${entry.slice(entry.indexOf('\t') + 1)}`),
  ];
}
/** Files changed (tracked or new) relative to `base`, as repo-relative paths; `.mypi/` aside. */
export async function changedFiles(cwd: string, base: string): Promise<string[]> {
  const own = await ownFiles(cwd);
  const tracked = (await git(cwd, 'diff', '--name-only', base, ...own)).split('\n');
  const untracked = (await git(cwd, 'ls-files', '--others', '--exclude-standard', ...own)).split(
    '\n',
  );
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}
/** Reading only: git takes no lock it can do without. */
const READ_ONLY = { GIT_OPTIONAL_LOCKS: '0' };
const listed = (output: string) => output.split('\0').filter(Boolean);
/**
 * Run `work` on a copy of the index. `git diff` against the working tree notes what it learns of
 * each file in the index it reads, whatever it is told about locks: this way it writes to the
 * copy, and the repository's own index stays byte for byte as it was.
 */
async function withIndexCopy<T>(top: string, work: (env: NodeJS.ProcessEnv) => Promise<T>) {
  const index = resolve(top, await git(top, 'rev-parse', '--git-path', 'index'));
  const dir = await mkdtemp(join(tmpdir(), 'mypi-index-'));
  try {
    const copy = join(dir, 'index');
    // No index yet (nothing was ever added): git reads a missing file as an empty one.
    const info = await stat(index).catch(() => null);
    if (info) {
      await copyFile(index, copy);
      // Git trusts a file's size and time only when the file is older than the index; otherwise
      // it reads the content. A fresh copy would be newer than everything, so a file changed in
      // the very moment it was staged, at the same size, would read as unchanged (racy git).
      // The copy keeps the index's own time, a second earlier: some files are read, none missed.
      const time = info.mtimeMs / 1000 - 1;
      await utimes(copy, time, time);
    }
    return await work({ ...READ_ONLY, GIT_INDEX_FILE: copy });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
/**
 * The paths whose content differs between two commits, or between a commit and the working tree
 * when `to` is left out (tracked and untracked files), `.mypi/` aside. Sorted, from the
 * repository's root. A renamed file is two paths: the old one and the new one. Unlike `diff()`,
 * it leaves the index and the working tree as they are.
 */
export async function filesBetween(cwd: string, from: string, to?: string): Promise<string[]> {
  const top = await git(cwd, 'rev-parse', '--show-toplevel');
  const names = (env: NodeJS.ProcessEnv, ...args: string[]) =>
    gitRaw(top, env, [...args, ...NO_INPUTS]).then(listed);
  const differ = ['diff', '--name-only', '-z', '--no-renames'];
  const paths =
    to !== undefined
      ? await names(READ_ONLY, ...differ, from, to)
      : await withIndexCopy(top, async (index) => [
          ...(await names(index, ...differ, from)),
          ...(await names(index, 'ls-files', '--others', '--exclude-standard', '-z')),
        ]);
  return [...new Set(paths)].sort();
}
/** Paths in groups small enough to pass to one git command. */
function groupsOf(paths: string[], most = 200, bytes = 100_000): string[][] {
  const groups: string[][] = [[]];
  let size = 0;
  for (const path of paths) {
    if (groups.at(-1)!.length >= most || size + path.length > bytes) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(path);
    size += path.length + 1;
  }
  return groups.filter((group) => group.length);
}
/**
 * The git blob id of each path's content, in the order given: at `commit`, or in the working
 * tree as `git add` would store it now. A file that is not there has id ''. A link's id is that
 * of its target's name, and a repository inside this one (a submodule) has its commit's id, as
 * git records both. Nothing is written: not an object, not the index, not a file.
 */
export async function contentIds(
  cwd: string,
  paths: string[],
  commit?: string,
): Promise<EvidenceFile[]> {
  const top = await git(cwd, 'rev-parse', '--show-toplevel');
  const ids = new Map<string, string>();
  if (commit !== undefined) {
    for (const group of groupsOf([...new Set(paths)])) {
      const entries = listed(
        await gitRaw(top, READ_ONLY, ['ls-tree', '-z', '--full-tree', commit, '--', ...group]),
      );
      for (const entry of entries) {
        // `<mode> <type> <id>\t<path>`: a folder (tree) is not a file's content.
        const tab = entry.indexOf('\t');
        const [, type, id] = entry.slice(0, tab).split(' ');
        if (type !== 'tree' && id) ids.set(entry.slice(tab + 1), id);
      }
    }
    return paths.map((path) => ({ path, id: ids.get(path) ?? '' }));
  }
  const hash = (args: string[], input?: string) =>
    gitRaw(top, READ_ONLY, ['hash-object', ...args], input).then((out) => out.trim().split('\n'));
  const files: string[] = [];
  for (const path of new Set(paths)) {
    const stat = await lstat(join(top, path)).catch(() => null);
    if (!stat) continue;
    if (stat.isSymbolicLink())
      ids.set(path, (await hash(['--stdin'], await readlink(join(top, path))))[0] ?? '');
    else if (stat.isDirectory()) {
      // Only a folder with a repository of its own: git asked in a plain folder answers for ours.
      const own = await lstat(join(top, path, '.git')).catch(() => null);
      if (own)
        ids.set(path, await git(join(top, path), 'rev-parse', '--verify', 'HEAD').catch(() => ''));
    } else if (stat.isFile()) files.push(path);
  }
  // One call for every file, one name a line. Git reads a line that starts with a quote as a
  // quoted name and drops a line's last carriage return, so such names are asked one by one.
  const lines = files.filter((path) => !/[\n\r]/.test(path) && !path.startsWith('"'));
  if (lines.length) {
    const answers = await hash(['--stdin-paths'], lines.map((path) => `${path}\n`).join('')).catch(
      () => null,
    );
    if (answers?.length === lines.length) lines.forEach((path, i) => ids.set(path, answers[i]!));
  }
  // A file that went away or cannot be read meanwhile fails the whole call: ask the rest singly.
  for (const path of files)
    if (!ids.has(path)) ids.set(path, (await hash(['--', path]).catch(() => ['']))[0] ?? '');
  return paths.map((path) => ({ path, id: ids.get(path) ?? '' }));
}
/** The code in a folder as it is at one moment: what a check that just ended saw (0.33). */
export interface CodeNow {
  branch: string | null;
  /** The commit checked out, and the one the branch's work starts from (`baseOf`). */
  head: string | null;
  base: string | null;
  /**
   * The paths that differ from `base`, committed or not, in path order, each with the id of its
   * content now: at most `most` of them. `total` counts them all. Both are empty with no base.
   */
  files: EvidenceFile[];
  total: number;
  /** The working tree is exactly `head`: nothing uncommitted, no untracked file. */
  clean: boolean;
}
/**
 * Read the code as it is now, for evidence: the branch, HEAD, where the branch left the default
 * branch, and every path changed since, with its content's id. Null when the folder is no git
 * repository. It reads only: not the index, not an object, not a file is written.
 *
 * `from` compares with that commit in place of `baseOf`, such as the base a record names, so
 * two lists of files start from the same commit. One this repository lacks is not used.
 */
export async function codeNow(
  cwd: string,
  most = 200,
  from?: string | null,
): Promise<CodeNow | null> {
  const top = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => '');
  if (!top) return null;
  const head = (await git(top, 'rev-parse', '--verify', '-q', 'HEAD').catch(() => '')) || null;
  const base = head ? ((from ? await commitOf(top, from) : null) ?? (await baseOf(top))) : null;
  const paths = base ? await filesBetween(top, base) : [];
  return {
    branch: await currentBranch(top),
    head,
    base,
    files: await contentIds(top, paths.slice(0, most)),
    total: paths.length,
    clean: head !== null && (await filesBetween(top, head)).length === 0,
  };
}
/**
 * The code at one commit, as `codeNow` reads the working tree: every path that differs between
 * `base` and `commit`, with its content's id at `commit`, at most `most` of them. It reads only.
 */
export async function codeAt(
  cwd: string,
  commit: string,
  base: string,
  most = 200,
): Promise<{ head: string; files: EvidenceFile[]; total: number }> {
  const paths = await filesBetween(cwd, base, commit);
  return {
    head: commit,
    files: await contentIds(cwd, paths.slice(0, most), commit),
    total: paths.length,
  };
}
/** The change since `base`, `.mypi/` aside. */
export async function diff(cwd: string, base: string): Promise<string> {
  await git(cwd, 'add', '-A', '-N', ...(await ownFiles(cwd)));
  // Asked again: a repository that was made there is one of these now.
  const own = await ownFiles(cwd);
  return git(cwd, 'diff', '--binary', '--no-ext-diff', '--no-textconv', base, ...own);
}
/** Commit everything but `.mypi/`. */
export async function commitAll(cwd: string, message: string): Promise<string> {
  await git(cwd, 'add', '-A', ...(await ownFiles(cwd)));
  await git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
  return head(cwd);
}
/** Tracked files, and the run's inputs under `.mypi/`, which are never committed (0.32). */
export async function runFiles(cwd: string): Promise<string[]> {
  const tracked = (await gitRaw(cwd, {}, ['ls-files'], undefined, WHOLE)).split('\n');
  const inputs = (await git(cwd, 'ls-files', '--others', '--', '.mypi')).split('\n');
  return [...new Set([...tracked, ...inputs].filter(Boolean))];
}
export async function resetTo(cwd: string, commit: string) {
  await git(cwd, 'reset', '-q', '--hard', commit);
  // Twice: a repository that a command made there goes too.
  await git(cwd, 'clean', '-qffd');
}
/** What a file is now: its content, or where a link leads and what is there inside the copy. */
async function sumOf(cwd: string, file: string): Promise<string> {
  const link = await readlink(join(cwd, file)).catch(() => null);
  if (link === null) {
    const text = await readInside(cwd, file, Infinity).catch(() => null);
    return text ? sha256(text) : 'missing';
  }
  const root = await realpath(cwd);
  const real = await realpath(join(cwd, file)).catch(() => '');
  const text = real.startsWith(`${root}/`)
    ? await readInside(root, real.slice(root.length + 1), Infinity).catch(() => null)
    : null;
  return sha256(`${link}\0${text ? sha256(text) : 'missing'}`);
}
/** Hash files matching the read-only globs, to detect tampering with the evaluation. */
export async function checksums(cwd: string, globs: string[]): Promise<Map<string, string>> {
  const match = globMatcher(globs);
  const files = (await runFiles(cwd)).filter((f) => match(f));
  const sums = new Map<string, string>();
  for (const file of files) sums.set(file, await sumOf(cwd, file));
  return sums;
}
export const sameChecksums = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a].every(([file, sum]) => b.get(file) === sum);
