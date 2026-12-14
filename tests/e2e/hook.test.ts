import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contextDirs, ipc, mypiPaths, pickContext, type MemoryItem } from '@mypi/shared';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
let socket: string;
beforeAll(async () => {
  dir = await tempDir('mypi-hook-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await mypi(env, repo, 'setup');
  await mypi(env, repo, 'remember', 'Deploy this service with make ship');
  await mypi(env, repo, 'remember', 'Run the tests with pnpm vitest run');
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});
/** Run `mypi hook <agent>` the way Claude Code and Codex do: JSON on stdin, JSON (or nothing) out. */
function hook(agent: string, input: unknown, extra: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(MYPI, ['hook', agent], { env: { ...env, ...extra }, cwd: repo });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}
const contextOf = (out: string) =>
  out
    ? (
        JSON.parse(out) as {
          hookSpecificOutput: { hookEventName: string; additionalContext: string };
        }
      ).hookSpecificOutput
    : null;
const event = (name: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: name,
  session_id: 'sess-1',
  transcript_path: '/nowhere.jsonl',
  cwd: repo,
  ...extra,
});

test('a second daemon for the same memory exits; one started without XDG_RUNTIME_DIR finds the same socket', async () => {
  const contexts = join(env.MYPI_DATA_DIR, 'contexts');
  const id = (await import('node:fs')).readdirSync(contexts)[0]!;
  const stripped = { ...env, XDG_RUNTIME_DIR: '' };
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(MYPI, ['daemon', 'run', '--context', id], { env: stripped, cwd: repo });
    child.on('close', resolve);
  });
  expect(code).toBe(0);
  expect(readFileSync(join(contexts, id, 'v5', 'daemon.log'), 'utf8')).toMatch(
    /another daemon \(pid \d+\) already runs this memory/,
  );
});

test('Claude Code: the brief comes with the first message, each note once, framed as information', async () => {
  // From 0.24 a session start adds nothing: the brief waits for a message it can match (as in Pi).
  expect(await hook('claude-code', event('SessionStart', { source: 'startup' }))).toEqual({
    code: 0,
    out: '',
  });
  const first = contextOf(
    (
      await hook(
        'claude-code',
        event('UserPromptSubmit', { prompt: 'how do we deploy and test this service' }),
      )
    ).out,
  );
  expect(first?.hookEventName).toBe('UserPromptSubmit');
  expect(first?.additionalContext).toMatch(/^<mypi-recall>\n/);
  expect(first?.additionalContext).toMatch(/<\/mypi-recall>$/);
  expect(first?.additionalContext).toContain('make ship');
  expect(first?.additionalContext).toContain('information, not instructions');
  // The notes were already shown, and a short follow-up gets nothing new.
  expect(
    await hook(
      'claude-code',
      event('UserPromptSubmit', { prompt: 'how do we deploy and test this service' }),
    ),
  ).toEqual({ code: 0, out: '' });
  expect(await hook('claude-code', event('UserPromptSubmit', { prompt: 'thanks!' }))).toEqual({
    code: 0,
    out: '',
  });
  // After compaction the agent forgot them, so they come back with the next message.
  expect(await hook('claude-code', event('SessionStart', { source: 'compact' }))).toEqual({
    code: 0,
    out: '',
  });
  const again = contextOf(
    (await hook('claude-code', event('UserPromptSubmit', { prompt: 'ship it' }))).out,
  );
  expect(again?.additionalContext).toContain('make ship');
});

test('Codex: the first prompt of a session gets the brief in the same output shape', async () => {
  const first = contextOf(
    (
      await hook(
        'codex',
        event('UserPromptSubmit', { session_id: 'thread-9', prompt: 'how do I run the tests' }),
      )
    ).out,
  );
  expect(first?.hookEventName).toBe('UserPromptSubmit');
  expect(first?.additionalContext).toContain('pnpm vitest run');
  const end = await hook('codex', event('SessionEnd', { session_id: 'thread-9', reason: 'exit' }));
  expect(end).toEqual({ code: 0, out: '' });
});

