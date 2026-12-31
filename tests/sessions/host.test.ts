import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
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
import { MYPI, mypi, piDir, testEnv, type Env } from '../helpers/cli.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
} from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { haveTmux, openTerminal, type Terminal } from '../helpers/tmux.js';

// 0.18: a session started from a browser runs on the computer under a session host, in the
// project folder, and keeps running without the page: through a hand-over to a new background
// service, until it is ended. It can be continued later, from a browser or in a terminal.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let fake: FakeOpenAI;
let terminal: Terminal | undefined;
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
let session = '';
beforeAll(async () => {
  dir = await tempDir('mypi-host-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  fake = await fakeOpenAI((request) => {
    // The newest thing the person asked (MyPi's notes about the project come as their own message).
    const asked = messageText(
      [...request.messages]
        .reverse()
        .find((m) => m.role === 'user' && !messageText(m.content).includes('MyPi remembers'))
        ?.content,
    );
    if (asked.includes('slowly')) return { text: 'Taking my time.', delayMs: 2500 };
    // MyPi adds what it remembers in front of a message: answer by what was asked.
    for (const words of [
      'Hello from the phone',
      'And a second thing',
      'After the restart',
      'Back again',
    ])
      if (asked.includes(words)) return { text: `You said: ${words}` };
    return { text: 'OK.' };
  });
  await mypi(env, repo, 'setup', '--local');
  await configureAgent(piDir(env), fake.url);
  // The repository becomes a project this memory knows.
  await mypi(env, repo, 'remember', '--project', 'Run the tests with npm test');
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  terminal?.close();
  for (const s of (await list().catch(() => ({ live: [] as SessionView[] }))).live)
    await call('/sessions/end', { session: s.id }).catch(() => {});
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await fake?.close();
  await dir?.cleanup();
});

