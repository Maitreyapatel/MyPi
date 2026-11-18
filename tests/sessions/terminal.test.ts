import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { contextDirs, ipc, mypiPaths, pickContext, type SessionView } from '@mypi/shared';
import { MYPI, mypi, piDir, testEnv, type Env } from '../helpers/cli.js';
import { configureAgent, fakeOpenAI, type FakeOpenAI } from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';

// 0.18: a `mypi` in a real terminal is listed live as a terminal session, and again after Pi
// replaces its session (/new) or reloads (/reload).
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let fake: FakeOpenAI;
let terminal: Terminal | undefined;
const list = () =>
  ipc<{ live: SessionView[] }>(socket, '/sessions/list', {}, { timeout: 5000 }).then((l) => l.live);
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 25_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read().catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(150);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}\n${terminal?.screen() ?? ''}`);
}
beforeAll(async () => {
  if (!haveTmux) return;
  dir = await tempDir('mypi-terminal-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  fake = await fakeOpenAI(() => ({ text: 'Sure.' }));
  await mypi(env, repo, 'setup', '--local');
  await configureAgent(piDir(env), fake.url);
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  terminal?.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await fake?.close();
  await dir?.cleanup();
});

describe.skipIf(!haveTmux)('a terminal session (tmux)', () => {
  it('is listed live as a terminal session', async () => {
    terminal = openTerminal(MYPI, [], { cwd: repo, env: { ...env, TERM: 'xterm-256color' } });
    const [session] = await until(list, (live) => live.length === 1);
    expect(session).toMatchObject({ live: true, mode: 'tui', via: 'terminal', state: 'idle' });
  }, 60_000);

  it('shows a message typed from a browser, without its escape codes', async () => {
    const [session] = await list();
    const reply = await ipc<{ disposition: string }>(
      socket,
      '/sessions/send',
      {
        session: session!.id,
        text: 'Hello from my phone \u001b]0;PWNED\u0007\u001b[2J please',
        clientId: 'client-terminal-1',
        _remote: { browser: 'Chrome on Android' },
      },
      { timeout: 20_000 },
    );
    expect(reply.disposition).toBe('started');
    await terminal!.waitFor('From the dashboard (Chrome on Android): Hello from my phone');
    await terminal!.waitFor('Sure.');
    expect(terminal!.title()).not.toContain('PWNED');
  }, 60_000);

  it('/new lists the new session; /reload keeps the same one', async () => {
    const [first] = await list();
    terminal!.line('/new');
    const next = await until(list, (live) => live.some((s) => s.id !== first!.id));
    const fresh = next.find((s) => s.id !== first!.id)!;
    // The one before it ends after a short grace.
    await until(list, (live) => !live.some((s) => s.id === first!.id), 30_000);
    terminal!.line('/reload');
    await sleep(3000);
    const after = await until(list, (live) => live.length === 1);
    expect(after[0]!.id).toBe(fresh.id);
  }, 90_000);
});
