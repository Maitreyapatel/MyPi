// The git helpers evidence is built with (0.33): the branch, a merge base, the paths that differ
// and each path's content id, all read without changing the index, the objects or a file.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  baseOf,
  codeNow,
  contentIds,
  currentBranch,
  filesBetween,
  mergeBase,
  runFiles,
  trackedFiles,
} from '@mypi/research';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let repo: string;
const write = (path: string, content: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
const commit = (message: string) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};
const commitEmpty = (message: string) => git(repo, 'commit', '-q', '--allow-empty', '-m', message);
/**
 * What must stay as it is: the index file, what git says changed, and the stored objects. The
 * status is asked without the lock, or asking would itself rewrite the index.
 */
const state = () => ({
  index: readFileSync(join(repo, '.git/index')).toString('base64'),
  status: execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  }),
  objects: git(repo, 'count-objects', '-v'),
});
const ID = /^[0-9a-f]{40}$/;

beforeEach(async () => {
  dir = await tempDir('mypi-git-');
  repo = await gitRepo(join(dir.path, 'api'), {
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 2;\n',
    'src/gone.ts': 'export const gone = 3;\n',
    'docs/read me.md': '# Read me\n',
    'old name.txt': 'the same text, long enough for git to see a rename\n'.repeat(4),
    '.gitignore': 'dist/\n',
  });
});
afterEach(() => dir.cleanup());

describe('currentBranch and mergeBase', () => {
  it('names the branch, and null when HEAD is detached or there is no repository', async () => {
    expect(await currentBranch(repo)).toBe('main');
    git(repo, 'checkout', '-q', '-b', 'ann/fix-due-dates');
    expect(await currentBranch(join(repo, 'src'))).toBe('ann/fix-due-dates');
    git(repo, 'checkout', '-q', '--detach');
    expect(await currentBranch(repo)).toBeNull();
    expect(await currentBranch(dir.path)).toBeNull();
  });

  it('finds where two branches parted, and null without shared history', async () => {
    const base = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'feature');
    write('src/a.ts', 'export const a = 10;\n');
    const feature = commit('feature');
    git(repo, 'checkout', '-q', 'main');
    write('src/b.ts', 'export const b = 20;\n');
    const main = commit('main moves on');
    expect(await mergeBase(repo, 'main', 'feature')).toBe(base);
    expect(await mergeBase(repo, feature, main)).toBe(base);
    expect(await mergeBase(repo, feature, feature)).toBe(feature);
    git(repo, 'checkout', '-q', '--orphan', 'elsewhere');
    commit('another beginning');
    expect(await mergeBase(repo, 'elsewhere', 'main')).toBeNull();
    expect(await mergeBase(repo, 'main', 'no-such-branch')).toBeNull();
  });
});

describe('filesBetween', () => {
  it('lists the paths that differ between two commits, a rename as both its names', async () => {
    const from = git(repo, 'rev-parse', 'HEAD');
    write('src/a.ts', 'export const a = 10;\n');
    write('docs/read me.md', '# Read me first\n');
    write('src/new file.ts', 'export {};\n');
    write('Ünïcode/naïve*.md', 'x\n');
    write('.mypi/research/speed.md', '# Goal\n');
    unlinkSync(join(repo, 'src/gone.ts'));
    git(repo, 'mv', 'old name.txt', 'new name.txt');
    git(repo, 'add', '-A');
    git(repo, 'add', '-f', '.mypi');
    const to = commit('changes');
    const before = state();
    expect(await filesBetween(repo, from, to)).toEqual([
      'docs/read me.md',
      'new name.txt',
      'old name.txt',
      'src/a.ts',
      'src/gone.ts',
      'src/new file.ts',
      'Ünïcode/naïve*.md',
    ]);
    // From a folder inside the repository the paths are the same: from its root.
    expect(await filesBetween(join(repo, 'src'), from, 'HEAD')).toHaveLength(7);
    expect(await filesBetween(repo, to, to)).toEqual([]);
    expect(state()).toEqual(before);
    await expect(filesBetween(repo, 'no-such-commit', to)).rejects.toThrow(/git diff failed/);
  });

  it('lists what differs from a commit in the working tree, untracked files too', async () => {
    const from = git(repo, 'rev-parse', 'HEAD');
    write('src/a.ts', 'export const a = 10;\n');
    write('src/b.ts', 'export const b = 20;\n');
    git(repo, 'add', 'src/b.ts');
    write('src/b.ts', 'export const b = 200;\n');
    write('notes/an untracked file.md', 'new\n');
    write(' starts with a space.txt', 'x\n');
    write('dist/built.js', 'ignored\n');
    write('.mypi/research/speed.md', '# Goal\n');
    unlinkSync(join(repo, 'src/gone.ts'));
    // The same content with a new time: plain `git diff` would rewrite the index to note it.
    utimesSync(join(repo, 'docs/read me.md'), new Date(), new Date(Date.now() + 5000));
    const before = state();
    expect(await filesBetween(repo, from)).toEqual([
      ' starts with a space.txt',
      'notes/an untracked file.md',
      'src/a.ts',
      'src/b.ts',
      'src/gone.ts',
    ]);
    // Nothing was staged, refreshed or written: `diff()` would have marked the new files, and
    // plain `git diff` would have noted the new time of the file that only looks changed.
    expect(state()).toEqual(before);
    // After a commit, against the commit before it: the same paths, none of them untracked now.
    commit('all of it');
    expect(await filesBetween(repo, from)).toEqual(await filesBetween(repo, from, 'HEAD'));
    expect(await filesBetween(repo, 'HEAD')).toEqual([]);
  });
});

