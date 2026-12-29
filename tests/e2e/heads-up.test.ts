// The heads-up as Ben's agents get it (0.36, STEP4 A5): `mypi hook` run as Claude Code and Codex run it, and what Pi's
// extension asks, against Ben's own background service, signed in at a stand-in server. Chen's computer is played by calls.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { contextDirs, HEADS_UP_NOTE, mypiPaths, pickContext, type FilesAnswer } from '@mypi/shared';
import type { FilesState } from '@mypi/team';
import { api, standInBackend } from '../helpers/backend.js';
import { MYPI, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { service } from '../helpers/two-services.js';
import { until } from '../helpers/two-projects.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Awaited<ReturnType<typeof standInBackend>>;
let env: Env;
let repo: string;
let project: string;
let chen: { id: string; token: string };
const asChen = <T>(method: string, path: string, body?: unknown) =>
  api<T>(server.base, chen.token, method, path, body, 3).then((answer) => answer.body);
/** The names of files in a table of Ben's memory. */
function rows(table: 'teammate_files' | 'file_names'): unknown[] {
  const paths = mypiPaths(env);
  const db = new DatabaseSync(join(pickContext(paths)!.vault, 'mypi.sqlite'), { readOnly: true });
  try {
    return db
      .prepare(`SELECT path FROM ${table} ORDER BY path`)
      .all()
      .map(({ path }) => path);
  } finally {
    db.close();
  }
}
/** Chen's agent is about to change these, and Ben's computer has heard of it. */
async function changes(...paths: string[]) {
  await asChen('POST', `projects/${project}/files`, {
    files: paths.map((path) => ({ path, ago: 20 * 60_000 })),
  });
  await until(() => paths.every((path) => rows('teammate_files').includes(path)));
}

beforeAll(async () => {
  dir = await tempDir('mypi-heads-up-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  const { fake } = server;
  const ben = fake.addPerson('Ben', 'ben@example.com');
  chen = fake.addPerson('Chen', 'chen@example.com');
  const team = fake.addTeam(ben.id, 'Acme').id;
  fake.joinTeam(team, chen.id);
  // It is about noon for the service, whatever the time is: what is said once a day is not said twice around midnight.
  const ahead = 12 - new Date().getUTCHours();
  env = testEnv(dir.path, {
    TZ: `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`,
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
    // The hook gives up after 400 ms, which is no time on a busy computer. A server that never answers is slower still.
    MYPI_EDIT_HOOK_MS: '5000',
  });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  fake.nextSignIn = ben.id;
  await mypi(env, repo, 'login', server.base);
  await mypi(env, repo, 'team', 'share', '--team', 'acme', '--yes');
  project = [...fake.projects.values()].find((p) => p.remote === 'github.com/acme/api')!.id;
  await asChen('PUT', `projects/${project}/files/yes`, { on: true });
  await service(env, '/team/sync');
}, 90_000);
afterAll(async () => {
  server.fake.cut = null;
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});

/** Run `mypi hook <agent>` the way the agents do. */
function hook(agent: string, input: unknown) {
  return new Promise<{ code: number | null; heard: string | null }>((resolve) => {
    const child = spawn(MYPI, ['hook', agent], { env, cwd: repo });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    child.on('close', (code) =>
      resolve({
        code,
        heard: out
          ? (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } })
              .hookSpecificOutput.additionalContext
          : null,
      }),
    );
    child.stdin.end(JSON.stringify(input));
  });
}
const claude = (path: string, session = 'cc-1') =>
  hook('claude-code', {
    session_id: session,
    cwd: repo,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: join(repo, path), old_string: 'a', new_string: 'b' },
  });
const codex = (...paths: string[]) =>
  hook('codex', {
    session_id: 'th-1',
    cwd: repo,
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: {
      command: [
        '*** Begin Patch',
        ...paths.map((path) => `*** Update File: ${path}\n+x`),
        '*** End Patch',
      ].join('\n'),
    },
  });
