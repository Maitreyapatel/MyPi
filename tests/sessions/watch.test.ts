import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { configureAgent, fakeOpenAI, type FakeOpenAI } from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.18: watching a session. A real Pi (RPC mode, the MyPi extension) runs a command and writes a
// reply in pieces; a watcher gets a snapshot, the tool live, the text as it comes, and each saved
// message from the session file.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let fake: FakeOpenAI;
let pi: PiRpc | undefined;
type Event = Record<string, unknown> & { type: string };
const list = () =>
  ipc<{ live: SessionView[]; recent: SessionView[] }>(
    socket,
    '/sessions/list',
    {},
    { timeout: 5000 },
  );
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
/** Follow a session's feed over the socket. */
function watch(session: string, since?: string) {
  const events: Event[] = [];
  const stop = new AbortController();
  const query = new URLSearchParams({ topic: 'session', session, ...(since ? { since } : {}) });
  const done = ipcStream(socket, `/feed?${query}`, (e) => events.push(e as Event), stop.signal);
  return { events, stop: () => stop.abort(), done };
}
beforeAll(async () => {
  dir = await tempDir('mypi-watch-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  fake = await fakeOpenAI((_request, index) =>
    index === 0
      ? { toolCalls: [{ name: 'bash', arguments: { command: 'sleep 1 && echo checked' } }] }
      : { chunks: ['All ', 'good.\nThe check ', 'printed one line.'] },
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

describe('watching a session', () => {
  it('streams a reply and its tools, then the saved messages', async () => {
    pi = new PiRpc(env, repo);
    const id = (await until(list, (l) => l.live.length === 1)).live[0]!.id;
    const w = watch(id);
    await until(
      async () => w.events,
      (e) => e.some((x) => x.type === 's.snapshot'),
    );
    await pi.prompt('Check the build');
    await until(
      async () => w.events,
      (e) => e.filter((x) => x.type === 's.items').length >= 3,
    );
    await sleep(500);
    w.stop();
    const types = w.events.map((e) => e.type);
    expect(types[0]).toBe('s.snapshot');
    // The tool, live, with its output once done.
    const tools = w.events.flatMap((e) =>
      e.type === 's.live' ? ((e.tools as Event[]) ?? []) : [],
    );
    expect(tools.some((t) => t.label === 'bash: sleep 1 && echo checked')).toBe(true);
    expect(tools.some((t) => t.done === true && String(t.tail).includes('checked'))).toBe(true);
    // The reply as it was written: whole lines, then the rest once saved.
    const text = w.events
      .map((e) => (e.type === 's.live' && typeof e.text === 'string' ? e.text : ''))
      .join('');
    expect(text).toContain('All good.\n');
    // Saved messages, from the file, in order (a result that came later joins its call).
    const items: SessionItem[] = [];
    for (const item of w.events.flatMap((e) =>
      e.type === 's.items' ? (e.items as SessionItem[]) : [],
    ))
      if (item.kind === 'tool' && item.result) {
        const call = items.find((i) => i.id === item.id);
        expect(call).toBeDefined();
        if (call?.kind === 'tool') call.output = item.output!;
      } else items.push(item);
    expect(items.find((i) => i.kind === 'tool')).toMatchObject({
      label: 'bash: sleep 1 && echo checked',
      output: { head: 'checked\n' },
    });
    expect(
      items.map((i) => i.kind),
      JSON.stringify(items, null, 1).slice(0, 3000),
    ).toEqual(['user', 'tool', 'assistant']);
    expect(items[2]).toMatchObject({ text: 'All good.\nThe check printed one line.' });
    expect(types).toContain('s.state');
    // A page of history says the same.
    const page = await ipc<{ items: SessionItem[]; leaf: string }>(socket, '/sessions/get', {
      session: id,
    });
    expect(page.items.map((i) => i.kind)).toEqual(['user', 'tool', 'assistant']);
  }, 60_000);

  it('a page that comes back gets only what it missed', async () => {
    const id = (await list()).live[0]!.id;
    const page = await ipc<{ leaf: string }>(socket, '/sessions/get', { session: id });
    const w = watch(id, page.leaf);
    await until(
      async () => w.events,
      (e) => e.some((x) => x.type === 's.snapshot'),
    );
    w.stop();
    expect(w.events.filter((e) => e.type === 's.items')).toEqual([]);
  }, 30_000);

  it('an ended session gives its history and says it ended', async () => {
    const id = (await list()).live[0]!.id;
    await pi!.close();
    pi = undefined;
    await until(list, (l) => !l.live.length && l.recent.some((s) => s.id === id), 40_000);
    // Its history, then word that it is not running (the feed stays quiet until the page leaves).
    const w = watch(id);
    await until(
      async () => w.events,
      (e) => e.some((x) => x.type === 's.ended'),
    );
    w.stop();
    expect(w.events.map((e) => e.type)).toEqual(['s.items', 's.ended']);
  }, 60_000);
});
