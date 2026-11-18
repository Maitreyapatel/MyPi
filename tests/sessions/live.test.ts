import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { contextDirs, ipc, mypiPaths, pickContext, type SessionView } from '@mypi/shared';
import { mypi, piDir, PiRpc, testEnv, type Env } from '../helpers/cli.js';
import { configureAgent, fakeOpenAI, type FakeOpenAI } from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.18: each Pi session tells the background service it is live (its own channel), and what it
// is doing. A real Pi with the MyPi extension, in RPC mode, against a fake model.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let fake: FakeOpenAI;
let pi: PiRpc | undefined;
interface List {
  live: SessionView[];
  recent: SessionView[];
}
const list = () => ipc<List>(socket, '/sessions/list', {}, { timeout: 5000 });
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
beforeAll(async () => {
  dir = await tempDir('mypi-sessions-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  // The first reply runs a slow command, so the session is seen working on a tool.
  fake = await fakeOpenAI((_request, index) =>
    index % 2 === 0
      ? { toolCalls: [{ name: 'bash', arguments: { command: 'sleep 1.5 && echo done' } }] }
      : { text: 'All done.' },
  );
  await mypi(env, repo, 'setup', '--local');
  await configureAgent(piDir(env), fake.url);
  const paths = mypiPaths(env);
  socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
}, 120_000);
afterAll(async () => {
  await pi?.close();
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await fake?.close();
  await dir?.cleanup();
});

describe('live sessions', () => {
  it('a Pi session is listed live, with what it is doing', async () => {
    pi = new PiRpc(env, repo);
    const first = await until(list, (l) => l.live.length === 1);
    const session = first.live[0]!;
    expect(session).toMatchObject({
      live: true,
      mode: 'rpc',
      via: 'other',
      state: 'idle',
      cwd: repo,
    });
    expect(session.model).toBe('fixture/fixture');
    // It works on a tool, then is idle again.
    const done = pi.prompt('Run the slow check, please');
    const working = await until(list, (l) => l.live[0]?.state === 'tool');
    expect(working.live[0]!.tool).toBe('bash: sleep 1.5 && echo done');
    await done;
    await until(list, (l) => l.live[0]?.state === 'idle');
  }, 60_000);

  it('stays live across a hand-over to a new background service', async () => {
    const before = (await list()).live[0]!;
    const old = (await ipc<{ pid: number }>(socket, '/health')).pid;
    expect(await mypi(env, repo, 'daemon', 'restart', '--force')).toMatch(/Restarted/);
    // Listed by the new background service (the session reconnected to it).
    const after = await until(
      async () => ({
        pid: (await ipc<{ pid: number }>(socket, '/health')).pid,
        list: await list(),
      }),
      (r) => r.pid !== old && r.list.live.some((s) => s.id === before.id),
    ).then((r) => r.list);
    expect(after.live.find((s) => s.id === before.id)).toMatchObject({ live: true, mode: 'rpc' });
    // And it stays listed (no flapping while the old service finishes).
    const seen: number[] = [];
    for (let i = 0; i < 30; i++) {
      seen.push((await list()).live.length);
      await sleep(200);
    }
    expect(
      seen.every((n) => n === 1),
      JSON.stringify(seen),
    ).toBe(true);
  }, 60_000);

  it('after it ends, it is listed under recent, titled by what was asked first', async () => {
    const id = (await list()).live[0]!.id;
    await pi!.close();
    pi = undefined;
    const ended = await until(
      list,
      (l) => !l.live.some((s) => s.id === id) && l.recent.some((s) => s.id === id),
      40_000,
    );
    expect(ended.recent.find((s) => s.id === id)).toMatchObject({
      live: false,
      state: 'ended',
      title: 'Run the slow check, please',
    });
  }, 60_000);
});
