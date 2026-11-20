import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  contextDirs,
  ipc,
  ipcStream,
  mypiPaths,
  pickContext,
  type SessionItem,
  type SessionView,
} from '@mypi/shared';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.23: a Claude Code session in a terminal is live on the Sessions page, from its hooks: started,
// thinking, idle, ended. Watched, each step shows as Claude Code saves it.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
const own = randomUUID();
const id = `claude:${own}`;
let file = '';
const list = () => ipc<{ live: SessionView[] }>(socket, '/sessions/list', {}, { timeout: 5000 });
const liveOf = async (session = id) => (await list()).live.find((s) => s.id === session);
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read().catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(150);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}`);
}
/** `mypi hook claude-code` the way Claude Code runs it. */
const hook = (
  event: string,
  extra: Record<string, unknown> = {},
  envExtra: Record<string, string> = {},
) =>
  new Promise<void>((resolve) => {
    const child = spawn(MYPI, ['hook', 'claude-code'], { env: { ...env, ...envExtra }, cwd: repo });
    child.on('close', () => resolve());
    child.stdin.end(
      JSON.stringify({
        hook_event_name: event,
        session_id: own,
        cwd: repo,
        transcript_path: file,
        ...extra,
      }),
    );
  });
const line = (uuid: string, parent: string | null, type: string, content: unknown) =>
  `${JSON.stringify({ type, uuid, parentUuid: parent, sessionId: own, cwd: repo, timestamp: new Date().toISOString(), message: { id: uuid, role: type, content } })}\n`;
beforeAll(async () => {
  dir = await tempDir('mypi-agent-terminal-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'remember', '--project', 'Run the tests with npm test');
  const folder = join(env.HOME, '.claude', 'projects', repo.replace(/[/.]/g, '-'));
  mkdirSync(folder, { recursive: true });
  file = join(folder, `${own}.jsonl`);
  writeFileSync(file, line('u1', null, 'user', 'Fix the flaky test'));
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir?.cleanup();
});

describe('a Claude Code session in a terminal, live', () => {
  it('is listed live from its hooks, thinking then idle, to watch and continue as a copy', async () => {
    await hook('SessionStart', { source: 'startup' });
    const started = await until(
      () => liveOf(),
      (s) => !!s,
    );
    expect(started).toMatchObject({
      agent: 'claude-code',
      via: 'terminal',
      mode: 'terminal',
      can: { send: false, stop: false, continue: true },
      continuesAsCopy: true,
    });
    await hook('UserPromptSubmit', { prompt: 'fix the flaky test please' });
    await until(
      () => liveOf(),
      (s) => s?.state === 'thinking',
    );
    // Watched: a step Claude Code saves arrives on the feed.
    const events: Record<string, unknown>[] = [];
    const stop = new AbortController();
    void ipcStream(
      socket,
      `/feed?${new URLSearchParams({ topic: 'session', session: id })}`,
      (e) => events.push(e as Record<string, unknown>),
      stop.signal,
    ).catch(() => {});
    try {
      await until(
        async () => events,
        (e) => e.some((x) => x.type === 's.snapshot'),
      );
      appendFileSync(
        file,
        line('a1', 'u1', 'assistant', [{ type: 'text', text: 'Found it: a race in setup.' }]),
      );
      const got = await until(
        async () => events,
        (e) => e.some((x) => x.type === 's.items' && JSON.stringify(x).includes('a race in setup')),
      );
      const items = got
        .filter((x) => x.type === 's.items')
        .flatMap((x) => x.items as SessionItem[]);
      expect(
        items.some((i) => i.kind === 'assistant' && i.text === 'Found it: a race in setup.'),
      ).toBe(true);
    } finally {
      stop.abort();
    }
    await hook('Stop');
    await until(
      () => liveOf(),
      (s) => s?.state === 'idle',
    );
    // Typing goes to its terminal, not from here.
    await expect(
      ipc(
        socket,
        '/sessions/send',
        { session: id, text: 'hi', clientId: randomUUID() },
        { timeout: 5000 },
      ),
    ).rejects.toThrow(/runs in a terminal/);
  }, 60_000);

  it('is not counted twice when MyPi’s own session host runs it, and ends with SessionEnd', async () => {
    const other = randomUUID();
    await new Promise<void>((resolve) => {
      const child = spawn(MYPI, ['hook', 'claude-code'], {
        env: { ...env, MYPI_SESSION_HOST: `claude:${other}` },
        cwd: repo,
      });
      child.on('close', () => resolve());
      child.stdin.end(
        JSON.stringify({ hook_event_name: 'SessionStart', session_id: other, cwd: repo }),
      );
    });
    await sleep(500);
    expect(await liveOf(`claude:${other}`)).toBeUndefined();
    await hook('SessionEnd', { reason: 'exit' });
    await until(list, (l) => !l.live.some((s) => s.id === id), 20_000);
  }, 60_000);
});
