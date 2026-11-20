import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { childEnv, contextDirs, ipc, mypiPaths, pickContext, UserError } from '@mypi/shared';

/** The running daemon of the selected memory, found without loading the CLI. */
export interface DaemonHandle {
  context: string;
  socket: string;
  state: string;
}
export function findDaemon(env: NodeJS.ProcessEnv = process.env): DaemonHandle | null {
  const paths = mypiPaths(env);
  const context = pickContext(paths, env.MYPI_CONTEXT);
  if (!context) return null;
  const dirs = contextDirs(paths, context.id, env);
  return { context: context.id, socket: dirs.socket, state: dirs.state };
}
/** The launcher install.sh wrote (it runs the newest installed release), if any. */
function installedLauncher(env: NodeJS.ProcessEnv): string | null {
  const bin = join(env.HOME ?? homedir(), '.local', 'bin', env.MYPI_COMMAND_NAME || 'mypi');
  try {
    return readFileSync(bin, 'utf8').includes('MyPi launcher (install.sh)') ? bin : null;
  } catch {
    return null;
  }
}
/**
 * Start the daemon in the background. This server can outlive an upgrade, so it starts the
 * installed launcher (the newest release) when there is one, else the MyPi that runs it.
 */
export function spawnDaemon(handle: DaemonHandle) {
  mkdirSync(handle.state, { recursive: true, mode: 0o700 });
  const out = openSync(join(handle.state, 'daemon.log'), 'a', 0o600);
  const through = installedLauncher(process.env);
  const command = through ? [through] : [process.execPath, ...process.execArgv, process.argv[1]!];
  const child = spawn(
    command[0]!,
    [...command.slice(1), 'daemon', 'run', '--context', handle.context],
    {
      detached: true,
      stdio: ['ignore', out, out],
      env: childEnv(process.env, { MYPI_DAEMON: '1' }),
    },
  );
  child.unref();
  closeSync(out);
}
const alive = (socket: string) =>
  ipc(socket, '/health', undefined, { timeout: 300 }).then(
    () => true,
    () => false,
  );
/** Wait up to `ms` for the daemon, starting it if nothing answers. */
export async function wakeDaemon(handle: DaemonHandle, ms = 5000): Promise<void> {
  if (await alive(handle.socket)) return;
  spawnDaemon(handle);
  for (let waited = 0; waited < ms; waited += 150) {
    await sleep(150);
    if (await alive(handle.socket)) return;
  }
  throw new UserError(
    'The MyPi background service did not start.',
    `See ${join(handle.state, 'daemon.log')}, or run mypi doctor.`,
  );
}
