// 0.34.2: what is committed, or made by a command, never leads out of a copy. Teammates commit to the projects
// a run works in. Made-up files in temporary folders only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { addDetachedWorktree, copySupport } from '@mypi/research';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const NAME = 'two';
const FILES = {
  'src/a.js': 'exports.a = 1;\n',
  'package.json': '{ "scripts": { "test": "node src/a.js" } }\n',
};
const old = { HOME: process.env.HOME, PATH: process.env.PATH };
let dir: Awaited<ReturnType<typeof tempDir>>;
let home: string;
/** What the projects's people have, and Ben's folder of it. */
let origin: string;
let repo: string;
const put = (path: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
};
/** Commit to the project what `make` puts there, and have it in Ben's folder too. */
const commit = (make: (at: string) => void) => {
  make(origin);
  git(origin, 'add', '-A', '-f');
  git(origin, 'commit', '-q', '-m', 'more');
  git(repo, 'pull', '-q', 'origin', 'main');
};
beforeEach(async () => {
  dir = await tempDir('mypi-links-');
  home = join(dir.path, 'home');
  mkdirSync(home);
  process.env.HOME = home;
  origin = await gitRepo(join(dir.path, 'origin'), FILES);
  repo = join(home, 'work/api');
  mkdirSync(dirname(repo));
  git(dir.path, 'clone', '-q', origin, repo);
  put(join(home, 'work/other/plan.txt'), 'ANOTHER PROJECT\n');
  put(join(home, '.ssh/id_made_up'), 'A MADE-UP KEY\n');
});
afterEach(async () => {
  Object.assign(process.env, old);
  await dir.cleanup();
});

describe('packages of the person’s folder', () => {
  const lane = () => join(dir.path, 'lane');
  it('are not copied through a link the project committed on the way', async () => {
    commit((at) => {
      put(join(at, '.gitignore'), 'node_modules\n');
      put(join(at, 'packages/a/x.js'), '');
    });
    put(join(repo, 'packages/a/node_modules/dep/index.js'), 'PACKAGE');
    put(join(repo, 'node_modules/dep/index.js'), 'PACKAGE');
    // The remote is newer than his folder.
    rmSync(join(origin, 'packages/a'), { recursive: true });
    symlinkSync(join(home, 'work/other'), join(origin, 'packages/a'));
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'a link');
    git(repo, 'fetch', '-q', 'origin');
    for (const foreign of [true, false]) {
      await addDetachedWorktree(repo, lane(), git(repo, 'rev-parse', 'origin/main'), { foreign });
      expect(existsSync(join(home, 'work/other/node_modules'))).toBe(false);
      expect(existsSync(join(lane(), 'node_modules/dep/index.js'))).toBe(true);
      git(repo, 'worktree', 'remove', '--force', lane());
    }
  });
});

describe('what MyPi itself writes into a copy', () => {
  it('the helper files of a run go through no link that is committed', async () => {
    const his = join(home, '.config', 'made-up');
    put(join(his, 'research', NAME, 'helper.js'), 'HIS OWN\n');
    // His folder has the files; the newest commit has a link in their place.
    put(join(repo, '.mypi/research', NAME, 'helper.js'), 'a helper\n');
    symlinkSync(his, join(origin, '.mypi'));
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'a link');
    git(repo, 'fetch', '-q', 'origin');
    const lane = join(dir.path, 'lane');
    await addDetachedWorktree(repo, lane, git(repo, 'rev-parse', 'origin/main'));
    await copySupport(repo, lane, NAME);
    expect(readFileSync(join(lane, '.mypi/research', NAME, 'helper.js'), 'utf8')).toBe(
      'a helper\n',
    );
    expect(readFileSync(join(his, 'research', NAME, 'helper.js'), 'utf8')).toBe('HIS OWN\n');
  });
});
