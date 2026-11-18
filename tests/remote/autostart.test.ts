import { describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { agentText, autostartProblem, serviceEnv, unitText } from '@mypi/remote';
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

  it('macOS gets a LaunchAgent that starts it at login', () => {
    const text = agentText(setup);
    expect(text).toContain(`<string>dev.mypi.${setup.context}</string>`);
    expect(text).toContain('<key>RunAtLoad</key><true/>');
    expect(text).toContain('<string>daemon</string><string>start</string>');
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
});
