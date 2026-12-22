// Starting MyPi at login, so a computer with remote use on stays reachable. On Linux a systemd
// user unit per memory supervises its background service: `mypi daemon start` starts it and
// exits, the daemon writes the unit's PID file, and each successor (a newer release taking
// over) writes it too, so systemd follows the hand-over. Stopping the unit never stops research
// runs (KillMode=process). On macOS a LaunchAgent runs `mypi daemon start` at login and every two
// minutes after: it exits at once while the service answers, and starts it again if it stopped.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

export interface Autostart {
  /** The memory (context id) and the launcher that starts MyPi (~/.local/bin/mypi). */
  context: string;
  launcher: string;
  /** Paths the service needs to find this memory; never a token. */
  env: Record<string, string>;
  /** macOS: where launchd writes what `mypi daemon start` prints. */
  log?: string;
}
/** Runs launchctl (stand-ins in tests); throws with its message when it fails. */
export type Launchctl = (args: string[]) => string;
/** For tests: a stand-in launchctl, and the platform to act for. */
export interface ServiceDeps {
  run?: Launchctl;
  platform?: NodeJS.Platform;
}
const launchctl: Launchctl = (args) =>
  execFileSync('launchctl', args, { stdio: 'pipe', timeout: 30_000, encoding: 'utf8' });
/** The login session's launchd domain, and this memory's agent in it. */
const domain = () => `gui/${typeof process.getuid === 'function' ? process.getuid() : 0}`;
const agentTarget = (context: string) => `${domain()}/${agentName(context)}`;
const failure = (error: unknown): string =>
  String((error as { stderr?: string }).stderr || (error as Error).message)
    .trim()
    .split('\n')[0] ?? 'launchctl failed';
/** The variables a started service gets, when set here. */
const KEEP = [
  'HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'MYPI_DATA_DIR',
  'MYPI_CONFIG_DIR',
  'MYPI_CLOUD_URL',
  'MYPI_COMMAND_NAME',
  'PI_CODING_AGENT_DIR',
  'MYPI_TEAM_KEYRING',
];
export const unitName = (context: string) => `mypi-${context}.service`;
const unitDir = (home: string) => join(home, '.config', 'systemd', 'user');
const agentName = (context: string) => `dev.mypi.${context}`;
const agentFile = (home: string, context: string) =>
  join(home, 'Library', 'LaunchAgents', `${agentName(context)}.plist`);
/** What the unit or agent keeps from this environment. */
export function serviceEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(KEEP.filter((k) => env[k]).map((k) => [k, String(env[k])]));
}
/**
 * Why starting at login cannot be set up here, or null. Refused for builds run from a checkout
 * and for a HOME that is not this account's own (tests, scratch homes): the user's service
 * manager reads the real home's units, so those would start the wrong MyPi.
 */
