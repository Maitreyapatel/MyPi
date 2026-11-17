import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import mypi from '../../packages/extension/src/index.js';

// Pi 1.3 sends session_shutdown, then makes the old ctx throw on every use (/new, /resume,
// /fork, /reload). A late throw from a MyPi timer is an uncaught exception, and Pi exits.
const STALE = 'This extension ctx is stale after session replacement or reload.';
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanup.length) cleanup.pop()!();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-ext-'));
  const socket = join(dir, 'd.sock');
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let hold = false;
  let streams = 0;
  const open = new Set<import('node:http').ServerResponse>();
  const server: Server = createServer((req, res) => {
    if (req.url === '/events') {
      // Stays open until the test ends it, as the daemon does when it hands over.
      streams++;
      res.writeHead(200);
      res.write('{"type":"hello"}\n');
      open.add(res);
      res.on('close', () => open.delete(res));
      return;
    }
    const reply = (body: unknown) => res.end(JSON.stringify(body));
    if (req.url === '/session/start')
      return void (hold ? held : Promise.resolve()).then(() => reply({ widget: ['Welcome back'] }));
    reply(req.url === '/research/list' ? { tasks: [] } : {});
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const pi = new Proxy(
    {
      on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) =>
        handlers.set(name, [...(handlers.get(name) ?? []), fn]),
      events: { on: () => {}, emit: () => {} },
    } as Record<string, unknown>,
    { get: (target, key: string) => target[key] ?? (() => {}) },
  );
  const previous = process.env.MYPI_SOCKET;
  process.env.MYPI_SOCKET = socket;
  mypi(pi as never);
  process.env.MYPI_SOCKET = previous;

  let stale = false;
  const widgets: unknown[] = [];
  const active = <T>(value: T) => {
    if (stale) throw new Error(STALE);
    return value;
  };
  const notes: string[] = [];
  const ui = {
    setWidget: (_key: string, lines: unknown) => widgets.push(lines),
    setStatus() {},
    notify: (text: string) => notes.push(text),
  };
  const ctx = {
    get ui() {
      return active(ui);
    },
    get hasUI() {
      return active(true);
    },
    get cwd() {
      return active('/repo');
    },
    get sessionManager() {
      return active({ getSessionId: () => 's1', getEntries: () => [] });
    },
  };
  const emit = async (name: string) => {
    for (const fn of handlers.get(name) ?? []) await fn({ type: name }, ctx);
  };
  return {
    emit,
    widgets,
    hold: () => (hold = true),
    release,
    streams: () => streams,
    notes,
    /** End every open event stream (a hand-over), or send an event on them. */
    endStreams: () => {
      for (const res of open) res.end();
    },
    send: (event: Record<string, unknown>) => {
      for (const res of open) res.write(`${JSON.stringify(event)}\n`);
    },
    replace: async () => {
      await emit('session_shutdown');
      stale = true;
    },
  };
}

test('replacing the session within a minute does not crash Pi with the welcome timer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const pi = await setup();
  await pi.emit('session_start');
  expect(pi.widgets).toEqual([['Welcome back']]);
  await pi.replace(); // the user types /new 10 seconds in
  expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
});

test('the welcome widget still clears after a minute in a session that stays', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const pi = await setup();
  await pi.emit('session_start');
  vi.advanceTimersByTime(60_000);
  expect(pi.widgets).toEqual([['Welcome back'], undefined]);
});

test('a session replaced while MyPi is still starting leaves the old ctx alone', async () => {
  const pi = await setup();
  pi.hold();
  const starting = pi.emit('session_start');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await pi.replace();
  pi.release();
  await expect(starting).resolves.toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(pi.widgets).toEqual([]);
  expect(pi.streams()).toBe(0); // no event stream left open for the ended session
});

const until = async (check: () => boolean, ms = 3000) => {
  for (let waited = 0; !check() && waited < ms; waited += 20)
    await new Promise((resolve) => setTimeout(resolve, 20));
  return check();
};

test('the event stream comes back after the background service is replaced', async () => {
  const pi = await setup();
  await pi.emit('session_start');
  expect(await until(() => pi.streams() === 1)).toBe(true);
  pi.endStreams(); // the old daemon hands over and ends its streams
  expect(await until(() => pi.streams() === 2)).toBe(true);
  pi.send({ type: 'notify', message: 'from the new daemon' });
  expect(await until(() => pi.notes.includes('from the new daemon'))).toBe(true);
  await pi.replace();
});

test('an ended session does not reconnect', async () => {
  const pi = await setup();
  await pi.emit('session_start');
  expect(await until(() => pi.streams() === 1)).toBe(true);
  await pi.replace();
  pi.endStreams();
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(pi.streams()).toBe(1);
});
