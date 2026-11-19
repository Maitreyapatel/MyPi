// `mypi daemon start`: what the systemd unit and the macOS login item run (autostart). It starts
// the background service, waits until it leads, and exits. Under systemd it takes over one already
// running outside the unit, so the unit supervises it; under launchd (every two minutes) it exits
// at once while one answers. The service gets the user's login-shell environment, so sessions and
// research runs find the same programs and keys as in a terminal.
import { execFile, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ResolvedContext } from '../context.js';
import { daemonHealth, installedLauncher } from './client.js';

/** Never taken from the login shell: sign-ins, and what systemd or launchd set for the service. */
const DROP = new Set([
  'MYPI_TEAM_TOKEN',
  'MYPI_PIDFILE',
  'MYPI_AUTOSTART',
  'XPC_SERVICE_NAME',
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
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
/**
 * The environment a login shell has (PATH, keys), or {} when it does not answer in 10 s. This
 * Node prints it as JSON after a marker (whatever a profile prints first is skipped), so it works
 * with any shell and any `env`. Nothing can be typed in: a profile that asks gets no answer.
 */
export function loginShellEnv(
  shell = process.env.SHELL || userInfo().shell || '/bin/sh',
): Promise<Record<string, string>> {
  const print = `printf '${MARK}\\n'; exec ${quote(process.execPath)} -e 'process.stdout.write(JSON.stringify(process.env))'`;
  return new Promise((resolve) => {
    const child = execFile(
      shell,
      ['-lic', print],
      { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: process.env },
      (_error, stdout) => {
        const at = stdout?.lastIndexOf(`${MARK}\n`) ?? -1;
        if (at < 0) return resolve({});
        try {
          const all = JSON.parse(stdout.slice(at + MARK.length + 1)) as Record<string, string>;
          resolve(Object.fromEntries(Object.entries(all).filter(([key]) => !DROP.has(key))));
        } catch {
          resolve({});
        }
      },
    );
    child.stdin?.end();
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
  const launchd = process.env.MYPI_AUTOSTART === 'launchd';
  // The login item's check every two minutes: nothing to do while the service answers.
  if (launchd && (await daemonHealth(context))) return 0;
  const shellEnv = pidFile || launchd ? await loginShellEnv() : {};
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
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...shellEnv,
    ...ours,
    MYPI_DAEMON: '1',
    MYPI_SHELL_ENV: shellEnv.PATH ? 'ok' : 'none',
  };
  // Only this check is the login item's; the service and what it starts are not.
  delete env.MYPI_AUTOSTART;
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