export function autostartProblem(
  launcher: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    return 'Starting at login is set up on Linux and macOS only.';
  if (!launcher || !existsSync(launcher))
    return 'Starting at login needs an installed MyPi (the install line), not a copy run from source.';
  if (resolveHome(env) !== userInfo().homedir)
    return 'Starting at login is only set up for this account’s own home folder.';
  if (process.platform === 'linux') {
    try {
      execFileSync('systemctl', ['--user', 'is-system-running'], {
        stdio: 'ignore',
        timeout: 5000,
      });
    } catch (error) {
      // "degraded" still exits non-zero but works; only a missing systemctl stops us.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return 'This computer has no systemd.';
    }
  }
  return null;
}
const resolveHome = (env: NodeJS.ProcessEnv) => env.HOME ?? homedir();
/** A quoted value for Environment= (systemd unquotes C-style; % starts a specifier). */
const envQuote = (value: string) => `"${value.replace(/(["\\])/g, '\\$1').replace(/%/g, '%%')}"`;
/** A quoted word for ExecStart=, where $ also expands. */
const execQuote = (value: string) => envQuote(value).replace(/\$/g, '$$$$');
/** The systemd user unit for one memory. */
export function unitText({ context, launcher, env }: Autostart): string {
  return [
    '# Written by `mypi remote on` or `mypi team agent on`. Turning both off removes it.',
    '[Unit]',
    `Description=MyPi background service (memory ${context})`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=forking',
    `ExecStart=${execQuote(launcher)} daemon start --context ${context}`,
    `PIDFile=%t/mypi-${context}.pid`,
    `Environment=MYPI_PIDFILE=%t/mypi-${context}.pid`,
    ...Object.entries(env).map(([k, v]) => `Environment=${envQuote(`${k}=${v}`)}`),
    // A stop or a restart ends the service only; research runs it started go on.
    'KillMode=process',
    'Restart=on-failure',
    'RestartSec=5',
    'TimeoutStartSec=60',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
/**
 * The macOS LaunchAgent: `mypi daemon start` at login and every two minutes, which starts the
 * service when it does not answer (after a crash, say) and otherwise exits at once. The service
 * itself runs on its own (a successor takes over from it), so launchd never holds it.
 */
export function agentText({ context, launcher, env, log }: Autostart): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const vars = Object.entries({ ...env, MYPI_AUTOSTART: 'launchd' })
    .map(([k, v]) => `      <key>${esc(k)}</key><string>${esc(v)}</string>`)
    .join('\n');
  const logs = log
    ? `\n    <key>StandardOutPath</key><string>${esc(log)}</string>\n    <key>StandardErrorPath</key><string>${esc(log)}</string>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>${agentName(context)}</string>
    <key>ProgramArguments</key>
    <array>
      <string>${esc(launcher)}</string><string>daemon</string><string>start</string>
      <string>--context</string><string>${esc(context)}</string>
    </array>
    <key>RunAtLoad</key><true/>
    <key>StartInterval</key><integer>120</integer>
    <key>AbandonProcessGroup</key><true/>
    <key>ProcessType</key><string>Interactive</string>${logs}
    <key>EnvironmentVariables</key>
    <dict>
${vars}
    </dict>
  </dict>
</plist>
`;
}
const systemctl = (...args: string[]) =>
  execFileSync('systemctl', ['--user', ...args], {
    stdio: 'pipe',
    timeout: 30_000,
    encoding: 'utf8',
  });
/**
 * Set up starting at login, and start (or take over) the service now. On macOS it returns what
 * kept launchd from loading the agent now (it still loads at the next login), or null.
 */
export function installAutostart(
  setup: Autostart,
  env: NodeJS.ProcessEnv = process.env,
  { run = launchctl, platform = process.platform }: ServiceDeps = {},
): string | null {
  const home = resolveHome(env);
  if (platform === 'darwin') {
    const file = agentFile(home, setup.context);
    mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(file, agentText(setup));
    // `enable` clears a "disabled" record left by `launchctl unload -w` (MyPi 0.18 and before);
    // `bootout` unloads an older copy of the agent, so the new one is read.
    for (const args of [
      ['enable', agentTarget(setup.context)],
      ['bootout', agentTarget(setup.context)],
    ])
      try {
        run(args);
      } catch {
        /* not disabled, or not loaded */
      }
    try {
      run(['bootstrap', domain(), file]);
      return null;
    } catch (error) {
      return failure(error);
    }
  }
  mkdirSync(unitDir(home), { recursive: true });
  writeFileSync(join(unitDir(home), unitName(setup.context)), unitText(setup));
  systemctl('daemon-reload');
  systemctl('enable', unitName(setup.context));
  systemctl('start', unitName(setup.context));
  return null;
}
/** Stop starting at login (the running service goes on until it is idle). */
export function removeAutostart(
  context: string,
  env: NodeJS.ProcessEnv = process.env,
  { run = launchctl, platform = process.platform }: ServiceDeps = {},
) {
  const home = resolveHome(env);
  if (platform === 'darwin') {
    bootoutAgent(context, run);
    rmSync(agentFile(home, context), { force: true });
    return;
  }
  const file = join(unitDir(home), unitName(context));
  if (!existsSync(file)) return;
  try {
    systemctl('disable', unitName(context));
  } catch {
    /* already off */
  }
  rmSync(file, { force: true });
  try {
    systemctl('daemon-reload');
  } catch {
    /* no user manager */
  }
}
/** Whether this memory has a unit (Linux) or agent (macOS). */
export function hasAutostart(
  context: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const home = resolveHome(env);
  return platform === 'darwin'
    ? existsSync(agentFile(home, context))
    : existsSync(join(unitDir(home), unitName(context)));
}
/** macOS: unload the agent until the next login (or `mypi remote on`). Never `disable`. */
export function bootoutAgent(context: string, run: Launchctl = launchctl) {
  try {
    run(['bootout', agentTarget(context)]);
  } catch {
    /* not loaded */
  }
}
/**
 * The unit's state and whether it keeps running after logout (linger), for doctor. On macOS
 * `active` says whether launchd has the agent loaded now.
 */
export function autostartStatus(
  context: string,
  env: NodeJS.ProcessEnv = process.env,
  { run = launchctl, platform = process.platform }: ServiceDeps = {},
) {
  if (!hasAutostart(context, env, platform))
    return { installed: false, active: false, linger: null };
  if (platform === 'darwin') {
    try {
      run(['print', agentTarget(context)]);
      return { installed: true, active: true, linger: null };
    } catch {
      return { installed: true, active: false, linger: null };
    }
  }
  let active = false;
  let linger: boolean | null = null;
  try {
    active = systemctl('is-active', unitName(context)).trim() === 'active';
  } catch {
    active = false;
  }
  try {
    linger =
      execFileSync('loginctl', ['show-user', userInfo().username, '-p', 'Linger', '--value'], {
        encoding: 'utf8',
        timeout: 5000,
      }).trim() === 'yes';
  } catch {
    linger = null;
  }
  return { installed: true, active, linger };
}
/** Start the unit (when one is set up): the one way a service starts while it exists. */
export function startUnit(context: string) {
  systemctl('start', unitName(context));
}
export function stopUnit(context: string) {
  systemctl('stop', unitName(context));
}
