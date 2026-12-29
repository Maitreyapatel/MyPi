// `mypi board` (0.36, STEP4 A4), through the real command line and background service, against the stand-in server.
// Made-up people: Ann, whose terminal this is, and Ben.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { GoalDetail } from '@mypi/shared';
import { MYPI, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { api, standInBackend } from '../helpers/backend.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let ann: Env;
let repo: string;
let ben: { token: string; id: string };
let project: string;
let terminal: Terminal | undefined;
const board = (...args: string[]) => mypi(ann, repo, 'board', ...args);
const refused = (...args: string[]) =>
  board(...args).then(
    () => 'it was taken',
    (error: Error) => error.message,
  );
/** Ben writes a goal, from his own computer. */
const written = async (text: string, more: object = {}) =>
  (
    await api<GoalDetail>(server.base, ben.token, 'POST', `projects/${project}/goals`, {
      id: `g_${Math.random().toString(36).slice(2).padEnd(20, 'x')}`,
      text,
      check: { kind: 'command', command: 'node imports.test.js' },
      ...more,
    })
  ).body;

beforeAll(async () => {
  dir = await tempDir('mypi-board-cli-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const person = server.fake.addPerson('Ann', 'ann@example.com');
  server.fake.nextSignIn = person.id;
  const team = server.fake.addTeam(person.id, 'Acme').id;
  const other = server.fake.addPerson('Ben Ode', 'ben@example.com');
  ben = { token: other.token, id: other.id };
  server.fake.joinTeam(team, ben.id);
  ann = testEnv(join(dir.path, 'ann'), {
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  repo = await gitRepo(join(dir.path, 'web'), {
    'README.md': '# web\n',
    'imports.test.js': 'process.exit(0)\n',
  });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/web.git');
  await mypi(ann, repo, 'login', server.base);
  await mypi(ann, repo, 'team', 'share', '--team', 'acme', '--yes');
  project = [...server.fake.projects.values()].find((p) => p.name === 'web' && !p.personal)!.id;
}, 120_000);
afterAll(async () => {
  terminal?.close();
  await mypi(ann, dir.path, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});
/** Run it in a real terminal, answer its question if it asks one, and return what it showed. */
const inTerminal = async (args: string[], answer?: string) => {
  terminal?.close();
  terminal = openTerminal(
    'sh',
    ['-c', '"$@"; echo "exit=$?"; sleep 60', 'sh', MYPI, 'board', ...args],
    {
      cwd: repo,
      env: { ...ann, TERM: 'xterm', TMPDIR: dir.path },
      width: 200,
      height: 60,
    },
  );
  if (answer !== undefined) {
    await terminal.waitFor('[y/N]');
    terminal.line(answer);
  }
  return terminal.waitFor(/exit=\d+/, 40_000);
};

it('says how to begin, then shows the columns, "At work" first', async () => {
  expect(await board()).toContain('Nothing is on the board. Write a goal: `mypi board add "…"`.');
  await written('Say why an import failed');
  const busy = await written('Retry failed uploads', { take: true });
  await api(server.base, ben.token, 'PUT', `goals/${busy.id}/told`, {
    run: { uid: `${ben.id}:t1`, attempt: 4, of: 10 },
  });
  await expect.poll(async () => await board(), { timeout: 10_000 }).toContain('attempt 4 of 10');
  expect((await board()).trim().split('\n')).toEqual([
    'At work (1)',
    '  #2  Retry failed uploads',
    '      attempt 4 of 10 · Ben Ode',
    '',
    'To take (1)',
    '  #1  Say why an import failed',
    '      done when `node imports.test.js` passes · written by Ben Ode',
  ]);
  const cards = (JSON.parse(await board('--json')) as { cards: { n: number }[] }).cards;
  expect(cards.map((card) => card.n).sort()).toEqual([1, 2]);
  const one = await board('show', '1');
  expect(one).toContain('Done when: `node imports.test.js` passes');
  expect(one).toMatch(/What happened\n\s+\d{4}-\d\d-\d\d\s+Ben Ode wrote it/);
  expect(one).toContain('mypi board take 1');
});

it('an agent’s shell, or a script, moves nothing: only a person in a terminal does', async () => {
  const tries = [
    ['take', '1'],
    ['add', 'x'],
    ['done', '2'],
    ['delete', '1', '--yes'],
    ['take', '1', '--run', '--yes'],
  ];
  const said = await Promise.all(tries.map((args) => refused(...args)));
  for (const line of said) expect(line).toContain('Only you do this, in a terminal of your own.');
  expect(await refused('move', '1')).toContain('There is no `mypi board move`.');
  expect(await refused('hand', '1')).toContain('Usage: mypi board hand N NAME');
  expect([...server.fake.goals.goals.values()].map((goal) => goal.owner)).toEqual([null, ben.id]);
});

describe.skipIf(!haveTmux)('in a terminal', () => {
  it('Ann writes a goal, takes one, hands it to Ben by his first name, and deletes hers', async () => {
    const added = await inTerminal([
      'add',
      'A calmer sign-in page',
      '--look',
      'Ben',
      '--why',
      'It is loud',
    ]);
    expect(added).toContain('#3 is on the board of web. Done when: Ben Ode looks at it');
    expect(await inTerminal(['take', '1'])).toContain('#1 "Say why an import failed" is yours.');
    expect(await inTerminal(['hand', '1', 'ben'])).toContain(
      'Ben Ode will find #1 "Say why an import failed" in their Today.',
    );
    expect(await inTerminal(['delete', '3'], 'n')).toContain('Nothing was deleted.');
    expect(await inTerminal(['delete', '3'], 'y')).toContain('Deleted #3.');
    expect([...server.fake.goals.goals.values()].map((goal) => goal.n)).toEqual([1, 2]);
  }, 90_000);

  it('--run shows the command that decides before anything runs; a check that passes leaves nothing to try', async () => {
    const said = await inTerminal(['take', '1', '--run'], 'n');
    expect(said).toContain('Done when: `node imports.test.js` passes');
    expect(said).toContain('Nothing was started.');
    const tried = await inTerminal(['take', '1', '--run'], 'y');
    // No agent is signed in on this made-up computer, or its check passes already: it says which, in words.
    expect(tried).toMatch(
      /passes already, so there is nothing to try|is not ready|cannot run|sign/i,
    );
    expect(tried).toContain('exit=1');
  }, 90_000);
});