describe('contentIds', () => {
  it("gives each path's blob id at a commit, and '' for a file that is not there", async () => {
    const first = git(repo, 'rev-parse', 'HEAD');
    write('src/a.ts', 'export const a = 10;\n');
    unlinkSync(join(repo, 'src/gone.ts'));
    const second = commit('changes');
    const paths = ['src/a.ts', 'docs/read me.md', 'src/gone.ts', 'never/was.ts', 'src'];
    const before = state();
    const at = await contentIds(repo, paths, second);
    expect(at.map((f) => f.path)).toEqual(paths);
    expect(at.map((f) => f.id)).toEqual([
      git(repo, 'rev-parse', `${second}:src/a.ts`),
      git(repo, 'rev-parse', `${second}:docs/read me.md`),
      '',
      '',
      // A folder is not a file's content.
      '',
    ]);
    const earlier = await contentIds(repo, paths, first);
    expect(earlier[0]!.id).toBe(git(repo, 'rev-parse', `${first}:src/a.ts`));
    expect(earlier[0]!.id).not.toBe(at[0]!.id);
    expect(earlier[1]).toEqual(at[1]);
    expect(earlier[2]!.id).toMatch(ID);
    expect(await contentIds(repo, [], second)).toEqual([]);
    expect(state()).toEqual(before);
  });

  it('gives the id git would store for each file as it is now, and writes nothing', async () => {
    write('src/a.ts', 'export const a = 10;\n');
    write('notes/an untracked file.md', 'new\n');
    write('a "quoted" name.txt', 'q\n');
    write('"starts with a quote.txt', 'q2\n');
    write('two\nlines.txt', 'n\n');
    write('star*.txt', 's\n');
    unlinkSync(join(repo, 'src/gone.ts'));
    mkdirSync(join(repo, 'empty folder'));
    const paths = [
      'src/a.ts',
      'src/b.ts',
      'notes/an untracked file.md',
      'docs/read me.md',
      'a "quoted" name.txt',
      '"starts with a quote.txt',
      'two\nlines.txt',
      'star*.txt',
      'src/gone.ts',
      'never/was.ts',
      'empty folder',
      'src',
    ];
    const before = state();
    const now = await contentIds(repo, paths);
    expect(state()).toEqual(before);
    expect(now.map((f) => f.path)).toEqual(paths);
    const hashed = (path: string) => git(repo, 'hash-object', '--', path);
    expect(now.map((f) => f.id)).toEqual([
      hashed('src/a.ts'),
      git(repo, 'rev-parse', 'HEAD:src/b.ts'),
      hashed('notes/an untracked file.md'),
      git(repo, 'rev-parse', 'HEAD:docs/read me.md'),
      hashed('a "quoted" name.txt'),
      hashed('"starts with a quote.txt'),
      hashed('two\nlines.txt'),
      hashed('star*.txt'),
      '',
      '',
      '',
      '',
    ]);
    expect(now[0]!.id).not.toBe(git(repo, 'rev-parse', 'HEAD:src/a.ts'));
    expect(new Set(now.slice(0, 8).map((f) => f.id)).size).toBe(8);
    // Once committed, the commit holds exactly those ids: the same code, by content.
    const head = commit('all of it');
    expect(await contentIds(repo, paths, head)).toEqual(now);
    expect(await contentIds(join(repo, 'src'), paths)).toEqual(now);
  });

  it('reads a link, line endings and a repository inside this one as git records them', async () => {
    symlinkSync('src/a.ts', join(repo, 'link to a'));
    symlinkSync('nowhere', join(repo, 'broken link'));
    write('.gitattributes', '*.crlf text eol=crlf\n');
    write('windows.crlf', 'one\ntwo\n');
    // A repository of its own inside this one: git records the commit it is at, not its files.
    git(dir.path, 'init', '-q', join(repo, 'vendor/lib'));
    writeFileSync(join(repo, 'vendor/lib/lib.js'), 'module.exports = 1;\n');
    git(join(repo, 'vendor/lib'), 'add', '-A');
    git(join(repo, 'vendor/lib'), 'commit', '-q', '-m', 'lib');
    const lib = git(join(repo, 'vendor/lib'), 'rev-parse', 'HEAD');
    // Quietly: git warns about the repository inside, and about the line endings.
    execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });
    git(repo, 'commit', '-q', '-m', 'links, line endings and a library');
    const head = git(repo, 'rev-parse', 'HEAD');
    // Check the file out again, so it has the line endings its attributes ask for.
    rmSync(join(repo, 'windows.crlf'));
    git(repo, 'checkout', '--', 'windows.crlf');
    expect(readFileSync(join(repo, 'windows.crlf'), 'utf8')).toBe('one\r\ntwo\r\n');
    const paths = ['link to a', 'broken link', 'windows.crlf', 'vendor/lib', 'src/a.ts'];
    const before = state();
    const now = await contentIds(repo, paths);
    expect(now).toEqual(await contentIds(repo, paths, head));
    expect(state()).toEqual(before);
    expect(now[0]!.id).toBe(git(repo, 'rev-parse', 'HEAD:link to a'));
    // The link's id is its target's name, not the content of the file it points at.
    expect(now[0]!.id).not.toBe(now[4]!.id);
    expect(now[1]!.id).toMatch(ID);
    expect(now[3]!.id).toBe(lib);
  });

  it('handles hundreds of paths in a few git calls', async () => {
    const paths = Array.from({ length: 450 }, (_, n) => `src/many/file ${n}.ts`);
    for (const [n, path] of paths.entries()) write(path, `export const n = ${n};\n`);
    const head = commit('many files');
    for (const path of paths.slice(0, 20)) write(path, 'export const n = -1;\n');
    // A stand-in `git` first on the PATH: it writes one line a call, then runs the real one.
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const bin = join(dir.path, 'bin');
    const log = join(dir.path, 'calls.log');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const path = process.env.PATH;
    const calls = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
      writeFileSync(log, '');
      process.env.PATH = `${bin}:${path ?? ''}`;
      try {
        const result = await work();
        return [result, readFileSync(log, 'utf8').split('\n').filter(Boolean).length];
      } finally {
        process.env.PATH = path;
      }
    };
    const [at, forCommit] = await calls(() => contentIds(repo, paths, head));
    const [now, forTree] = await calls(() => contentIds(repo, paths));
    const [changed, forDiff] = await calls(() => filesBetween(repo, head));
    // 450 paths: three groups for `ls-tree`, one `hash-object` for all, and a fixed four to diff.
    expect(forCommit).toBeLessThanOrEqual(4);
    expect(forTree).toBeLessThanOrEqual(2);
    expect(forDiff).toBeLessThanOrEqual(4);
    expect(at).toHaveLength(450);
    expect(at.every((f) => ID.test(f.id))).toBe(true);
    expect(new Set(at.map((f) => f.id)).size).toBe(450);
    expect(changed).toEqual(paths.slice(0, 20).sort());
    // By content id, exactly the changed files differ from the commit.
    const differ = now.filter((f, i) => f.id !== at[i]!.id).map((f) => f.path);
    expect(differ.sort()).toEqual(changed);
  }, 60_000);
});

