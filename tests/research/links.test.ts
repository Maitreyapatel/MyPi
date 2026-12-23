// 0.35: what is committed, or made by a command, never leads out of a copy. Teammates commit to the projects
// a run works in, and one who asks for work may commit first. Made-up files in temporary folders only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

import { dirname, join } from 'node:path';

import {
  addDetachedWorktree,
  bwrapAvailable,
  copySupport,
  tryCheck,
  workSpec,
  type SandboxConfig,
  type WorkSpecInput,
} from '@mypi/research';

import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const NAME = 'request-1a2b3c4d5e';
const FILES = {
  'src/a.js': 'exports.a = 1;\n',
  'package.json': '{ "scripts": { "test": "node src/a.js" } }\n',
};
const CHECK = 'grep -q "a = 2" src/a.js';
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

const sandbox =
  (more: Partial<SandboxConfig> = {}) =>
  (copy: string): SandboxConfig => ({
    isolation: bwrapAvailable() ? 'bwrap' : 'worktree',
    worktree: copy,
    readOnly: [],
    data: [],
    network: false,
    cache: join(dir.path, 'cache'),
    protect: [],
    gitCommonDir: join(repo, '.git'),
    ...more,
  });
const specOf = ({ check = CHECK, ...patch }: Partial<WorkSpecInput> = {}) => {
  const { spec } = workSpec({
    name: NAME,
    goal: 'It is two.',
    check: CHECK,
    files: ['src/**'],
    tests: null,
    network: false,
    ...patch,
  });
  // The names of temporary folders in it may read as a key, which a plan would not take.
  spec.metric.command = check;
  return spec;
};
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
  const TEST = {
    name: 'config',
    text: 'require("../../../src/a.js").a === 2 || process.exit(1);\n',
  };
  const places = [
    '.mypi',
    '.mypi/research',
    `.mypi/research/${NAME}`,
    `.mypi/research/${NAME}/config`,
  ];
  for (const isolation of [...(bwrapAvailable() ? ['bwrap' as const] : []), 'worktree' as const])
    it(`a request’s test goes through no link that is committed (${isolation})`, async () => {
      for (const place of places) {
        // A folder of his, laid out as the path would need it.
        const rest = `.mypi/research/${NAME}/config`.slice(place.length + 1);
        const his = join(home, '.config', 'made-up');
        put(join(his, rest), 'HIS OWN\n');
        commit((at) => {
          mkdirSync(dirname(join(at, place)), { recursive: true });
          symlinkSync(his, join(at, place));
        });
        const said = await tryCheck({
          repo,
          commit: git(repo, 'rev-parse', 'origin/main'),
          spec: specOf({ check: `node .mypi/research/${NAME}/config` }),
          test: TEST,
          path: join(dir.path, 'worktrees/trial'),
          sandbox: sandbox({ isolation, path: [dirname(process.execPath)] }),
        });
        expect([place, said.state, said.tail]).toEqual([place, 'fails', '']);
        expect(readFileSync(join(his, rest), 'utf8')).toBe('HIS OWN\n');
        rmSync(his, { recursive: true });
        commit((at) => rmSync(join(at, '.mypi'), { recursive: true }));
      }
    }, 60_000);
  it('nor through one that the check of a moment ago put there', async () => {
    const said = await tryCheck({
      repo,
      commit: git(repo, 'rev-parse', 'origin/main'),
      spec: specOf({
        check: `rm -rf .mypi; mkdir .mypi; ln -s ${home}/work .mypi/research; mkdir -p ${home}/work/${NAME}; echo mine > ${home}/work/${NAME}/config; false`,
        tests: 'true',
      }),
      test: TEST,
      path: join(dir.path, 'worktrees/trial'),
      sandbox: sandbox({ isolation: 'worktree' }),
      tests: true,
    });
    expect(said.state).toBe('fails');
    expect(readFileSync(join(home, 'work', NAME, 'config'), 'utf8')).toBe('mine\n');
  });
  it('the helper files of one’s own run neither, and the run goes on', async () => {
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
