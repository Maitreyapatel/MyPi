import { spawn } from 'node:child_process';
import { openSync, closeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ipc, UserError } from '@mypi/shared';
import type { ResolvedContext } from '../context.js';
import { BUILD, COMMAND } from '../version.js';

interface Health {
  build: string;
  pid: number;
  busy: boolean;
}
async function health(socket: string): Promise<Health | null> {
  try {
    return await ipc<Health>(socket, '/health', undefined, { timeout: 1500 });
  } catch {
    return null;
  }
}
function spawnDaemon(context: ResolvedContext) {
  mkdirSync(context.dirs.state, { recursive: true, mode: 0o700 });
  const out = openSync(join(context.dirs.state, 'daemon.log'), 'a', 0o600);
  const child = spawn(
    process.execPath,
    [...process.execArgv, process.argv[1]!, 'daemon', 'run', '--context', context.id],
    {
      detached: true,
      stdio: ['ignore', out, out],
      env: { ...process.env, MYPI_DAEMON: '1' },
    },
  );
  child.unref();
  closeSync(out);
}
/** Start a daemon only if none answers (never replaces one; used by long-running coordinators). */
export async function wakeDaemon(context: ResolvedContext): Promise<void> {
  if (await health(context.dirs.socket)) return;
  spawnDaemon(context);
}
/** Return the socket of a running daemon for this build, starting or replacing one if needed. */
export async function ensureDaemon(context: ResolvedContext): Promise<string> {
  const socket = context.dirs.socket;
  const current = await health(socket);
  if (current?.build === BUILD) return socket;
  if (current && !current.busy) {
    await ipc(socket, '/shutdown', {}).catch(() => {});
    for (let i = 0; i < 20 && (await health(socket)); i++) await sleep(100);
  } else if (current) return socket;
  spawnDaemon(context);
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    if (await health(socket)) return socket;
  }
  throw new UserError(
    'The MyPi background service did not start.',
    `See ${join(context.dirs.state, 'daemon.log')} or run \`${COMMAND} doctor\`.`,
  );
}
export async function call<T = unknown>(
  context: ResolvedContext,
  path: string,
  body: unknown = {},
  timeout = 30_000,
): Promise<T> {
  return ipc<T>(await ensureDaemon(context), path, body, { timeout });
}
