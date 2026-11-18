import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ipc, UserError } from '@mypi/shared';
import type { ResolvedContext } from '../context.js';
import { BUILD, COMMAND } from '../version.js';

interface Health {
  build: string;
  pid: number;
  busy: boolean;
  /** Started by the systemd unit (autostart, 0.17 on). */
  supervised?: boolean;
}
/** The running daemon of this memory, if one answers. */
export const daemonHealth = (context: ResolvedContext) => health(context.dirs.socket);
async function health(socket: string): Promise<Health | null> {
  try {
    return await ipc<Health>(socket, '/health', undefined, { timeout: 1500 });
  } catch {
    return null;
  }
}
/** The launcher install.sh wrote (it always runs the newest installed release), if any. */
export function installedLauncher(env: NodeJS.ProcessEnv = process.env): string | null {
  const bin = join(env.HOME ?? homedir(), '.local', 'bin', COMMAND);
  try {
    return readFileSync(bin, 'utf8').includes('MyPi launcher (install.sh)') ? bin : null;
  } catch {
    return null;
  }
}
function spawnDaemon(context: ResolvedContext, extra: string[] = [], through?: string | null) {
  mkdirSync(context.dirs.state, { recursive: true, mode: 0o700 });
  const out = openSync(join(context.dirs.state, 'daemon.log'), 'a', 0o600);
  const command = through ? [through] : [process.execPath, ...process.execArgv, process.argv[1]!];
  const child = spawn(
    command[0]!,
    [...command.slice(1), 'daemon', 'run', '--context', context.id, ...extra],
    {
      detached: true,
      stdio: ['ignore', out, out],
      env: { ...process.env, MYPI_DAEMON: '1' },
    },
  );
  child.unref();
  closeSync(out);
}
/**
 * Start a daemon only if none answers (never replaces one). Used by long-running coordinators,
 * which may be older than what is installed: the daemon comes from the installed launcher.
 */
export async function wakeDaemon(context: ResolvedContext): Promise<void> {
  if (await health(context.dirs.socket)) return;
  spawnDaemon(context, [], installedLauncher());
}
/**
 * Hand the memory to a daemon of this build: it gets ready beside the running one and takes over
 * without a moment with no socket. Resolves once this build answers (or the old one still does).
 */
export async function replaceDaemon(
  context: ResolvedContext,
  restart = false,
): Promise<Health | null> {
  const before = await health(context.dirs.socket);
  spawnDaemon(context, restart ? ['--take-over', '--restart'] : ['--take-over']);
  // A daemon from before 0.16 must stop before the new one can start: allow for that.
  for (let i = 0; i < 250; i++) {
    await sleep(100);
    const now = await health(context.dirs.socket);
    if (now?.build === BUILD && now.pid !== before?.pid) return now;
    if (now?.build === BUILD && !restart) return now;
  }
  return health(context.dirs.socket);
}
/** Return the socket of a running daemon for this build, starting or replacing one if needed. */
export async function ensureDaemon(context: ResolvedContext): Promise<string> {
  const socket = context.dirs.socket;
  const current = await health(socket);
  if (current?.build === BUILD) return socket;
  // A busy daemon of another build keeps running; it hands over by itself once idle.
  if (current?.busy) return socket;
  if (current) {
    if (await replaceDaemon(context)) return socket;
  } else {
    spawnDaemon(context);
    for (let i = 0; i < 60; i++) {
      await sleep(100);
      if (await health(socket)) return socket;
    }
  }
  throw new UserError(
    'The MyPi background service did not start.',
    `See ${join(context.dirs.state, 'daemon.log')} or run \`${COMMAND} doctor\`.`,
  );
}
/** Stop the daemon of this memory (it finishes its requests first). */
export async function stopDaemon(context: ResolvedContext): Promise<boolean> {
  const socket = context.dirs.socket;
  const before = await health(socket);
  if (!before) return false;
  await ipc(socket, '/shutdown', { from: BUILD }).catch(() => {});
  for (let i = 0; i < 200 && (await health(socket))?.pid === before.pid; i++) await sleep(100);
  return true;
}
export async function call<T = unknown>(
  context: ResolvedContext,
  path: string,
  body: unknown = {},
  timeout = 30_000,
): Promise<T> {
  return ipc<T>(await ensureDaemon(context), path, body, { timeout });
}
