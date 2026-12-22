// The hook before an edit (0.34, STEP2 R7), run as Claude Code and Codex run it: JSON on stdin,
// JSON or nothing out, always exit 0. A teammate's rule for tests/ reaches an edit there, once a
// session. Only paths reach the daemon; a Codex patch's text is kept nowhere.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Memory } from '@mypi/memory';
import { contextDirs, mypiPaths, pickContext, RULES_NOTE } from '@mypi/shared';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
let vault: string;
let state: string;
let socket: string;
let rule: number;
const RULE = 'Reset the database for each test file.';
/** A line of code in a patch: it must never be kept anywhere. */
const CODE = 'const marker = "only-in-the-patch-7f3a";';
/**
 * Claude Code's settings as an older MyPi connected them, next to the person's own hook. The person
 * took out MyPi's SessionStart hook since.
 */
const old = (command: string) => ({
  model: 'opus',
  hooks: {
    ...Object.fromEntries(
      ['UserPromptSubmit', 'PreCompact', 'Stop', 'SessionEnd'].map((event) => [
        event,
        [{ hooks: [{ type: 'command', command, timeout: 5 }] }],
      ]),
    ),
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check-bash' }] }],
  },
});
const claudeSettings = () => join(env.HOME, '.claude', 'settings.json');