describe('sessions started from a browser', () => {
  it('offers the projects and models to start one with', async () => {
    const projects = await call<{ projects: { root: string; name: string; key?: string }[] }>(
      '/sessions/projects',
    );
    expect(projects.projects.map((p) => p.root)).toContain(repo);
    // With the key MyPi Cloud finds an expert's project by (0.39): here, of a repository without a remote.
    expect(projects.projects.find((p) => p.root === repo)?.key).toMatch(/^gitroot:[0-9a-f]{40}$/);
    const models = await call<{ models: { id: string }[]; default: string | null }>(
      '/sessions/models',
    );
    expect(models.models.map((m) => m.id)).toContain('fixture/fixture');
    expect(models.default).toBe('fixture/fixture');
    await expect(call('/sessions/new', { cwd: '/etc' })).rejects.toThrow(/not a project/);
    await expect(call('/sessions/new', { cwd: repo, model: 'nope/none' })).rejects.toThrow(
      /not available/,
    );
  });

  it('starts in the project folder with its first message, and takes more', async () => {
    const started = await call<{ session: string }>('/sessions/new', {
      cwd: repo,
      text: 'Hello from the phone',
      _remote: { browser: 'Chrome on Android' },
    });
    session = started.session;
    // Readable and watchable at once, before its Pi says hello (the page opens it straight away).
    const early = await call<{ view: SessionView; items: SessionItem[] }>('/sessions/get', {
      session,
    });
    expect(early.view).toMatchObject({ live: true, via: 'dashboard', cwd: repo });
    expect(['starting', 'thinking', 'idle']).toContain(early.view.state);
    const events: { type: string; items?: SessionItem[] }[] = [];
    const stop = new AbortController();
    void ipcStream(
      socket,
      `/feed?${new URLSearchParams({ topic: 'session', session })}`,
      (e) => events.push(e as (typeof events)[number]),
      stop.signal,
    ).catch(() => {});
    const live = await until(list, (l) => l.live.some((s) => s.id === session));
    expect(live.live.find((s) => s.id === session)).toMatchObject({
      via: 'dashboard',
      mode: 'rpc',
      cwd: repo,
      startedBy: 'Chrome on Android',
    });
    await until(
      () => items(session),
      (all) => said(all).includes('You said: Hello from the phone'),
    );
    // The early watcher got the reply through the feed.
    await until(
      async () => events,
      (all) =>
        all.some(
          (e) =>
            e.type === 's.items' &&
            !!e.items?.some(
              (i) => i.kind === 'assistant' && i.text.includes('Hello from the phone'),
            ),
        ),
    );
    stop.abort();
    const reply = await call<{ disposition: string }>('/sessions/send', {
      session,
      text: 'And a second thing',
      clientId: randomUUID(),
    });
    expect(reply.disposition).toBe('started');
    await until(
      () => items(session),
      (all) => said(all).includes('You said: And a second thing'),
    );
  }, 90_000);

  it('keeps running through a hand-over to a new background service', async () => {
    expect(await mypi(env, repo, 'daemon', 'restart', '--force')).toMatch(/Restarted/);
    await until(list, (l) => l.live.some((s) => s.id === session && s.via === 'dashboard'));
    // The new service reaches the host too: typing still works.
    await until(
      () =>
        call<{ disposition: string }>('/sessions/send', {
          session,
          text: 'After the restart',
          clientId: 'after-restart-1',
        }),
      (r) => r.disposition === 'started',
    );
    await until(
      () => items(session),
      (all) => said(all).includes('You said: After the restart'),
    );
  }, 90_000);

  it('Stop ends the turn and drops what was queued', async () => {
    const before = fake.requests.length;
    await call('/sessions/send', { session, text: 'Answer slowly', clientId: randomUUID() });
    await until(list, (l) => l.live.find((s) => s.id === session)?.state === 'thinking');
    expect(
      (
        await call<{ disposition: string }>('/sessions/send', {
          session,
          text: 'Queued after',
          clientId: randomUUID(),
        })
      ).disposition,
    ).toBe('queued');
    await call('/sessions/stop', { session });
    await until(list, (l) => l.live.find((s) => s.id === session)?.state === 'idle');
    await sleep(3000);
    // The queued message never reached the model.
    expect(
      fake.requests.slice(before).some((r) => JSON.stringify(r.messages).includes('Queued after')),
    ).toBe(false);
  }, 60_000);

  it('ends, then can be continued from a browser or in a terminal', async () => {
    expect(await call('/sessions/end', { session })).toEqual({ ended: true });
    const ended = await until(
      list,
      (l) => !l.live.some((s) => s.id === session) && l.recent.some((s) => s.id === session),
      40_000,
    );
    const view = ended.recent.find((s) => s.id === session)!;
    expect(view).toMatchObject({ via: 'dashboard', canContinue: true });
    expect(view.terminal).toBe(`cd '${repo}' && mypi --session ${session}`);
    // From a browser: the same session, its history kept.
    await call('/sessions/continue', { session });
    await until(list, (l) => l.live.some((s) => s.id === session && s.via === 'dashboard'));
    // Sent while it starts: "trying again" (the page retries with the same id), then delivered.
    const id = randomUUID();
    await until(
      () => call('/sessions/send', { session, text: 'Back again', clientId: id }),
      () => true,
    );
    await until(
      () => items(session),
      (all) => said(all).includes('You said: Back again'),
    );
    expect(said(await items(session))).toContain('You said: Hello from the phone');
    await call('/sessions/end', { session });
    await until(list, (l) => !l.live.some((s) => s.id === session), 40_000);
  }, 120_000);

  it.skipIf(!haveTmux)(
    'the terminal command picks it up where it was',
    async () => {
      terminal = openTerminal(MYPI, ['--session', session], {
        cwd: repo,
        env: { ...env, TERM: 'xterm-256color' },
      });
      await until(list, (l) => l.live.some((s) => s.id === session && s.mode === 'tui'));
      await terminal.waitFor('You said: Back again');
    },
    60_000,
  );
});
