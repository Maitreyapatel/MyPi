// 0.34.2: what is committed, or made by a command, never leads out of a copy. Teammates commit to the projects
// a run works in. Made-up files in temporary folders only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  addDetachedWorktree,
  Board,
  bwrapArgs,
  bwrapAvailable,
  copySupport,
  neverOpened,
  parseSpec,
  run,
  runCoordinator,
  runIsolated,
  staticChecks,
  TaskStore,
  topLinks,
  type SandboxConfig,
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

describe.skipIf(!bwrapAvailable())('a link that is committed', () => {
  const read = 'cat x/plan.txt o/plan.txt x/id_made_up';
  it('to a file that may only be read opens nothing', () => {
    commit((at) => {
      mkdirSync(join(at, 'test'));
      symlinkSync(join(home, '.ssh/id_made_up'), join(at, 'test/a.test.js'));
    });
    const args = bwrapArgs(
      sandbox({ readOnly: [join(repo, 'test/a.test.js')], linksOf: repo })(repo),
    );
    expect(args).not.toContain(join(home, '.ssh/id_made_up'));
  });

  it('opens nothing in a run; a link they made does, and what is hidden stays so', async () => {
    const set = join(home, 'datasets/set');
    put(join(set, 'rows.csv'), 'ROWS\n');
    put(join(set, '.env'), 'A MADE-UP KEY\n');
    commit((at) => {
      put(join(at, '.gitignore'), 'data\nh\ns\nvia\n');
      symlinkSync(set, join(at, 'theirs'));
      symlinkSync(join(home, 'work/other'), join(at, 'o'));
      symlinkSync('/', join(at, 'x'));
    });
    // His own, which git ignores. One goes by way of a link that is committed.
    symlinkSync(set, join(repo, 'data'));
    symlinkSync(home, join(repo, 'h'));
    symlinkSync(join(home, '.ssh'), join(repo, 's'));
    symlinkSync('o/plan.txt', join(repo, 'via'));
    // The set opens by his link, so its own path is looked at, and theirs to the other project is not there.
    const look = `cat data/rows.csv data/.env; cat o/plan.txt via h/work/other/plan.txt s/id_made_up; ls x${home}`;
    const { said, task } = await runOf({ 1: { calls: [bash(look)] } });
    expect(said).toContain('ROWS');
    expect(said).not.toMatch(/ANOTHER|MADE-UP/);
    // The run says what it may miss. Of a place that never opens, there is nothing to name.
    const notes = task.review.map((item) => item.text).filter((text) => text.includes('link'));
    expect(notes).toEqual(
      ['o', 'theirs'].map(
        (name) =>
          `\`${name}\` is a link in the project, so the run does not open it. Name the folder under \`data:\`.`,
      ),
    );
  }, 60_000);

  it('to a dataset: the folder opens when the spec names it, and then nothing is said', async () => {
    const set = join(home, 'datasets/set');
    put(join(set, 'rows.csv'), 'ROWS\n');
    commit((at) => symlinkSync(set, join(at, 'data')));
    const read = (more: Partial<SandboxConfig>) =>
      runIsolated(sandbox({ linksOf: repo, ...more })(repo), 'cat data/rows.csv');
    expect((await read({})).stdout).toBe('');
    expect((await read({ data: [set] })).stdout).toBe('ROWS\n');
    const spec = specOf();
    const said = async (o?: Parameters<typeof staticChecks>[2]) =>
      (await staticChecks(repo, spec, o)).map((item) => item.text);
    expect(await said()).toEqual([
      '`data` is a link in the project, so the run does not open it. Name the folder under `data:`.',
    ]);
    // Without a sandbox every folder can be read.
    expect(await said({ sandboxed: false })).toEqual([]);
    spec.scope.data = [join(home, 'datasets')];
    expect(await said()).toEqual([]);
  });

  it('is one also when git cannot say so', () => {
    symlinkSync(join(home, 'work/other'), join(repo, 'mine'));
    expect(topLinks(repo)).toEqual({ own: ['mine'], tracked: [] });
    rmSync(join(repo, '.git'), { recursive: true });
    expect(topLinks(repo)).toEqual({ own: [], tracked: ['mine'] });
  });

  it(`does not open what a command could have made one for (${read})`, async () => {
    const { said } = await runOf({
      1: {
        calls: [bash(`ln -s ${home}/work/other o; ln -s ${home}/.ssh x`), bash(read)],
      },
    });
    expect(said).toContain('over');
    expect(said).not.toMatch(/ANOTHER|MADE-UP/);
  }, 60_000);
});

