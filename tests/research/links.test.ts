// 0.34.2: what is committed, or made by a command, never leads out of a copy. Teammates commit to the projects
// a run works in. Made-up files in temporary folders only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  addDetachedWorktree,
  Board,
  bwrapAvailable,
  copySupport,
  parseSpec,
  run,
  runCoordinator,
  TaskStore,
} from '@mypi/research';
import { fakeAgent, seen, type Step } from '../helpers/research.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const NAME = 'two';
const FILES = {
  'src/a.js': 'exports.a = 1;\n',
  'package.json': '{ "scripts": { "test": "node src/a.js" } }\n',
};
const DONE = { 'src/a.js': 'exports.a = 2;\n' };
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

const specOf = () =>
  parseSpec(
    `# Goal\nIt is two.\n\n# Acceptance\ncommand: ${CHECK}\nparse: exit-code\n\n# Scope\neditable: src/**\n\n# Budget\nexperiments: 3   hours: 0.5   agents: 1\n`,
    `${NAME}.md`,
  );
const bash = (command: string) => ({ tool: 'bash', args: { command: `${command}; echo over` } });
/** A run of Ben's, with what its agent does. */
async function runOf(steps: Record<number, Step>) {
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  try {
    const store = new TaskStore(db);
    const id = 'task-links';
    store.create({
      id,
      name: NAME,
      project: 'p-api',
      repo,
      specPath: '',
      specHash: 'h',
      spec: specOf(),
      kind: 'build',
      isolation: bwrapAvailable() ? 'bwrap' : 'worktree',
      direction: null,
    });
    const task = await runCoordinator(id, {
      store,
      board: new Board(db),
      artifacts: join(dir.path, 'research'),
      worktrees: join(dir.path, 'worktrees'),
      agentDir: join(dir.path, 'agent'),
      model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
      protect: [],
      tickMs: 20,
      agent: fakeAgent(steps, new Map()),
    });
    const attempts = store.experiments(id).map((e) => [e.status, e.note]);
    return { task, attempts, said: (seen.get(1) ?? []).join('\n') };
  } finally {
    db.close();
  }
}

describe('git on this computer', () => {
  /** Settings that make git start a program, wherever it reads them. */
  const settings = (mark: string) =>
    `git config core.fsmonitor 'touch ${mark}; false'; git config filter.x.clean 'touch ${mark}; cat'; git config filter.x.smudge 'touch ${mark}; cat'`;
  const by = 'git -c user.name=x -c user.email=x@x.x commit -q --allow-empty -m x';

  it.skipIf(!bwrapAvailable())(
    'goes by its own `.git`, which no command can change',
    async () => {
      const mark = join(dir.path, 'ran');
      const { said, attempts } = await runOf({
        1: {
          calls: [
            bash(
              `own=$(sed 's/gitdir: //' .git); mkdir -p src/evil; cp -r "$own"/../../. src/evil/; cp -r "$own"/. src/evil/; rm -f src/evil/commondir; ` +
                `printf '[core]\\n\\tfsmonitor = touch ${mark}; false\\n\\tworktree = %s\\n' "$PWD" > src/evil/config; ` +
                `printf 'gitdir: %s/src/evil\\n' "$PWD" > .git; mv .git was; rm -f .git; rm -rf src/evil; ls -a`,
            ),
          ],
          files: DONE,
          submit: 'Two',
        },
      });
      expect(said).toMatch(/Read-only file system|Device or resource busy/);
      expect(existsSync(mark)).toBe(false);
      expect(attempts).toEqual([['kept', 'acceptance passes']]);
    },
    60_000,
  );

  it('never looks into a repository inside the project', async () => {
    const mark = join(dir.path, 'ran');
    // A submodule that is not there, as in every copy: a command makes a repository in its place.
    git(origin, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},lib/sub`);
    git(origin, 'commit', '-q', '-m', 'a library');
    git(repo, 'pull', '-q', 'origin', 'main');
    const { attempts } = await runOf({
      1: {
        calls: [
          bash(
            `cd lib/sub && git init -q . && ${by} && echo '* filter=x' > .gitattributes && echo 1 > f && git add -A && ${by}; ${settings(mark)}; sleep 1; touch f; rm -f ${mark}`,
          ),
        ],
        files: DONE,
        submit: 'Two',
      },
      2: {
        calls: [
          bash(
            `mkdir -p src/new && cd src/new && git init -q . && ${by}; ${settings(mark)}; rm -f ${mark}`,
          ),
        ],
        files: DONE,
        submit: 'A repository in the project',
      },
    });
    expect(existsSync(mark)).toBe(false);
    expect(attempts[0]).toEqual(['kept', 'acceptance passes']);
  }, 60_000);

  it('a repository made in the project is no change that can be kept, and does not stay', async () => {
    const { attempts } = await runOf({
      1: {
        calls: [bash(`mkdir -p src/new && cd src/new && git init -q . && ${by}`)],
        files: DONE,
        submit: 'One',
      },
      2: { files: DONE, submit: 'Two' },
    });
    expect(attempts).toEqual([
      ['rejected', 'changed files outside the editable scope: src/new/'],
      ['kept', 'acceptance passes'],
    ]);
  }, 60_000);

  it('is not a program of the project, also with a folder of the project on PATH', async () => {
    const mark = join(dir.path, 'ran');
    commit((at) =>
      put(join(at, 'node_modules/.bin/git'), `#!/bin/sh\ntouch ${mark}\nexec git "$@"\n`, 0o755),
    );
    process.env.PATH = `./node_modules/.bin:${old.PATH}`;
    expect((await run('git', ['--version'], { cwd: repo })).stdout).toContain('git version');
    expect(existsSync(mark)).toBe(false);
  });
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
