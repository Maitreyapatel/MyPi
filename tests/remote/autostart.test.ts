import { describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  agentText,
  autostartProblem,
  autostartStatus,
  installAutostart,
  removeAutostart,
  serviceEnv,
  unitText,
} from '@mypi/remote';
import { loginShellEnv } from '../../apps/mypi/src/daemon/start.js';

// Starting at login: what the unit says, and when it is never set up.
const setup = {
  context: '3f0c2a9e-1b2c-4d5e-8f90-aabbccddeeff',
  launcher: '/home/ann/.local/bin/mypi',
  env: { HOME: '/home/ann', MYPI_DATA_DIR: '/home/ann/data 50%' },
};
describe('the systemd unit', () => {
  it('starts the service, follows hand-overs through its PID file, and never stops research', () => {
    const text = unitText(setup);
    expect(text).toContain('Type=forking');
    expect(text).toContain(
      `ExecStart="/home/ann/.local/bin/mypi" daemon start --context ${setup.context}`,
    );
    expect(text).toContain(`PIDFile=%t/mypi-${setup.context}.pid`);
    expect(text).toContain(`Environment=MYPI_PIDFILE=%t/mypi-${setup.context}.pid`);
    expect(text).toContain('KillMode=process');
    expect(text).toContain('Restart=on-failure');
    expect(text).toContain('WantedBy=default.target');
    // A % in a path is not a systemd specifier.
    expect(text).toContain('Environment="MYPI_DATA_DIR=/home/ann/data 50%%"');
  });

  it('carries the paths, never a sign-in', () => {
    const env = serviceEnv({
      HOME: '/home/ann',
      MYPI_DATA_DIR: '/d',
      MYPI_TEAM_TOKEN: 'mpt_secret',
      OPENAI_API_KEY: 'sk-secret',
      PATH: '/usr/bin',
    });
    expect(env).toEqual({ HOME: '/home/ann', MYPI_DATA_DIR: '/d' });
    expect(unitText({ ...setup, env })).not.toContain('secret');
  });

  it('macOS gets a LaunchAgent that starts it at login and checks on it every two minutes', () => {
    const text = agentText({ ...setup, log: '/Users/ann/state/launchd.log' });
    expect(text).toContain(`<string>dev.mypi.${setup.context}</string>`);
    expect(text).toContain('<key>RunAtLoad</key><true/>');
    expect(text).toContain('<string>daemon</string><string>start</string>');
    expect(text).toContain('<key>StartInterval</key><integer>120</integer>');
    expect(text).toContain('<key>AbandonProcessGroup</key><true/>');
    expect(text).toContain('<key>ProcessType</key><string>Interactive</string>');
    expect(text).toContain('<key>MYPI_AUTOSTART</key><string>launchd</string>');
    expect(text).toContain(
      '<key>StandardErrorPath</key><string>/Users/ann/state/launchd.log</string>',
    );
    expect(text).not.toContain('KeepAlive');
  });
});

describe('the macOS login item (launchctl stood in)', () => {
  const mac = { platform: 'darwin' as const };
  it('is loaded with bootstrap after clearing an old disable and an old copy; failures are said', () => {
    const home = mkdtempSync(join(tmpdir(), 'mypi-agent-'));
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      return '';
    };
    expect(installAutostart(setup, { HOME: home }, { ...mac, run })).toBeNull();
    const target = `gui/${process.getuid?.() ?? 0}/dev.mypi.${setup.context}`;
    const plist = join(home, 'Library', 'LaunchAgents', `dev.mypi.${setup.context}.plist`);
    expect(calls).toEqual([
      ['enable', target],
      ['bootout', target],
      ['bootstrap', `gui/${process.getuid?.() ?? 0}`, plist],
    ]);
    expect(readFileSync(plist, 'utf8')).toContain('StartInterval');
    // Loaded: status says so; launchd without it: not loaded.
    expect(autostartStatus(setup.context, { HOME: home }, { ...mac, run }).active).toBe(true);
    const missing = () => {
      throw Object.assign(new Error('failed'), { stderr: 'Could not find service' });
    };
    expect(autostartStatus(setup.context, { HOME: home }, { ...mac, run: missing })).toEqual({
      installed: true,
      active: false,
      linger: null,
    });
    // launchd refuses now (Login Items turned off, say): the reason comes back, never silence.
    const refuse = (args: string[]) => {
      if (args[0] === 'bootstrap')
        throw Object.assign(new Error('x'), {
          stderr: 'Bootstrap failed: 5: Input/output error\n',
        });
      return '';
    };
    expect(installAutostart(setup, { HOME: home }, { ...mac, run: refuse })).toBe(
      'Bootstrap failed: 5: Input/output error',
    );
    // Removed: unloaded (never disabled) and gone.
    calls.length = 0;
    removeAutostart(setup.context, { HOME: home }, { ...mac, run });
    expect(calls).toEqual([['bootout', target]]);
    expect(existsSync(plist)).toBe(false);
  });
});

describe('when it is not set up', () => {
  it('a copy run from source, or a home that is not this account’s, is refused', () => {
    expect(autostartProblem(null)).toMatch(/installed MyPi/);
    const launcher = join(mkdtempSync(join(tmpdir(), 'mypi-launcher-')), 'mypi');
    writeFileSync(launcher, '#!/bin/sh\n');
    chmodSync(launcher, 0o755);
    expect(autostartProblem(launcher, { HOME: '/tmp/scratch-home' })).toMatch(/home folder/);
    if (process.platform === 'linux')
      expect(autostartProblem(launcher, { HOME: userInfo().homedir })).toBeNull();
  });
});

describe('the login shell', () => {
  it('gives the service the environment a terminal has, without sign-ins', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mypi-shell-'));
    const shell = join(dir, 'fake-shell');
    // A login shell that prints a greeting first (as some profiles do) and has its own PATH.
    writeFileSync(
      shell,
      `#!/bin/sh\necho "Welcome!"\nPATH=/opt/tools/bin:/usr/bin MYPI_TEAM_TOKEN=mpt_secret EXTRA_KEY=k /bin/sh -c "$2"\n`,
    );
    chmodSync(shell, 0o755);
    const env = await loginShellEnv(shell);
    expect(env.PATH).toBe('/opt/tools/bin:/usr/bin');
    expect(env.EXTRA_KEY).toBe('k');
    expect(env.MYPI_TEAM_TOKEN).toBeUndefined();
    expect(await loginShellEnv(join(dir, 'no-such-shell'))).toEqual({});
  });

  it('a profile that asks something gets no answer and does not hold the service up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mypi-shell-'));
    const shell = join(dir, 'asking-shell');
    // As zsh's compinit can: a question read from the terminal, then the profile carries on.
    writeFileSync(
      shell,
      `#!/bin/sh\nprintf 'Ignore insecure directories? [y] '\nread answer\nASKED=done /bin/sh -c "$2"\n`,
    );
    chmodSync(shell, 0o755);
    const started = Date.now();
    const env = await loginShellEnv(shell);
    expect(env.ASKED).toBe('done');
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
