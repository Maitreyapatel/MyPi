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
import { mypi, piDir, PiRpc, testEnv, type Env } from '../helpers/cli.js';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeOpenAI,
  type FakeRequest,
} from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.18: acting on a running session from a browser. A message is delivered as if typed (once,
// even when the page retries), queued while the agent works, never run as a command; Stop ends
// the turn; with approvals on, a command waits for a matching answer, and no answer means no.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let fake: FakeOpenAI;
let pi: PiRpc | undefined;
type Event = Record<string, unknown> & { type: string };
const lastUser = (request: FakeRequest) =>
  messageText([...request.messages].reverse().find((m) => m.role === 'user')?.content);
const call = <T = Record<string, unknown>>(path: string, body: Record<string, unknown>) =>
  ipc<T>(socket, path, body, { timeout: 20_000 });
const list = () => call<{ live: SessionView[] }>('/sessions/list', {});
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read().catch(() => undefined);
    if (last !== undefined && ok(last)) return last;
    await sleep(100);
  }
  throw new Error(`timed out; last: ${JSON.stringify(last)}`);
}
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
const send = (session: string, text: string, extra: Record<string, unknown> = {}) =>
  call<{ disposition: string }>('/sessions/send', {
    session,
    text,
    clientId: randomUUID(),
    _remote: { browser: 'Chrome on Android' },
    ...extra,
  });
let session = '';
beforeAll(async () => {
  dir = await tempDir('mypi-act-');
  // Short approval waits for the tests (ten minutes for people).
  env = testEnv(dir.path, { MYPI_APPROVAL_MS: '3000' });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  fake = await fakeOpenAI((request) => {
    const asked = lastUser(request);
    const last = request.messages.at(-1);
    // After a tool ran (or was blocked), the agent wraps up.
    if (last?.role === 'tool') return { text: 'Done with that.' };
    if (asked.includes('slowly')) return { text: 'Thinking it over.', delayMs: 2500 };
    if (asked.includes('run the check'))
      return { toolCalls: [{ name: 'bash', arguments: { command: 'echo ran-it' } }] };
    return { text: 'OK.' };
  });
  await mypi(env, repo, 'setup', '--local');
  await configureAgent(piDir(env), fake.url);
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
  pi = new PiRpc(env, repo);
  session = (await until(list, (l) => l.live.length === 1)).live[0]!.id;
}, 120_000);
afterAll(async () => {
  await pi?.close();
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await fake?.close();
  await dir?.cleanup();
});
const idle = () => until(list, (l) => l.live[0]?.state === 'idle' && !l.live[0]?.queued);
/** A turn that a message started: the model was asked (`asks` more times), then the agent is idle. */
async function turn(before: number, asks = 1) {
  await until(
    async () => fake.requests.length,
    (n) => n >= before + asks,
  );
  await idle();
}

describe('acting on a session', () => {
  it('delivers a message as if typed, once, and labels it with the browser', async () => {
    const clientId = randomUUID();
    const before = fake.requests.length;
    const first = await send(session, 'Hello from the phone', { clientId });
    expect(first.disposition).toBe('started');
    // The page tried again with the same message: the same answer, no second delivery.
    expect((await send(session, 'Hello from the phone', { clientId })).disposition).toBe('started');
    await turn(before);
    await sleep(500);
    expect(fake.requests.length - before).toBe(1);
    const page = await call<{ items: SessionItem[] }>('/sessions/get', { session });
    const hello = page.items.find((i) => i.kind === 'user' && i.text === 'Hello from the phone');
    expect(hello).toMatchObject({ from: 'Chrome on Android' });
  }, 60_000);

  it('queues a message while the agent works, and refuses commands and masks', async () => {
    const before = fake.requests.length;
    expect((await send(session, 'Answer slowly')).disposition).toBe('started');
    await until(list, (l) => l.live[0]?.state === 'thinking');
    expect((await send(session, 'Then this')).disposition).toBe('queued');
    await turn(before, 2);
    await expect(send(session, '/research stop all')).rejects.toThrow(/terminal command/);
    await expect(send(session, '!rm -rf build')).rejects.toThrow(/terminal command/);
    const next = fake.requests.length;
    expect(
      (await send(session, '/etc/hosts is the file to read', { asText: true })).disposition,
    ).toBe('started');
    await turn(next);
    await expect(send(session, 'my key is [REDACTED]')).rejects.toThrow(/masked secret/);
  }, 60_000);

  it('Stop ends what the agent is doing', async () => {
    await send(session, 'Answer slowly again');
    await until(list, (l) => l.live[0]?.state === 'thinking');
    expect(await call('/sessions/stop', { session })).toEqual({ stopped: true });
    await until(list, (l) => l.live[0]?.state === 'idle', 5000);
  }, 30_000);

  it('with approvals on, a command waits for a matching answer', async () => {
    expect(await call('/sessions/approvals', { session, on: true })).toEqual({ approvals: true });
    const w = watch(session);
    await until(
      async () => w.events,
      (e) => e.some((x) => x.type === 's.snapshot'),
    );
    // Allowed: the command runs.
    await send(session, 'Please run the check');
    const asked = (
      await until(
        async () => w.events,
        (e) => e.some((x) => x.type === 's.approval'),
      )
    ).find((x) => x.type === 's.approval')!;
    expect(asked).toMatchObject({ label: 'bash: echo ran-it', cut: false });
    await until(list, (l) => l.live[0]?.waiting?.kind === 'approval');
    await expect(
      call('/sessions/approve', { session, approval: asked.approval, allow: true, hash: 'wrong' }),
    ).rejects.toThrow(/not what this computer asked about/);
    await call('/sessions/approve', {
      session,
      approval: asked.approval,
      allow: true,
      hash: asked.hash,
    });
    await idle();
    const ran = await call<{ items: SessionItem[] }>('/sessions/get', { session });
    expect(ran.items.some((i) => i.kind === 'tool' && i.output?.head.includes('ran-it'))).toBe(
      true,
    );
    // Blocked: it does not run, and the agent hears why.
    w.events.length = 0;
    await send(session, 'Please run the check again');
    const second = (
      await until(
        async () => w.events,
        (e) => e.some((x) => x.type === 's.approval'),
      )
    ).find((x) => x.type === 's.approval')!;
    await call('/sessions/approve', {
      session,
      approval: second.approval,
      allow: false,
      _remote: { browser: 'Chrome on Android' },
    });
    await idle();
    const done = w.events.find(
      (x) => x.type === 's.approval-done' && x.approval === second.approval,
    );
    expect(done).toMatchObject({ allow: false, why: 'Blocked from Chrome on Android.' });
    // No answer in time: blocked, and the turn ends.
    w.events.length = 0;
    await send(session, 'Please run the check once more');
    await until(
      async () => w.events,
      (e) => e.some((x) => x.type === 's.approval-done' && x.why === 'No answer in time.'),
      15_000,
    );
    await idle();
    w.stop();
    await call('/sessions/approvals', { session, on: false });
  }, 90_000);
});