beforeAll(async () => {
  dir = await tempDir('mypi-rules-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a', 'tests/a.test.ts': 'x' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  // Connected by an older MyPi: the background service adds the edit hook when it starts.
  mkdirSync(join(env.HOME, '.claude'), { recursive: true });
  writeFileSync(claudeSettings(), JSON.stringify(old('/opt/mypi hook claude-code')));
  await mypi(env, repo, 'setup');
  await mypi(env, repo, 'daemon', 'stop');
  const paths = mypiPaths(env);
  const context = pickContext(paths)!;
  vault = context.vault;
  const dirs = contextDirs(paths, context.id, env);
  state = dirs.state;
  socket = dirs.socket;
  // The team Acme shares this repository, and Ann's rule for tests/ arrived from the server.
  const memory = Memory.open({ vault, sessions: dirs.sessions });
  const project = memory.project(repo).id;
  memory.db
    .prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES ('p_api', ?, 'api', 'github.com/acme/api', 'member', 1, 0, 't_acme')`,
    )
    .run(project);
  memory.db.prepare("INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann')").run();
  rule = memory.items.applyRemote(
    'n_rule1',
    {
      project,
      text: RULE,
      type: 'convention',
      status: 'active',
      supersededBy: null,
      held: false,
      author: 'u_ann',
      created: Date.now(),
      paths: ['tests/'],
    },
    'test',
  )!;
  memory.close();
  await mypi(env, repo, 'status');
}, 90_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

/** Run `mypi hook <agent>` the way the agents do. */
function hook(agent: string, input: unknown, extra: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn(MYPI, ['hook', agent], { env: { ...env, ...extra }, cwd: repo });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - started }));
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}
/** What Claude Code sends before Write (its fields as of 2.1). */
const claudeWrite = (session: string, file: string) => ({
  session_id: session,
  transcript_path: join(dir.path, `${session}.jsonl`),
  cwd: repo,
  permission_mode: 'default',
  hook_event_name: 'PreToolUse',
  tool_name: 'Write',
  tool_input: { file_path: join(repo, file), content: CODE },
  tool_use_id: 'toolu_01',
});
/** What Codex sends before apply_patch: the whole patch is the command. */
const codexPatch = (session: string, files: string[]) => ({
  session_id: session,
  turn_id: 'turn-1',
  transcript_path: null,
  cwd: repo,
  hook_event_name: 'PreToolUse',
  model: 'gpt-test',
  permission_mode: 'default',
  tool_name: 'apply_patch',
  tool_input: {
    command: [
      '*** Begin Patch',
      ...files.flatMap((file, i) => [
        `*** ${i === 2 ? 'Delete' : i === 1 ? 'Update' : 'Add'} File: ${file}`,
        `+${CODE}`,
      ]),
      '*** End Patch',
    ].join('\n'),
  },
  tool_use_id: 'call_1',
});
const added = (text: string) => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    // What the rules are for, and what they cannot do, comes with them.
    additionalContext: `<mypi-recall>\n${text}\n${RULES_NOTE}\n</mypi-recall>`,
  },
});
const ruleText = (file: string) =>
  `Team rules for ${file}: [m:${rule}] ${RULE.slice(0, -1)} (Ann).`;
const readDb = () => new DatabaseSync(join(vault, 'mypi.sqlite'), { readOnly: true });

test('after an upgrade, an agent an older MyPi connected gets the edit hook only, once', async () => {
  // The memory had no record of MyPi's hooks: the set of 0.33 is taken as known.
  const settings = JSON.parse(readFileSync(claudeSettings(), 'utf8')) as {
    hooks: Record<string, unknown[]>;
  };
  const before = old('/opt/mypi hook claude-code');
  // The person's own hooks and MyPi's others stay as they were; the edit hook comes last.
  expect(settings.hooks.PreToolUse).toEqual([
    ...before.hooks.PreToolUse,
    {
      matcher: 'Edit|Write|MultiEdit|NotebookEdit',
      hooks: [{ type: 'command', command: '/opt/mypi hook claude-code', timeout: 2 }],
    },
  ]);
  // The SessionStart hook the person took out stays out.
  expect(settings.hooks.SessionStart).toBeUndefined();
  expect({
    ...settings,
    hooks: { ...settings.hooks, PreToolUse: before.hooks.PreToolUse },
  }).toEqual(before);
  expect(JSON.parse(readFileSync(`${claudeSettings()}.before-mypi`, 'utf8'))).toEqual(before);
  // A second start adds nothing.
  const upgraded = readFileSync(claudeSettings(), 'utf8');
  await mypi(env, repo, 'daemon', 'stop');
  await mypi(env, repo, 'status');
  expect(readFileSync(claudeSettings(), 'utf8')).toBe(upgraded);
  // The edit hook taken out by the person: the next start leaves it out.
  writeFileSync(claudeSettings(), JSON.stringify(before));
  await mypi(env, repo, 'daemon', 'stop');
  await mypi(env, repo, 'status');
  expect(JSON.parse(readFileSync(claudeSettings(), 'utf8'))).toEqual(before);
});

test('Claude Code: a rule for tests/ reaches a Write there, once a session, never elsewhere', async () => {
  const first = await hook('claude-code', claudeWrite('cc-1', 'tests/a.test.ts'));
  expect(first.code).toBe(0);
  // Only added context: never a permission decision, so the person's approval stays as it is.
  expect(JSON.parse(first.out)).toEqual(added(ruleText('tests/a.test.ts')));
  expect(await hook('claude-code', claudeWrite('cc-1', 'tests/b.test.ts'))).toMatchObject({
    code: 0,
    out: '',
  });
  expect(await hook('claude-code', claudeWrite('cc-2', 'src/a.ts'))).toMatchObject({
    code: 0,
    out: '',
  });
  const db = readDb();
  try {
    expect(
      db
        .prepare("SELECT path FROM session_edits WHERE session = 'claude:cc-1' ORDER BY path")
        .all()
        .map((r) => r.path),
    ).toEqual(['tests/a.test.ts', 'tests/b.test.ts']);
    expect(db.prepare('SELECT session, item, how FROM note_reach').all()).toEqual([
      { session: 'claude:cc-1', item: rule, how: 'edit' },
    ]);
  } finally {
    db.close();
  }
});

test('Codex: a patch of three files gives three paths, and its text is kept nowhere', async () => {
  const files = ['src/b.ts', 'tests/c.test.ts', 'tests/old.test.ts'];
  const given = await hook('codex', codexPatch('th-1', files));
  expect(given.code).toBe(0);
  expect(JSON.parse(given.out)).toEqual(
    added(
      `Team rules for tests/c.test.ts, tests/old.test.ts: [m:${rule}] ${RULE.slice(0, -1)} (Ann).`,
    ),
  );
  const db = readDb();
  try {
    expect(
      db
        .prepare("SELECT path FROM session_edits WHERE session = 'codex:th-1' ORDER BY path")
        .all()
        .map((r) => r.path),
    ).toEqual(['src/b.ts', 'tests/c.test.ts', 'tests/old.test.ts']);
  } finally {
    db.close();
  }
  // No byte of the patch's body in the memory, its journal or a log.
  const marker = 'only-in-the-patch-7f3a';
  for (const file of [
    join(vault, 'mypi.sqlite'),
    join(vault, 'mypi.sqlite-wal'),
    join(state, 'hooks.log'),
    join(state, 'daemon.log'),
  ])
    if (existsSync(file)) expect(readFileSync(file).includes(marker), file).toBe(false);
  // A rule given once is not given again in that session.
  expect((await hook('codex', codexPatch('th-1', ['tests/d.test.ts']))).out).toBe('');
});

test('a prompt that names a file there brings the rule, and the edit after it does not again', async () => {
  const prompt = await hook('claude-code', {
    session_id: 'cc-p1',
    transcript_path: join(dir.path, 'cc-p1.jsonl'),
    cwd: repo,
    permission_mode: 'default',
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Please fix the flaky check in tests/a.test.ts today.',
  });
  expect(prompt.code).toBe(0);
  const context = (JSON.parse(prompt.out) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
  const line = context.split('\n').find((l) => l.startsWith(`- [m:${rule}] `));
  expect(line).toMatch(/^- \[m:\d+\] convention · .+ · from Ann · for tests\/ — /);
  expect(line?.endsWith(` — ${RULE}`)).toBe(true);
  // Given with the prompt: once a session, so the edit there adds nothing.
  expect((await hook('claude-code', claudeWrite('cc-p1', 'tests/a.test.ts'))).out).toBe('');
  const db = readDb();
  try {
    expect(
      db.prepare("SELECT item, how FROM note_reach WHERE session = 'claude:cc-p1'").all(),
    ).toEqual([{ item: rule, how: 'prompt' }]);
  } finally {
    db.close();
  }
});

test('the edit hook never gets in the way: bad input, other events, no daemon, a slow one', async () => {
  expect(await hook('claude-code', 'not json')).toMatchObject({ code: 0, out: '' });
  expect(
    await hook('claude-code', { ...claudeWrite('cc-3', 'tests/a.test.ts'), tool_input: {} }),
  ).toMatchObject({ code: 0, out: '' });
  // Inside a run MyPi started, nothing.
  expect(
    await hook('claude-code', claudeWrite('cc-4', 'tests/a.test.ts'), { MYPI_HARNESS: '1' }),
  ).toMatchObject({ code: 0, out: '' });
  await mypi(env, repo, 'daemon', 'stop');
  // No daemon: nothing, and none is started for an edit.
  expect(await hook('claude-code', claudeWrite('cc-5', 'tests/a.test.ts'))).toMatchObject({
    code: 0,
    out: '',
  });
  const lastLine = () =>
    readFileSync(join(state, 'hooks.log'), 'utf8').trimEnd().split('\n').at(-1)!;
  expect(lastLine()).toMatch(/ claude-code PreToolUse \d+ms no daemon$/);
  expect(existsSync(socket)).toBe(false);
  // A daemon that takes the call and never answers: the hook gives up in time.
  const held: Socket[] = [];
  const slow = createServer((connection) => void held.push(connection));
  await new Promise<void>((resolve) => slow.listen(socket, resolve));
  try {
    const run = await hook('claude-code', claudeWrite('cc-6', 'tests/a.test.ts'), {
      MYPI_EDIT_HOOK_MS: '300',
    });
    expect(run).toMatchObject({ code: 0, out: '' });
    const line = lastLine();
    expect(line).toMatch(/ claude-code PreToolUse \d+ms gave up$/);
    const ms = Number(/ (\d+)ms /.exec(line)![1]);
    expect(ms).toBeGreaterThanOrEqual(290);
    expect(ms).toBeLessThan(800);
  } finally {
    for (const connection of held) connection.destroy();
    await new Promise((resolve) => slow.close(resolve));
    rmSync(socket, { force: true });
  }
});