describe('baseOf', () => {
  it("finds where the work left the default branch: the remote's, then main, then master", async () => {
    const start = git(repo, 'rev-parse', 'HEAD');
    // On the default branch itself the work starts at its tip.
    expect(await baseOf(repo)).toBe(start);
    git(repo, 'checkout', '-q', '-b', 'ann/fix-due-dates');
    write('src/a.ts', 'export const a = 10;\n');
    commit('the fix');
    expect(await baseOf(repo)).toBe(start);
    expect(await baseOf(join(repo, 'src'))).toBe(start);
    // main moves on: the base is still where the branch left it.
    git(repo, 'checkout', '-q', 'main');
    write('src/b.ts', 'export const b = 20;\n');
    const later = commit('main moves on');
    git(repo, 'checkout', '-q', 'ann/fix-due-dates');
    expect(await baseOf(repo)).toBe(start);
    // The remote's default branch comes first: here it is `trunk`, at the later commit.
    git(repo, 'update-ref', 'refs/remotes/origin/trunk', later);
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    git(repo, 'merge', '-q', '--no-edit', 'main');
    expect(await baseOf(repo)).toBe(later);
  });

  it('falls back to master, and is null when no default branch is there', async () => {
    const start = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'branch', '-m', 'main', 'master');
    git(repo, 'checkout', '-q', '-b', 'work');
    commitEmpty('work');
    expect(await baseOf(repo)).toBe(start);
    git(repo, 'branch', '-m', 'master', 'develop');
    expect(await baseOf(repo)).toBeNull();
    expect(await baseOf(dir.path)).toBeNull();
  });
});

