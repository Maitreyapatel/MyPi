import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { contextDirs, ipc, mypiPaths, pickContext, type SessionView } from '@mypi/shared';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.23: Claude Code and Codex sessions on the Sessions page, read from their own transcripts (the
// recorded samples, moved into this test's project). A terminal session of theirs can be watched.
const FIX = join(import.meta.dirname, '..', 'fixtures', 'agents');
const CLAUDE_ID = '11111111-2222-4333-8444-555555555557';
const CODEX_ID = '01a1f6cb-7436-71f0-a56a-c8a82340e9a3';
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
interface List {
  live: SessionView[];
  recent: SessionView[];
}
const list = (body: Record<string, unknown> = {}) =>
  ipc<List>(socket, '/sessions/list', body, { timeout: 5000 });
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read().catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(200);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}`);
}
/** A recorded transcript, as if that agent had worked in `repo`. */
const moved = (file: string) => readFileSync(file, 'utf8').replaceAll('/work/repo', repo);
beforeAll(async () => {
  dir = await tempDir('mypi-agent-sessions-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'settings', 'learn-from-claude-code', 'on');
  await mypi(env, repo, 'settings', 'learn-from-codex', 'on');
  const claude = join(env.HOME, '.claude', 'projects', repo.replaceAll('/', '-'));
  mkdirSync(claude, { recursive: true });
  writeFileSync(
    join(claude, `${CLAUDE_ID}.jsonl`),
    moved(join(FIX, 'claude-code-2.1.327', 'transcript-approvals.jsonl')),
  );
  // Codex files a session under its day, and MyPi looks back about a month: today's, so the
  // recording never grows too old to be found.
  const day = new Date().toISOString().slice(0, 10);
  const codex = join(env.HOME, '.codex', 'sessions', ...day.split('-'));
  mkdirSync(codex, { recursive: true });
  writeFileSync(
    join(codex, `rollout-${day}T02-31-31-${CODEX_ID}.jsonl`),
    moved(join(FIX, 'codex-0.163.0', 'rollout-approvals.jsonl')),
  );
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir?.cleanup();
});

describe("other agents' sessions", () => {
  it('are listed with their agent, to watch here and pick up in a terminal', async () => {
    const both = await until(list, (l) => l.recent.length >= 2);
    const claude = both.recent.find((s) => s.id === `claude:${CLAUDE_ID}`)!;
    expect(claude).toMatchObject({
      agent: 'claude-code',
      via: 'terminal',
      live: false,
      title: expect.stringContaining('touch first.txt'),
      project: { name: 'api' },
      terminal: `cd '${repo}' && claude --resume ${CLAUDE_ID}`,
      // Watched here; continued from a browser as a copy while it may still be open there.
      can: { send: false, steer: false, stop: false, approvals: false, continue: true },
      canContinue: true,
      continuesAsCopy: true,
    });
    const codex = both.recent.find((s) => s.id === `codex:${CODEX_ID}`)!;
    expect(codex).toMatchObject({
      agent: 'codex',
      terminal: `cd '${repo}' && codex resume ${CODEX_ID}`,
    });
    // One agent's sessions only.
    expect((await list({ agent: 'codex' })).recent.map((s) => s.id)).toEqual([`codex:${CODEX_ID}`]);
    expect((await list({ agent: 'pi' })).recent).toEqual([]);
  }, 60_000);

  it('show their history from their own transcript', async () => {
    const page = await ipc<{ view: SessionView; items: { kind: string; label?: string }[] }>(
      socket,
      '/sessions/get',
      { session: `claude:${CLAUDE_ID}` },
    );
    expect(page.view.agent).toBe('claude-code');
    expect(page.items.map((i) => i.kind)).toEqual(['user', 'tool', 'tool', 'assistant']);
    expect(page.items[1]!.label).toBe('Bash: touch first.txt');
    const codex = await ipc<{ items: { kind: string }[] }>(socket, '/sessions/get', {
      session: `codex:${CODEX_ID}`,
    });
    expect(codex.items.map((i) => i.kind)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
      'user',
      'marker',
    ]);
  }, 30_000);

  it('are read only from that agent’s folder, and leave the list once their file is gone', async () => {
    // A link out of the agent's folder is not followed.
    const outside = join(dir.path, 'outside.jsonl');
    writeFileSync(outside, moved(join(FIX, 'claude-code-2.1.327', 'transcript-fork.jsonl')));
    const claude = join(env.HOME, '.claude', 'projects', repo.replaceAll('/', '-'));
    symlinkSync(outside, join(claude, '22222222-2222-4333-8444-555555555555.jsonl'));
    await until(list, (l) =>
      l.recent.some((s) => s.id === 'claude:22222222-2222-4333-8444-555555555555'),
    ).catch(() => null);
    const linked = await ipc<{ items: unknown[] }>(socket, '/sessions/get', {
      session: 'claude:22222222-2222-4333-8444-555555555555',
    }).catch(() => ({ items: [] }));
    expect(linked.items).toEqual([]);
    rmSync(join(claude, `${CLAUDE_ID}.jsonl`));
    await until(list, (l) => !l.recent.some((s) => s.id === `claude:${CLAUDE_ID}`));
  }, 60_000);
});
