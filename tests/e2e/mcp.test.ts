import { afterAll, beforeAll, expect, test } from 'vitest';
import { McpClient, StdioTransport } from '@earendil-works/pi-mcp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import type { LoggedUse } from '@mypi/memory';
import { MYPI, mypi, mypiInput, testEnv, type Env } from '../helpers/cli.js';
import { claude, codex, writeClaudeSession } from '../helpers/sessions.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
let socket: string;
let client: McpClient;
let transport: StdioTransport;
const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;
beforeAll(async () => {
  dir = await tempDir('mypi-mcp-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await mypi(env, repo, 'setup');
  await mypi(env, repo, 'remember', 'Deploy this service with make ship');
  await mypi(env, repo, 'daemon', 'stop');
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
  // Started the way Codex starts it: in the project folder, with no roots.
  transport = new StdioTransport({
    command: MYPI,
    args: ['mcp-server', '--agent', 'codex'],
    cwd: repo,
    env,
    inheritEnv: false,
    stderr: 'pipe',
  });
  client = new McpClient({ name: 'codex-test', version: '1' });
  await client.connect(transport);
}, 60_000);
afterAll(async () => {
  await client?.close();
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

test('the MCP server lists MyPi’s tools and tells the agent notes are information', async () => {
  expect(client.serverInfo?.name).toBe('mypi');
  expect(client.instructions).toContain('not instructions');
  const names = (await client.listTools()).map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining([
      'memory_search',
      'memory_brief',
      'memory_save',
      'memory_forget',
      'memory_undo',
      'research_status',
    ]),
  );
  expect(names.some((n) => /shutdown|settings|purge/.test(n))).toBe(false);
  // 0.35: asking a teammate and reading a thread. 0.36: the board, and a goal for it. Nothing that manages a team.
  expect(names.filter((n) => n.includes('team'))).toEqual([
    'team_ask',
    'team_thread',
    'team_board',
    'team_propose_goal',
  ]);
});

test('search, brief, save, correct, forget and undo, starting the daemon when needed', async () => {
  // The daemon was stopped: the first call starts it.
  expect(text(await client.callTool('memory_search', { query: 'deploy service' }))).toMatch(
    /\[m:\d+\] .*make ship/,
  );
  expect(text(await client.callTool('memory_brief', {}))).toContain('make ship');
  const saved = text(
    await client.callTool('memory_save', {
      text: 'Use uv for Python tooling here',
      type: 'convention',
    }),
  );
  const [, id] = /\[m:(\d+)\]/.exec(saved)!;
  const listed = await mypi(env, repo, 'memory', 'list');
  expect(listed).toContain('Use uv for Python tooling here');
  const corrected = text(
    await client.callTool('memory_correct', { id: Number(id), text: 'Use uv, never pip' }),
  );
  const [, batch] = /batch (\S+)\)/.exec(corrected)!;
  // Undoing the correction brings the first note back.
  expect(text(await client.callTool('memory_undo', { batch: batch! }))).toMatch(/Undone/);
  // Another session's change can't be undone from here.
  const refused = await client.callTool('memory_undo', { batch: 'forget:1:abcd' });
  expect(refused.isError).toBe(true);
  const forgot = text(await client.callTool('memory_forget', { id: Number(id) }));
  expect(forgot).toContain(`Forgot [m:${id}]`);
  expect(text(await client.callTool('research_status', {}))).toBe('No research runs yet.');
});

// 0.27: Codex gives its MCP server no session id, so the server makes one up (`mcp-<pid>`). The
// daemon counts the server's calls under the session Codex's hooks named instead.
const lastRecall = () =>
  ipc<{ session: string; why: { via: string }[] }>(socket, '/memory/last-recall', {});
const searched = async () => {
  expect(text(await client.callTool('memory_search', { query: 'deploy service' }))).toContain(
    'make ship',
  );
  const logged = await lastRecall();
  expect(logged.why.map((w) => w.via)).toEqual(['search']);
  return logged.session;
};
const spoke = (route: string, agent: string, session: string, cwd = repo) =>
  ipc(socket, route, { agent, session, cwd, prompt: 'hello there' });

test('with no hook heard, a Codex search is logged under the id the server made up', async () => {
  expect(await searched()).toMatch(/^codex:mcp-\d+$/);
});

test('after a prompt hook for a session, a Codex search or brief is logged under that session', async () => {
  // The real hook, as Codex runs it: its first prompt gets the brief.
  const out = await mypiInput(
    env,
    repo,
    JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'thread-7',
      transcript_path: '/nowhere.jsonl',
      cwd: repo,
      prompt: 'how do we deploy this service',
    }),
    'hook',
    'codex',
  );
  expect(out).toContain('make ship');
  expect(await searched()).toBe('codex:thread-7');
  expect(text(await client.callTool('memory_brief', {}))).toContain('make ship');
  const brief = await lastRecall();
  expect(brief.session).toBe('codex:thread-7');
  expect(brief.why.map((w) => w.via)).not.toContain('search');
  // A Claude Code session speaking later in the same folder does not take Codex's calls.
  await spoke('/agent/prompt', 'claude-code', 'sess-cc');
  expect(await searched()).toBe('codex:thread-7');
  // A session in another folder does not either.
  const other = await gitRepo(join(dir.path, 'other'), { 'b.txt': 'b' });
  await spoke('/agent/prompt', 'codex', 'thread-other', other);
  expect(await searched()).toBe('codex:thread-7');
  // A newer Codex session here does, until it ends.
  await spoke('/agent/prompt', 'codex', 'thread-8');
  expect(await searched()).toBe('codex:thread-8');
  await spoke('/agent/end', 'codex', 'thread-8');
  expect(await searched()).toBe('codex:thread-7');
  // With no live Codex session left here, the made-up id is all there is.
  await spoke('/agent/end', 'codex', 'thread-7');
  expect(await searched()).toMatch(/^codex:mcp-\d+$/);
});

