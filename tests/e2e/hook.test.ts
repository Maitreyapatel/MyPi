import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
beforeAll(async () => {
  dir = await tempDir('mypi-hook-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await mypi(env, repo, 'setup');
  await mypi(env, repo, 'remember', 'Deploy this service with make ship');
  await mypi(env, repo, 'remember', 'Run the tests with pnpm vitest run');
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
