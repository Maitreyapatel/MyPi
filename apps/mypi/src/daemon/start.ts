// `mypi daemon start`: what the systemd unit runs (autostart). It starts the background service
// (or takes over one already running outside the unit, so the unit supervises it), waits until it
// leads, and exits. The service gets the user's login-shell environment, so research runs find
// the same programs and keys as in a terminal.
import { execFile, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ResolvedContext } from '../context.js';
import { daemonHealth, installedLauncher } from './client.js';

/** Never taken from the login shell: sign-ins, and what systemd sets for this unit itself. */
const DROP = new Set([
  'MYPI_TEAM_TOKEN',
  'MYPI_PIDFILE',
  'INVOCATION_ID',
  'JOURNAL_STREAM',
  'NOTIFY_SOCKET',
  'MANAGERPID',
  'LISTEN_PID',
  'LISTEN_FDS',
  'LISTEN_FDNAMES',
  'PWD',
  'OLDPWD',
  'SHLVL',
  '_',
]);
const MARK = 'MYPI-ENV-START';
/** The environment a login shell has (PATH, keys), or {} when it does not answer in 10 s. */
export function loginShellEnv(
  shell = process.env.SHELL || '/bin/sh',
): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-lic', `printf '\\0${MARK}\\0'; env -0`],
      { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: process.env },
      (error, stdout) => {
        const at = stdout?.indexOf(`\0${MARK}\0`) ?? -1;
        if (at < 0) return resolve({});
        const vars: Record<string, string> = {};
        for (const pair of stdout.slice(at + MARK.length + 2).split('\0')) {
          const eq = pair.indexOf('=');
          if (eq > 0 && !DROP.has(pair.slice(0, eq))) vars[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
        resolve(error && !Object.keys(vars).length ? {} : vars);
      },
    );
  });
}
const pidIn = (file: string) => {
  try {
    return Number(readFileSync(file, 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
};
export async function daemonStart(context: ResolvedContext): Promise<number> {
  const pidFile = process.env.MYPI_PIDFILE;
  const shellEnv = pidFile ? await loginShellEnv() : {};
  // The shell's PATH and keys win over the unit's bare environment; the unit's own variables
  // (which memory, where its files are) win over the shell's.
  const ours = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        key.startsWith('MYPI_') ||
        key.startsWith('XDG_') ||
        key === 'HOME' ||
        key === 'PI_CODING_AGENT_DIR',
    ),
  );
  const env = {
    ...process.env,
    ...shellEnv,
    ...ours,
    MYPI_DAEMON: '1',
    MYPI_SHELL_ENV: shellEnv.PATH ? 'ok' : 'none',
  };
  const running = await daemonHealth(context);
  if (running?.supervised && pidFile && pidIn(pidFile) === running.pid) return 0;
  const launcher = installedLauncher() ?? process.argv[1]!;
  const command = installedLauncher()
    ? [launcher]
    : [process.execPath, ...process.execArgv, launcher];
  mkdirSync(context.dirs.state, { recursive: true, mode: 0o700 });
  const out = openSync(join(context.dirs.state, 'daemon.log'), 'a', 0o600);
  const child = spawn(
    command[0]!,
    [
      ...command.slice(1),
      'daemon',
      'run',
      '--context',
      context.id,
      // One already runs outside the unit: take it over, so the unit supervises this memory.
      ...(running ? ['--take-over', '--restart'] : []),
    ],
    { detached: true, stdio: ['ignore', out, out], env },
  );
  child.unref();
  closeSync(out);
  // Ready when the new daemon answers and (under the unit) has written the PID file.
  for (let i = 0; i < 600; i++) {
    await sleep(100);
    const now = await daemonHealth(context);
    if (now && now.pid !== running?.pid && (!pidFile || pidIn(pidFile) === now.pid)) return 0;
  }
  return 1;
}