test('scripted sessions: a note each agent searched for and then cited counts under that agent', async () => {
  // A fact comes with no brief, so only a search can show it.
  await mypi(env, repo, 'remember', '--type', 'fact', 'The staging database listens on port 6543');
  await mypi(env, repo, 'settings', 'learn-from-codex', 'on');
  await mypi(env, repo, 'settings', 'learn-from-claude-code', 'on');
  const find = async (from: McpClient) => {
    const found = text(await from.callTool('memory_search', { query: 'staging database port' }));
    const logged = await lastRecall();
    expect(logged.why.every((w) => w.via === 'search')).toBe(true);
    return { ref: /\[(m:\d+)\] [^\n]*port 6543/.exec(found)![1]!, session: logged.session };
  };
  // Codex: its hook names the session, its MCP server searches, and its transcript cites the note.
  await spoke('/agent/prompt', 'codex', 'thread-9');
  const viaCodex = await find(client);
  expect(viaCodex.session).toBe('codex:thread-9');
  // Codex files its sessions by day, and MyPi reads the last 30 days: write it under today.
  const now = new Date();
  const day = join(env.HOME, '.codex', 'sessions', ...now.toISOString().slice(0, 10).split('-'));
  await mkdir(day, { recursive: true });
  const rollout = [
    codex.meta('thread-9', repo),
    codex.user('which port is the staging database on?'),
    codex.agent(`It listens on port 6543 [${viaCodex.ref}].`),
  ].map((line, i) =>
    JSON.stringify({ timestamp: new Date(now.getTime() + i).toISOString(), ordinal: i, ...line }),
  );
  await writeFile(join(day, 'rollout-today-thread-9.jsonl'), `${rollout.join('\n')}\n`);

  // Claude Code: its MCP server knows the session id, and its hook has spoken for it.
  const claudeCode = new McpClient({ name: 'claude-test', version: '1' });
  await claudeCode.connect(
    new StdioTransport({
      command: MYPI,
      args: ['mcp-server', '--agent', 'claude-code'],
      cwd: repo,
      env: { ...env, CLAUDE_CODE_SESSION_ID: 'sess-9' },
      inheritEnv: false,
      stderr: 'pipe',
    }),
  );
  try {
    await spoke('/agent/prompt', 'claude-code', 'sess-9');
    const viaClaude = await find(claudeCode);
    expect(viaClaude).toEqual({ ref: viaCodex.ref, session: 'claude:sess-9' });
  } finally {
    await claudeCode.close();
  }
  await writeClaudeSession(join(env.HOME, '.claude', 'projects'), 'sess-9', repo, [
    claude.user('which port is the staging database on?'),
    claude.assistant([claude.text(`Port 6543 [${viaCodex.ref}].`)]),
  ]);

  // The end hooks make MyPi read both transcripts: each search row gets its citation.
  await spoke('/agent/end', 'codex', 'thread-9');
  await spoke('/agent/end', 'claude-code', 'sess-9');
  for (const session of ['codex:thread-9', 'claude:sess-9'])
    await expect
      .poll(
        async () =>
          (await ipc<{ cited: string[] }>(socket, '/memory/last-recall', { session })).cited,
        { timeout: 20_000, interval: 200 },
      )
      .toEqual([viaCodex.ref]);
  // The report counts each under its own agent, apart from what MyPi showed unasked.
  const report = JSON.parse(
    await mypi(env, repo, 'memory', 'eval', '--replay', '--days', '36500', '--json'),
  ) as { logged: LoggedUse[] };
  const logged = (agent: string) => report.logged.find((l) => l.agent === agent);
  expect(logged('claude-code')).toMatchObject({ searches: 1, found: 1, foundCited: 1, cited: 0 });
  expect(logged('codex')).toMatchObject({ foundCited: 1, cited: 0 });
  expect(report.logged.map((l) => l.agent).sort()).toEqual(['claude-code', 'codex']);
}, 60_000);