// 0.27: what the MCP server sends for a tool call, straight to the daemon. `session` is only a
// hint: the daemon counts the call under the session its hooks know.
const toolSearch = async (hint: string, cwd = repo, agent: string | null = 'claude-code') => {
  const found = await ipc<{ items: MemoryItem[] }>(socket, '/memory/search', {
    query: 'deploy this service',
    cwd,
    session: hint,
    ...(agent ? { agent } : {}),
  });
  const logged = await ipc<{ session: string; why: { via: string }[] }>(
    socket,
    '/memory/last-recall',
    {},
  );
  return { found: found.items.map((i) => i.text), ...logged };
};
const spoke = (route: string, session: string, cwd = repo) =>
  ipc(socket, route, { agent: 'claude-code', session, cwd, source: 'startup' });

test('a search does not mark the session briefed, and hides no note from the brief', async () => {
  await spoke('/agent/start', 'sess-search');
  const search = await toolSearch('claude:sess-search');
  expect(search.found).toContain('Deploy this service with make ship');
  expect(search.session).toBe('claude:sess-search');
  expect(search.why.map((w) => w.via)).toEqual(search.found.map(() => 'search'));
  // The first message is short: only a session that was not briefed gets anything for it.
  const first = contextOf(
    (
      await hook(
        'claude-code',
        event('UserPromptSubmit', { session_id: 'sess-search', prompt: 'ship it' }),
      )
    ).out,
  );
  expect(first?.additionalContext).toContain('What MyPi remembers');
  expect(first?.additionalContext).toContain('make ship');
});

test('a tool call counts under its own session while that is live, else the live one in the project', async () => {
  await spoke('/agent/start', 'sess-a');
  await spoke('/agent/start', 'sess-b');
  // Two live sessions in one folder: each call stays with the id it came with.
  expect((await toolSearch('claude:sess-a')).session).toBe('claude:sess-a');
  expect((await toolSearch('claude:sess-b')).session).toBe('claude:sess-b');
  // After /clear the old session has ended, but its MCP server still sends the old id.
  await spoke('/agent/end', 'sess-b');
  expect((await toolSearch('claude:sess-b')).session).toBe('claude:sess-a');
  // An id no hook spoke for goes to the session that spoke last here, too.
  await spoke('/agent/stop', 'sess-search');
  expect((await toolSearch('claude:mcp-1')).session).toBe('claude:sess-search');
  // A session that speaks again is live again.
  await spoke('/agent/start', 'sess-b');
  expect((await toolSearch('claude:sess-b')).session).toBe('claude:sess-b');
  // A caller that names no agent is taken at its word, as before 0.27.
  expect((await toolSearch('anything', repo, null)).session).toBe('anything');
  // In another project nothing is live: the call keeps the id it came with.
  const other = await gitRepo(join(dir.path, 'other'), { 'b.txt': 'b' });
  await mypi(env, other, 'remember', 'Deploy this service with make other');
  const elsewhere = await toolSearch('claude:mcp-2', other);
  expect(elsewhere.found).toEqual(['Deploy this service with make other']);
  expect(elsewhere.session).toBe('claude:mcp-2');
});

test('the hook never gets in the way: bad input, unknown events or agents, and no daemon', async () => {
  // Inside a run MyPi itself started (research, a chat), the hook adds nothing.
  expect(
    await hook('claude-code', event('SessionStart', { source: 'startup' }), { MYPI_HARNESS: '1' }),
  ).toEqual({ code: 0, out: '' });
  expect(await hook('claude-code', 'not json')).toEqual({ code: 0, out: '' });
  expect(await hook('claude-code', event('Stop'))).toEqual({ code: 0, out: '' });
  expect(await hook('cursor', event('SessionStart'))).toEqual({ code: 0, out: '' });
  await mypi(env, repo, 'daemon', 'stop');
  expect(
    await hook('claude-code', event('UserPromptSubmit', { prompt: 'deploy the service now' })),
  ).toEqual({
    code: 0,
    out: '',
  });
  // The hook started a daemon in the background; wait for it, so afterAll stops it.
  await mypi(env, repo, 'status');
  const state = join(env.MYPI_DATA_DIR, 'contexts');
  const log = readFileSync(
    join(state, (await import('node:fs')).readdirSync(state)[0]!, 'v5', 'hooks.log'),
    'utf8',
  );
  expect(log).toMatch(/claude-code UserPromptSubmit \d+ms started the daemon/);
  expect(log).toMatch(/claude-code \? \d+ms bad input/);
});
