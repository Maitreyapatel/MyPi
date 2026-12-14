import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
import { spawn } from 'node:child_process';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { CLAUDE_SESSION, CODEX_SESSION, fakeAgents } from '../helpers/fake-agents.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.23: a Claude Code or Codex session started from a browser runs under MyPi's session host,
// which speaks for it on the live channel: watch it, type into it, approve or block what it asks,
// stop a turn, end it and continue it. A session that may still be open in a terminal continues as
// a copy. Stand-ins of both programs keep their transcripts in the real formats.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let log: string;
type Event = Record<string, unknown> & { type: string };
const call = <T = Record<string, unknown>>(path: string, body: Record<string, unknown> = {}) =>
  ipc<T>(socket, path, body, { timeout: 20_000 });
const list = () => call<{ live: SessionView[]; recent: SessionView[] }>('/sessions/list');
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read().catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(150);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}`);
}
const items = async (session: string) =>
  (await call<{ items: SessionItem[] }>('/sessions/get', { session })).items;
const said = (all: SessionItem[]) =>
  all.filter((i) => i.kind === 'assistant').map((i) => (i.kind === 'assistant' ? i.text : ''));
function watch(session: string) {
  const events: Event[] = [];
  const stop = new AbortController();
  void ipcStream(
    socket,
    `/feed?${new URLSearchParams({ topic: 'session', session })}`,
    (e) => events.push(e as Event),
    stop.signal,
  ).catch(() => {});
  return { events, stop: () => stop.abort() };
}
const send = (session: string, text: string) =>
  call<{ disposition: string }>('/sessions/send', { session, text, clientId: randomUUID() });
const liveOf = async (id: string) => (await list()).live.find((s) => s.id === id);
beforeAll(async () => {
  dir = await tempDir('mypi-agent-host-');
  const bin = fakeAgents(dir.path, {
    claude: { run: CLAUDE_SESSION },
    codex: { run: CODEX_SESSION },
  });
  log = join(dir.path, 'calls.jsonl');
  // Only the stand-ins, node and the system: never a real Claude Code or Codex.
  env = testEnv(dir.path, {
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    FAKE_LOG: log,
    MYPI_APPROVAL_MS: '20000',
  });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'remember', '--project', 'Run the tests with npm test');
  await mypi(env, repo, 'settings', 'learn-from-claude-code', 'on');
  await mypi(env, repo, 'settings', 'learn-from-codex', 'on');
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  if (process.env.MYPI_TEST_LOGS) {
    const { readdirSync } = await import('node:fs');
    const hosts = join(env.MYPI_DATA_DIR, 'contexts');
    for (const c of readdirSync(hosts))
      for (const f of readdirSync(join(hosts, c, 'v5', 'session-hosts')))
        process.stderr.write(
          `== ${f}\n${readFileSync(join(hosts, c, 'v5', 'session-hosts', f), 'utf8')}\n`,
        );
  }
  for (const s of (await list().catch(() => ({ live: [] as SessionView[] }))).live)
    await call('/sessions/end', { session: s.id }).catch(() => {});
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir?.cleanup();
});

describe.each([
  ['claude-code', 'claude:', 'Bash: touch made.txt'],
  ['codex', 'codex:', 'bash: touch made.txt'],
] as const)('a %s session from a browser', (agent, prefix, asks) => {
  let session = '';
  it('starts with a first message, runs as its agent, and shows its history', async () => {
    const models = await call<{
      agents: { agent: string; ready: boolean }[];
      models: { id: string }[];
    }>('/sessions/models');
    expect(models.agents.find((a) => a.agent === agent)).toMatchObject({ ready: true });
    expect(models.models.map((m) => m.id)).toContain(`${agent}/default`);
    const started = await call<{ session: string }>('/sessions/new', {
      cwd: repo,
      model: agent,
      text: 'Hello from the phone',
    });
    session = started.session;
    expect(session.startsWith(prefix)).toBe(true);
    // Its agent is known at once, before its program said hello (a page may load it then).
    const early = await call<{ view: SessionView }>('/sessions/get', { session });
    expect(early.view).toMatchObject({ agent, can: { send: true } });
    const live = await until(
      () => liveOf(session),
      (s) => !!s && s.state === 'idle',
    );
    expect(live).toMatchObject({
      agent,
      via: 'dashboard',
      model: `${agent}/default`,
      can: { send: true, stop: true, approvals: true, steer: agent === 'codex' },
    });
    const history = await until(
      () => items(session),
      (all) => said(all).length >= 1,
    );
    expect(history[0]).toMatchObject({ kind: 'user', text: 'Hello from the phone' });
    expect(said(history)).toEqual(['You said: Hello from the phone']);
    // A hook from before 0.23 says nothing of the host: the session is still listed once.
    await new Promise<void>((resolve) => {
      const child = spawn(MYPI, ['hook', agent], { env, cwd: repo });
      child.on('close', () => resolve());
      child.stdin.end(
        JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          session_id: session.slice(prefix.length),
          cwd: repo,
          prompt: 'more',
        }),
      );
    });
    await sleep(500);
    const once = (await list()).live.filter((s) => s.id === session);
    expect(once).toHaveLength(1);
    expect(once[0]!.alsoOpen).toBeUndefined();
    // It ran as the person's own session: MyPi's hooks know it is under the session host.
    const start = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { host: string | null })
      .at(-1);
    expect(start!.host).toBe(session);
  }, 60_000);

  it('asks before a command: allowed runs it, blocked does not', async () => {
    const made = join(repo, 'made.txt');
    rmSync(made, { force: true });
    expect(await call('/sessions/approvals', { session, on: true })).toEqual({ approvals: true });
    const w = watch(session);
    try {
      await send(session, 'please make a file');
      const asked = (
        await until(
          async () => w.events,
          (e) => e.some((x) => x.type === 's.approval'),
        )
      ).find((x) => x.type === 's.approval')!;
      expect(asked).toMatchObject({ label: asks, cut: false });
      await until(
        () => liveOf(session),
        (s) => s?.waiting?.kind === 'approval',
      );
      await expect(
        call('/sessions/approve', {
          session,
          approval: asked.approval,
          allow: true,
          hash: 'wrong',
        }),
      ).rejects.toThrow(/not what this computer asked about/);
      await call('/sessions/approve', {
        session,
        approval: asked.approval,
        allow: true,
        hash: asked.hash,
      });
      await until(async () => existsSync(made), Boolean);
      await until(
        () => liveOf(session),
        (s) => s?.state === 'idle',
      );
      rmSync(made);
      await send(session, 'make a file again');
      const second = (
        await until(
          async () => w.events,
          (e) => e.filter((x) => x.type === 's.approval').length >= 2,
        )
      ).filter((x) => x.type === 's.approval')[1]!;
      await call('/sessions/approve', { session, approval: second.approval, allow: false });
      await until(
        () => liveOf(session),
        (s) => s?.state === 'idle',
      );
      expect(existsSync(made)).toBe(false);
      await call('/sessions/approvals', { session, on: false });
    } finally {
      w.stop();
    }
  }, 60_000);

  it('stops a turn, ends, and continues as the same session', async () => {
    await send(session, 'go slowly');
    await until(
      () => liveOf(session),
      (s) => s?.state === 'thinking',
    );
    await call('/sessions/stop', { session });
    await until(
      () => liveOf(session),
      (s) => s?.state === 'idle',
      6000,
    );
    await call('/sessions/end', { session });
    const ended = await until(list, (l) => l.recent.some((s) => s.id === session));
    expect(ended.recent.find((s) => s.id === session)).toMatchObject({
      agent,
      via: 'dashboard',
      canContinue: true,
      // Titled by what was asked first, from the agent's own transcript when need be.
      title: 'Hello from the phone',
    });
    const again = await call<{ session: string; copy?: boolean }>('/sessions/continue', {
      session,
    });
    expect(again).toEqual({ session });
    await until(
      () => liveOf(session),
      (s) => s?.state === 'idle',
    );
    await send(session, 'Back again');
    await until(
      () => items(session),
      (all) => said(all).includes('You said: Back again'),
    );
    await call('/sessions/end', { session });
  }, 60_000);
});

describe('a Claude Code session in a terminal', () => {
  it('continues from a browser as a copy while it may still be open there', async () => {
    const own = randomUUID();
    const folder = join(env.HOME, '.claude', 'projects', repo.replace(/[/.]/g, '-'));
    mkdirSync(folder, { recursive: true });
    const line = (type: string, uuid: string, parent: string | null, message: unknown) =>
      JSON.stringify({
        type,
        uuid,
        parentUuid: parent,
        sessionId: own,
        cwd: repo,
        timestamp: new Date().toISOString(),
        message,
      });
    writeFileSync(
      join(folder, `${own}.jsonl`),
      `${[line('user', 'u1', null, { role: 'user', content: 'Fix the flaky test' }), line('assistant', 'a1', 'u1', { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] })].join('\n')}\n`,
    );
    const id = `claude:${own}`;
    const seen = await until(list, (l) => l.recent.some((s) => s.id === id));
    expect(seen.recent.find((s) => s.id === id)).toMatchObject({
      via: 'terminal',
      canContinue: true,
      continuesAsCopy: true,
      can: { send: false, continue: true },
    });
    const copy = await call<{ session: string; copy?: boolean }>('/sessions/continue', {
      session: id,
    });
    expect(copy.copy).toBe(true);
    expect(copy.session).not.toBe(id);
    await until(
      () => liveOf(copy.session),
      (s) => s?.state === 'idle',
    );
    // The session can read idle before the program has started and written its line, and other
    // programs write to this log too. Wait for the copy's own start.
    const started = await until(
      async () =>
        readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { args?: string[] })
          .filter((entry) => entry.args?.includes('--fork-session'))
          .at(-1) ?? null,
      (entry) => entry !== null,
    );
    const args = started!.args;
    expect(args).toEqual(
      expect.arrayContaining(['--resume', own, '--fork-session', '--session-id']),
    );
    // Its transcript (a copy of the terminal one) is found as soon as the program made it.
    const history = await until(
      () => items(copy.session),
      (all) => all.length > 0,
    );
    expect(history[0]).toMatchObject({ kind: 'user', text: 'Fix the flaky test' });
    await call('/sessions/end', { session: copy.session });
  }, 60_000);
});