describe('codeNow', () => {
  it('reads a change as it is: committed, uncommitted, untracked and deleted files', async () => {
    const start = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'ann/fix-due-dates');
    // Committed on the branch.
    write('src/a.ts', 'export const a = 10;\n');
    const head = commit('the fix');
    // Not committed: a changed file, a staged one changed again, a new file, a deleted file.
    write('src/b.ts', 'export const b = 20;\n');
    git(repo, 'add', 'src/b.ts');
    write('src/b.ts', 'export const b = 200;\n');
    write('tests/due.test.ts', 'test\n');
    unlinkSync(join(repo, 'src/gone.ts'));
    // Ignored files and MyPi's own folder are no part of the change.
    write('dist/built.js', 'ignored\n');
    write('.mypi/research/speed.md', '# Goal\n');
    const before = state();
    const now = await codeNow(join(repo, 'src'));
    expect(now).toEqual({
      branch: 'ann/fix-due-dates',
      head,
      base: start,
      files: [
        { path: 'src/a.ts', id: git(repo, 'rev-parse', 'HEAD:src/a.ts') },
        { path: 'src/b.ts', id: git(repo, 'hash-object', 'src/b.ts') },
        { path: 'src/gone.ts', id: '' },
        { path: 'tests/due.test.ts', id: git(repo, 'hash-object', 'tests/due.test.ts') },
      ],
      total: 4,
      // Some of it is not in the commit: the commit is not what a check would have seen.
      clean: false,
    });
    // The staged content of src/b.ts is not what is there now.
    expect(now!.files[1]!.id).not.toBe(git(repo, 'rev-parse', ':src/b.ts'));
    expect(state()).toEqual(before);

    // All of it committed: the same paths, and the working tree is exactly the commit.
    const all = commit('all of it');
    const committed = await codeNow(repo);
    expect(committed).toMatchObject({ head: all, base: start, total: 4, clean: true });
    expect(committed!.files.map((f) => f.path)).toEqual(now!.files.map((f) => f.path));
    expect(committed!.files).toEqual(
      await contentIds(
        repo,
        committed!.files.map((f) => f.path),
        all,
      ),
    );
    // One untracked file is enough: the commit no longer says it all.
    write('notes.md', 'later\n');
    expect(await codeNow(repo)).toMatchObject({ head: all, total: 5, clean: false });
  });

  it('cuts a long list and still counts every path', async () => {
    git(repo, 'checkout', '-q', '-b', 'many');
    for (let i = 0; i < 12; i++) write(`gen/f${String(i).padStart(2, '0')}.txt`, `${i}\n`);
    const now = await codeNow(repo, 5);
    expect(now!.files.map((f) => f.path)).toEqual([
      'gen/f00.txt',
      'gen/f01.txt',
      'gen/f02.txt',
      'gen/f03.txt',
      'gen/f04.txt',
    ]);
    expect(now).toMatchObject({ total: 12, clean: false });
  });

  it('is null outside a repository, and lists nothing when no base is found', async () => {
    expect(await codeNow(dir.path)).toBeNull();
    expect(await codeNow(join(dir.path, 'no-such-folder'))).toBeNull();
    // A detached HEAD on a repository whose default branch has another name.
    git(repo, 'branch', '-m', 'main', 'develop');
    write('src/a.ts', 'export const a = 10;\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '--detach');
    expect(await codeNow(repo)).toEqual({
      branch: null,
      head,
      base: null,
      files: [],
      total: 0,
      clean: false,
    });
    // A repository with no commit yet.
    const empty = join(dir.path, 'empty');
    mkdirSync(empty);
    git(empty, 'init', '-q');
    expect(await codeNow(empty)).toMatchObject({ head: null, base: null, files: [], clean: false });
  });
});

it('a list of files is whole, however long: what may only be read is chosen from it', async () => {
  const blob = git(repo, 'hash-object', '-w', '--stdin');
  const long = Array.from({ length: 4 }, () => 'd'.repeat(240)).join('/');
  const names = Array.from({ length: 10_000 }, (_, i) => `a${i}/${long}/f`);
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: repo,
    input: names.map((name) => `100644 ${blob}\t${name}\n`).join(''),
  });
  const few = (await trackedFiles(repo)).filter((name) => !name.startsWith('a')).length;
  expect(await trackedFiles(repo)).toHaveLength(10_000 + few);
  expect((await runFiles(repo)).filter((name) => name.startsWith('a'))).toHaveLength(10_000);
});
