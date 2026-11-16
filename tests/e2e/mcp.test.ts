import { afterAll, beforeAll, expect, test } from 'vitest';
import { McpClient, StdioTransport } from '@earendil-works/pi-mcp';
import { join } from 'node:path';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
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
  expect(names.some((n) => /shutdown|settings|purge|team/.test(n))).toBe(false);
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
