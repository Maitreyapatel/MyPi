// `mypi evidence` posts the card on the pull request (0.33, STEP1 E4), through a real background
// service and the stand-in server playing MyPi Cloud and GitHub. Nothing leaves the computer until
// the person said so for the project, in a terminal: an agent, or a script, never answers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { contextDirs, mypiPaths, pickContext } from '@mypi/shared';
import { MYPI, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { standInBackend } from '../helpers/backend.js';
import { git, gitRepo, tempDir, writeSession } from '../helpers/tmp.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let env: Env;
let repo: string;
let head: string;
let terminal: Terminal | undefined;
const BRANCH = 'ann/due';

/** A shell call and its result, as Pi writes them. */
const ran = (command: string) => {
  const timestamp = new Date().toISOString();
  return [
    {
      type: 'message',
      id: 'a-1',
      timestamp,
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command } }],
      },
    },
    {
      type: 'message',
      id: 'r-1',
      timestamp,
      message: {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      },
    },
  ];
};
/** Every card sent to the server. */
const posts = () =>
  server.fake.seen.filter((s) => s.method === 'POST' && /^projects\/[^/]+\/evidence$/.test(s.path));
/** The project on the server, once it joined Ann's private workspace. */
const project = () =>
  [...server.fake.projects.values()].find((p) => p.remote === 'github.com/acme/api');