const heard = (path: string) => ({
  code: 0,
  heard:
    `<mypi-recall>\nHeads-up: Chen's agent changed ${path} 20 minutes ago. ` +
    `To ask: mypi team ask Chen "Are you done with ${path}?"\n${HEADS_UP_NOTE}\n</mypi-recall>`,
});
const NOTHING = { code: 0, heard: null };
const lastHook = () => {
  const { state } = contextDirs(mypiPaths(env), pickContext(mypiPaths(env))!.id, env);
  return readFileSync(join(state, 'hooks.log'), 'utf8').trimEnd().split('\n').at(-1)!;
};

test('without Ben’s yes his agent hears nothing, no name leaves, and he is asked', async () => {
  await asChen('POST', `projects/${project}/files`, { files: [{ path: 'src/a.ts', ago: 0 }] });
  expect(await claude('src/a.ts')).toEqual(NOTHING);
  await service(env, '/team/sync');
  const state = await service<FilesState>(env, '/files/state', { cwd: repo });
  expect(state).toEqual({
    open: true,
    from: null,
    here: project,
    projects: [{ id: project, name: 'api', yes: false, others: null, ask: true, waits: false }],
  });
  expect(server.fake.seen.filter(({ path }) => path.endsWith('/files'))).toHaveLength(1);
});

test('Claude Code and Codex hear it before the edit, once a day for each file', async () => {
  await service(env, '/files/yes', { cwd: repo, on: true });
  await changes('src/orders.ts', 'src/uploads.ts');
  expect(await claude('src/orders.ts')).toEqual(heard('src/orders.ts'));
  expect(await claude('src/orders.ts')).toEqual(NOTHING);
  expect(await claude('src/orders.ts', 'cc-2')).toEqual(NOTHING);
  expect(await codex('src/orders.ts', 'src/uploads.ts')).toEqual(heard('src/uploads.ts'));
  expect(lastHook()).toMatch(/ codex PreToolUse \d+ms rules 0, a heads-up$/);
  // Chen's computer is told of Ben's file too. One outside the repository is not even written down.
  expect(await claude('../elsewhere.ts')).toEqual(NOTHING);
  expect(rows('file_names')).toEqual(['src/orders.ts', 'src/uploads.ts']);
  await until(async () => {
    const { files } = await asChen<FilesAnswer>('GET', 'files');
    return files.some(({ path }) => path === 'src/orders.ts');
  });
});

test('Pi’s extension gets it beside the rules; without one the answer is what it always was', async () => {
  await changes('src/pi.ts');
  const at = (path: string) =>
    service(env, '/rules/at', { agent: 'pi', session: 'pi-1', cwd: repo, paths: [path] });
  const none = { text: null, rules: [], lines: [] };
  expect(await at('src/pi.ts')).toEqual({
    ...none,
    headsUp: expect.stringMatching(/^Heads-up: Chen's agent changed src\/pi\.ts 20 minutes ago\./),
  });
  expect(await at('src/pi.ts')).toEqual(none);
});

test('a server that takes calls and never answers holds no edit up', async () => {
  await changes('src/slow.ts');
  server.fake.cut = () => 'hold';
  expect(await claude('src/slow.ts')).toEqual(heard('src/slow.ts'));
  expect(await claude('src/slow.ts')).toEqual(NOTHING);
});

test('a rule and a heads-up for one edit come together, and an older service says neither', async () => {
  await mypi(env, repo, 'daemon', 'stop');
  const { socket } = contextDirs(mypiPaths(env), pickContext(mypiPaths(env))!.id, env);
  let answer: object = { text: 'Team rules for a.ts: x', rules: ['n_1'], headsUp: 'Heads-up: y' };
  const other = createServer((_req, res) => res.end(JSON.stringify(answer)));
  await new Promise<void>((resolve) => other.listen(socket, resolve));
  try {
    expect((await claude('a.ts')).heard).toBe(
      '<mypi-recall>\nTeam rules for a.ts: x\nHeads-up: y\n</mypi-recall>',
    );
    answer = { text: null, rules: [], lines: [] };
    expect(await claude('a.ts')).toEqual(NOTHING);
  } finally {
    other.closeAllConnections();
    await new Promise((resolve) => other.close(resolve));
    rmSync(socket, { force: true });
  }
});
