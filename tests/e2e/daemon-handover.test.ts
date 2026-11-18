import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import { holdLock } from '../../apps/mypi/src/daemon/lock.js';
import { MYPI, mypi, testEnv, type Env } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';

// One daemon leads a memory, and a new one takes over without a moment where nothing answers:
// the new one puts its socket in place in one step, the old one finishes and lets go of the lock.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
let socket: string;
let lockFile: string;
interface Health {
  pid: number;
  build: string;
}
const health = () => ipc<Health>(socket, '/health', undefined, { timeout: 2000 });
/**
 * Whether a daemon leads (holds the lock) within a moment. A successor takes the lock up to
 * 100 ms after the old one lets go; this check never keeps the lock itself.
 */
async function led() {
  for (let i = 0; i < 20; i++) {
    const lock = holdLock(lockFile);
    if (!lock) return true;
    lock.release();
    await sleep(100);
  }
  return false;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
beforeAll(async () => {
  dir = await tempDir();
  env = testEnv(dir.path);
  repo = join(dir.path, 'repo');
  mkdirSync(repo, { recursive: true });
  await mypi(env, repo, 'setup');
  await mypi(env, repo, 'remember', 'Deploy this service with make ship');
  const paths = mypiPaths(env);
  const context = pickContext(paths)!;
  const dirs = contextDirs(paths, context.id, env);
  socket = dirs.socket;
  lockFile = join(dirs.state, 'daemon.lock');
}, 120_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

/** Calls the daemon over and over until stopped; counts the ones that got no answer. */
function traffic() {
  let stop = false;
  const failures: string[] = [];
  let answered = 0;
  const loops = Array.from({ length: 4 }, async () => {
    while (!stop) {
      try {
        await ipc(socket, '/memory/search', { query: 'deploy' }, { timeout: 10_000 });
        answered++;
      } catch (error) {
        failures.push(String(error));
      }
    }
  });
  return {
    async end() {
      stop = true;
      await Promise.all(loops);
      return { answered, failures };
    },
  };
}

test('restarts hand the memory over with every request answered', async () => {
  const first = await health();
  // The daemon leads: it holds the memory's lock.
  expect(await led()).toBe(true);
  const load = traffic();
  const pids = [first.pid];
  for (let i = 0; i < 5; i++) {
    expect(await mypi(env, repo, 'daemon', 'restart', '--force')).toMatch(/Restarted/);
    pids.push((await health()).pid);
  }
  const { answered, failures } = await load.end();
  expect(failures).toEqual([]);
  expect(answered).toBeGreaterThan(50);
  expect(new Set(pids).size).toBe(pids.length);
  // The old daemons are gone, the newest leads, and no temporary socket names are left.
  for (let i = 0; i < 100 && pids.slice(0, -1).some(alive); i++) await sleep(100);
  expect(pids.slice(0, -1).filter(alive)).toEqual([]);
  expect(await led()).toBe(true);
  expect(readdirSync(dirname(socket)).filter((n) => /^d\d+\.s$/.test(n))).toEqual([]);
}, 180_000);

test('a second daemon without take-over leaves the leader alone', async () => {
  const leader = await health();
  const child = spawn(MYPI, ['daemon', 'run', '--context', pickContext(mypiPaths(env))!.id], {
    env,
    cwd: repo,
    stdio: 'ignore',
  });
  const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
  expect(code).toBe(0);
  expect((await health()).pid).toBe(leader.pid);
}, 60_000);

test('a stop from a MyPi before 0.16 (no build sent) is refused', async () => {
  const leader = await health();
  const reply = await ipc<{ ok: boolean; refused?: string }>(socket, '/shutdown', {});
  expect(reply.ok).toBe(false);
  await sleep(300);
  expect((await health()).pid).toBe(leader.pid);
});

test('a daemon killed outright lets go of the lock, and the next one leads', async () => {
  const leader = await health();
  process.kill(leader.pid, 'SIGKILL');
  for (let i = 0; i < 50 && alive(leader.pid); i++) await sleep(100);
  // Nothing holds the lock now (the operating system let go of it).
  const free = holdLock(lockFile);
  expect(free).not.toBeNull();
  free!.release();
  await mypi(env, repo, 'memory', 'list');
  const next = await health();
  expect(next.pid).not.toBe(leader.pid);
  expect(await led()).toBe(true);
}, 60_000);

test('a request the page started before a hand-over is still answered by the old daemon', async () => {
  // The local page: a one-time address, then a session (cookie and CSRF token).
  const address = new URL((await mypi(env, repo, 'ui', '--print')).match(/http:\S+/)![0]);
  const ticket = new URLSearchParams(address.hash.slice(1)).get('ticket');
  const start = await fetch(new URL('/session', address), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ticket }),
  });
  const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
  const { csrf } = (await start.json()) as { csrf: string };
  const old = await health();
  // A request whose body arrives slowly: half now, the rest once the old daemon is stopping.
  const body = JSON.stringify({ query: 'deploy' });
  const req = request(new URL('/api/memory/search', address), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      cookie,
      'x-mypi-csrf': csrf,
    },
  });
  const reply = new Promise<{ status: number; text: string }>((resolve, reject) => {
    req.on('response', (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => (text += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
  });
  req.write(body.slice(0, 6));
  await sleep(300);
  const restart = mypi(env, repo, 'daemon', 'restart', '--force');
  // The successor answers on the socket; the old daemon notices within 2 s and starts to drain.
  for (let i = 0; i < 100 && (await health().catch(() => old)).pid === old.pid; i++)
    await sleep(100);
  await sleep(3500);
  expect(alive(old.pid)).toBe(true);
  req.end(body.slice(6));
  const { status, text } = await reply;
  expect(status).toBe(200);
  expect(text).toContain('make ship');
  expect(await restart).toMatch(/Restarted/);
  for (let i = 0; i < 100 && alive(old.pid); i++) await sleep(100);
  expect(alive(old.pid)).toBe(false);
}, 120_000);