async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await Promise.resolve()
      .then(read)
      .catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(200);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}`);
}
/** `mypi` with these words in a real terminal; the screen stays after it ends. */
function inTerminal(...args: string[]) {
  terminal?.close();
  const words = args.map((a) => `'${a}'`).join(' ');
  terminal = openTerminal('sh', ['-c', `'${MYPI}' ${words}; echo "exit=$?"; sleep 120`], {
    cwd: repo,
    env,
    width: 200,
    height: 60,
  });
  return terminal;
}

beforeAll(async () => {
  dir = await tempDir('mypi-evidence-post-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  // First a server from before 0.33: it does not post cards.
  server.fake.noEvidencePost = true;
  const person = server.fake.addPerson('Ann', 'ann@example.com');
  server.fake.nextSignIn = person.id;
  env = testEnv(dir.path, {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
  });
  repo = await gitRepo(join(dir.path, 'api'), { 'src/due.ts': 'export const due = 1;\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  await mypi(env, repo, 'setup');
  git(repo, 'checkout', '-q', '-b', BRANCH);
  writeFileSync(join(repo, 'src/due.ts'), 'export const due = 2;\n');
  git(repo, 'commit', '-qam', 'the fix');
  head = git(repo, 'rev-parse', 'HEAD');
  const paths = mypiPaths(env);
  const sessions = contextDirs(paths, pickContext(paths)!.id, env).sessions;
  await writeSession(sessions, 's-ann', repo, ran('pnpm test'));
  await mypi(env, repo, 'login', server.base);
  // Work in the repository: it joins Ann's private workspace by itself.
  await mypi(env, repo, 'remember', '--project', 'Due dates are kept in UTC');
  await until(project, (p) => p !== undefined);
}, 120_000);
afterAll(async () => {
  terminal?.close();
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});

describe('mypi evidence and the pull request', () => {
  it('a server without the feature: nothing is sent, and the command says so', async () => {
    const out = await until(
      () => mypi(env, repo, 'evidence'),
      (text) => text.includes('MyPi server'),
    );
    expect(out).toMatch(/^<!-- mypi-evidence v1 -->\n### MyPi evidence: complete\n/);
    expect(out).toContain(
      "\nPosting cards on pull requests is not set up on this project's MyPi server.\n",
    );
    expect(server.fake.seen.filter((s) => s.path.includes('/evidence'))).toEqual([]);
    // The server is upgraded: the background service reads what it offers when it starts again.
    server.fake.noEvidencePost = false;
    await mypi(env, repo, 'daemon', 'stop');
  }, 90_000);

  it('not a terminal: the card, one sentence, no question and nothing sent', async () => {
    const out = await until(
      () => mypi(env, repo, 'evidence'),
      (text) => text.includes('yourself in a terminal'),
    );
    expect(out).toMatch(/^<!-- mypi-evidence v1 -->\n/);
    expect(out.trimEnd().split('\n').at(-1)).toBe(
      'To post this card on the pull request, run `mypi evidence` yourself in a terminal.',
    );
    expect(out).not.toContain('Choose [1-3]');
    // `--print` and `--json` never send either.
    expect(await mypi(env, repo, 'evidence', '--print')).not.toContain('yourself in a terminal');
    expect(JSON.parse(await mypi(env, repo, 'evidence', '--json'))).toMatchObject({
      status: 'complete',
    });
    // Nor does an agent answer: not with the command, not with the setting.
    await expect(mypi(env, repo, 'evidence', 'choose', 'always')).rejects.toThrow(
      'Only you answer this, in a terminal.',
    );
    await expect(mypi(env, repo, 'settings', 'evidence-post', 'always')).rejects.toThrow(
      'Only you choose to post evidence always, in a terminal.',
    );
    expect(posts()).toEqual([]);
  }, 90_000);

  it.skipIf(!haveTmux)(
    'in a terminal: no answer posts nothing',
    async () => {
      const t = inTerminal('evidence');
      const screen = await t.waitFor('Choose [1-3]:');
      expect(screen).toContain('Post this card on the pull request?');
      expect(screen).toContain('Everyone who can see the pull request can read the card.');
      expect(screen).toContain(
        'It holds check commands, numbers, short lines on what was tried, first lines of shared notes, and the paths of changed files.',
      );
      expect(screen).toContain(
        'On a private repository, it may also name team rules for these files, and teammates.',
      );
      expect(screen).toContain('1) Always: MyPi posts and updates the cards of this project by');
      expect(screen).toContain('2) Ask each time: MyPi posts only when you run `mypi evidence`');
      expect(screen).toContain('3) Never, for this project');
      t.keys('Enter');
      await t.waitFor('exit=0');
      expect(t.screen()).toContain('Nothing was posted. Run `mypi evidence` again to answer.');
      expect(posts()).toEqual([]);
    },
    90_000,
  );

  it.skipIf(!haveTmux)(
    'in a terminal: the answer, then the card on the pull request',
    async () => {
      server.fake.openPull(project()!.id, BRANCH, 482, head);
      const t = inTerminal('evidence');
      await t.waitFor('Choose [1-3]:');
      t.line('2');
      await t.waitFor('exit=0');
      const screen = t.screen();
      expect(screen).toContain('Posted on pull request 482: complete.');
      expect(screen).toContain('https://github.com/acme/api/pull/482');
      expect(posts()).toHaveLength(1);
      expect(posts()[0]!.body).toMatchObject({
        evidence: { source: 'session', ref: 's-ann', branch: BRANCH, repo: 'github.com/acme/api' },
        now: { head, total: 1 },
      });
      // "Ask each time": the next time asks nothing and posts the same card no second time.
      const again = inTerminal('evidence');
      await again.waitFor('exit=0');
      expect(again.screen()).not.toContain('Choose [1-3]');
      expect(again.screen()).toContain('Already posted on pull request 482: complete.');
      expect(posts()).toHaveLength(1);
      // An agent still posts nothing: it is told the person can.
      const out = await mypi(env, repo, 'evidence');
      expect(out).toContain('run `mypi evidence` yourself in a terminal.');
    },
    120_000,
  );

  it.skipIf(!haveTmux)(
    'never: the answer changes in a terminal, and nothing is sent',
    async () => {
      const t = inTerminal('evidence', 'choose', 'never');
      await t.waitFor('exit=0');
      expect(t.screen()).toContain('MyPi will not post evidence for this project.');
      const out = await mypi(env, repo, 'evidence');
      expect(out.trimEnd().split('\n').at(-1)).toBe(
        'You chose never to post evidence for this project. Change it with `mypi evidence choose ask`.',
      );
      const before = posts().length;
      const after = inTerminal('evidence');
      await after.waitFor('exit=0');
      expect(after.screen()).not.toContain('Posted');
      expect(posts()).toHaveLength(before);
    },
    90_000,
  );
});