describe.skipIf(!bwrapAvailable())('the sockets of running programs', () => {
  const heard: string[] = [];
  let servers: Server[] = [];
  const listen = async (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    const server = createServer((c) => c.on('data', (text) => heard.push(String(text))));
    await new Promise<void>((resolve) => server.listen(path, resolve));
    servers.push(server);
  };
  afterEach(() => {
    for (const server of servers) server.close();
    servers = [];
    // Whoever connects to one says something to it.
    expect(heard).toEqual([]);
  });
  const says = (path: string) =>
    `node -e "require('net').connect('${path}').on('connect',function(){this.end('hello')}).on('error',(e)=>console.log(e.code))"`;
  const node = [dirname(process.execPath)];

  it('are not behind a link or in a folder of the spec, and what is beside them is', async () => {
    const at = join(dir.path, 'share');
    put(join(at, 'rows.csv'), 'ROWS\n');
    put(join(at, 'live/in/more.csv'), 'MORE\n');
    put(join(at, '.npmrc'), 'A MADE-UP KEY\n');
    symlinkSync('in/more.csv', join(at, 'live/newest'));
    for (const path of ['a', 'live/b', 'live/in/c']) await listen(join(at, path));
    symlinkSync(at, join(repo, 'share'));
    symlinkSync(join(at, 'live'), join(repo, 'live'));
    symlinkSync(join(at, 'live/b'), join(repo, 'sock'));
    const look = [
      'cat share/rows.csv live/in/more.csv share/live/newest share/.npmrc',
      ...['share/a', 'share/live/b', 'live/b', 'live/in/c', 'sock'].map(says),
    ].join('; ');
    for (const more of [{ linksOf: repo }, { data: [at] }]) {
      const { stdout } = await runIsolated(sandbox({ ...more, path: node })(repo), look);
      expect(stdout.split('\n').slice(0, 3)).toEqual(['ROWS', 'MORE', 'MORE']);
      expect(stdout.match(/ENOENT/g)).toHaveLength(5);
      expect(stdout).not.toContain('MADE-UP');
    }
  });

  it('are not in a toolchain of the home, and its programs run', async () => {
    const tools = join(home, '.local/bin');
    put(join(tools, 'hello'), '#!/bin/sh\necho hello from a tool\n', 0o755);
    put(join(home, '.nvm/lib/a.js'), 'A LIBRARY\n');
    await listen(join(tools, 'agent.sock'));
    await listen(join(home, '.nvm/run/service'));
    process.env.PATH = `${tools}:${old.PATH}`;
    for (const foreign of [true, false]) {
      const { stdout } = await runIsolated(
        sandbox({ foreign, path: node })(repo),
        `hello; cat ~/.nvm/lib/a.js; ${says(join(tools, 'agent.sock'))}; ${says(join(home, '.nvm/run/service'))}`,
      );
      expect(stdout).toBe('hello from a tool\nA LIBRARY\nENOENT\nENOENT\n');
    }
  });

  it('one in a folder that only its program may read does not stop a run, nor do very many files beside', async () => {
    const tools = join(home, '.nvm');
    for (let i = 0; i < 1600; i++) put(join(tools, `many/${i}`), '');
    put(join(tools, 'lib/a.js'), 'A LIBRARY\n');
    await listen(join(tools, 'many/s'));
    await listen(join(tools, 'shut/s'));
    chmodSync(join(tools, 'shut'), 0o100);
    symlinkSync(join(tools, 'shut'), join(repo, 'shut'));
    const { stdout, stderr } = await runIsolated(
      sandbox({ linksOf: repo, data: [join(tools, 'shut/s'), join(tools, 'shut')] })(repo),
      'cat ~/.nvm/lib/a.js; ls ~/.nvm/many ~/.nvm/shut | wc -l',
    );
    chmodSync(join(tools, 'shut'), 0o700);
    // Both stand empty: `ls` says only their names.
    expect([stdout, stderr]).toEqual(['A LIBRARY\n3\n', '']);
  });

  it('are not in a folder of the system: one that listens there is known to the system', async () => {
    // As Nix's service has one in /nix, or a program one of its own in /opt.
    const opt = join(realpathSync(dir.path), 'opt');
    put(join(opt, 'tool/bin/x'), '');
    await listen(join(opt, 'tool/run/deep/er/than/looked/s'));
    const args = bwrapArgs(sandbox()(repo), home, [opt]).join(' ');
    expect(args).toContain(`--ro-bind ${opt} ${opt} --tmpfs ${opt}/tool/run/deep/er/than/looked `);
    expect(bwrapArgs(sandbox()(repo), home, [join(opt, 'tool/bin')]).join(' ')).not.toContain(
      `--tmpfs ${opt}`,
    );
  });
});

it('places a run never opens, whatever a link or a spec says', () => {
  const real = realpathSync(home);
  const kept = [join(real, '.ssh'), join(real, '.local/share/mypi')];
  const never = (path: string) => neverOpened(path, home, kept);
  for (const path of [
    ...['/', '/tmp', '/var/tmp', '/run', '/run/user/1000', '/run/docker.sock', '/var/run', '/var'],
    ...['/proc/1', '/sys', '/dev/shm', '/run/media', '/run/media/ben'],
    ...[real, dirname(real), join(real, '.ssh'), join(real, '.ssh/id'), join(real, '.local')],
  ])
    expect(never(path), path).toBe(true);
  for (const path of [
    ...[
      '/data/set',
      '/mnt/disk',
      '/media/ben/disk',
      '/run/media/ben/disk',
      '/run/media/ben/disk/set',
    ],
    ...['/tmp/set', '/opt/tool', '/runs', '/devices', join(real, 'datasets'), join(real, '.nvm')],
  ])
    expect(never(path), path).toBe(false);
});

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

it('a spec’s folders are asked the same', () => {
  const spec = parseSpec(
    `# Goal\nFaster.\n\n# Metric\ncommand: true\ndirection: minimize\n\n# Scope\neditable: src/**\ndata: /, /run/user/1000, ${home}/datasets\n`,
    'speed.md',
  );
  mkdirSync(join(home, 'datasets'));
  const args = bwrapArgs(sandbox({ data: spec.scope.data })(repo)).join(' ');
  expect(args).not.toContain('--ro-bind / /');
  expect(args).not.toContain('--ro-bind /run/user');
  expect(args).toContain(`--ro-bind ${home}/datasets ${home}/datasets`);
});
