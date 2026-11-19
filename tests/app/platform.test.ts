import { describe, expect, it, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { copyTreeArgs, sandboxSupported } from '@mypi/research';
import { cloudLine, sandboxLine } from '../../apps/mypi/src/commands/basics.js';
import type { ResolvedContext } from '../../apps/mypi/src/context.js';
import { runDaemon } from '../../apps/mypi/src/daemon/main.js';
import { desktopCommand } from '../../apps/mypi/src/daemon/notify.js';
import { browserCommand } from '../../apps/mypi/src/output.js';
import { piEnv, quietPi } from '../../apps/mypi/src/pi.js';
import { tempDir } from '../helpers/tmp.js';

// Each difference between Linux and macOS is one small function that takes the platform, so the
// macOS side is checked here on Linux without running anything from macOS.

test('links open with $BROWSER, else `open` on macOS, else xdg-open', () => {
  expect(browserCommand('linux', {})).toBe('xdg-open');
  expect(browserCommand('darwin', {})).toBe('open');
  expect(browserCommand('freebsd', {})).toBe('xdg-open');
  for (const platform of ['linux', 'darwin'] as const) {
    expect(browserCommand(platform, { BROWSER: '/opt/browser' })).toBe('/opt/browser');
    expect(browserCommand(platform, { BROWSER: '' })).toBe(browserCommand(platform, {}));
  }
});

test('desktop alerts: osascript on macOS with the text as arguments, notify-send on Linux', () => {
  const message = {
    title: 'MyPi · "tune" has a question',
    body: 'tune: say "hi" & do shell script "id" \\ $(id)',
    priority: 'high',
  } as const;
  const mac = desktopCommand(
    message,
    'darwin',
    {},
    () => true,
    () => true,
  )!;
  expect(mac.command).toBe('/usr/bin/osascript');
  expect(mac.args).toEqual([
    '-e',
    'on run argv',
    '-e',
    'display notification (item 2 of argv) with title (item 1 of argv)',
    '-e',
    'end run',
    message.title,
    message.body,
  ]);
  // The script is the same for every message: nothing from a message is ever compiled as script.
  const other = desktopCommand(
    { ...message, title: 'x', body: 'y' },
    'darwin',
    {},
    () => true,
    () => true,
  )!;
  expect(other.args.slice(0, 6)).toEqual(mac.args.slice(0, 6));
  expect(mac.args.slice(0, 6).join(' ')).not.toMatch(/tune|question|shell/);
  // macOS needs no DISPLAY; without osascript there is nothing to run, nor outside a desktop
  // session (over ssh, say).
  expect(
    desktopCommand(
      message,
      'darwin',
      {},
      () => false,
      () => true,
    ),
  ).toBeNull();
  expect(
    desktopCommand(
      message,
      'darwin',
      {},
      () => true,
      () => false,
    ),
  ).toBeNull();
  // Turned off (tests), on either platform.
  const off = { MYPI_DESKTOP_ALERTS: 'off', DISPLAY: ':0' };
  expect(
    desktopCommand(
      message,
      'darwin',
      off,
      () => true,
      () => true,
    ),
  ).toBeNull();
  expect(desktopCommand(message, 'linux', off, () => true)).toBeNull();

  const usr = (path: string) => path === '/usr/bin/notify-send';
  expect(desktopCommand(message, 'linux', { DISPLAY: ':0' }, usr)).toEqual({
    command: 'notify-send',
    args: ['-a', 'MyPi', '-u', 'critical', message.title, message.body],
  });
  const calm = { ...message, priority: 'default' } as const;
  const bin = (path: string) => path === '/bin/notify-send';
  expect(desktopCommand(calm, 'linux', { WAYLAND_DISPLAY: 'wayland-0' }, bin)?.args[3]).toBe(
    'normal',
  );
  // Linux needs a display and notify-send.
  expect(desktopCommand(message, 'linux', {}, () => true)).toBeNull();
  expect(desktopCommand(message, 'linux', { DISPLAY: ':0' }, () => false)).toBeNull();
});

test('doctor says macOS has no experiment sandbox, and never tells it to install bubblewrap', () => {
  expect(sandboxSupported('linux')).toBe(true);
  expect(sandboxSupported('darwin')).toBe(false);
  for (const installed of [true, false]) {
    const mac = sandboxLine('darwin', false, installed);
    expect(mac.state).toBe('optional');
    expect(mac.text).toBe('Experiment sandbox: not available on macOS');
    expect(mac.fix).toContain('git worktrees only');
    expect(`${mac.text} ${mac.fix}`).not.toMatch(/bubblewrap|apt|Ubuntu/);
  }
  // Linux reads as before.
  expect(sandboxLine('linux', true, true)).toMatchObject({
    state: 'ok',
    text: 'Experiment sandbox (bubblewrap)',
  });
  expect(sandboxLine('linux', false, true)).toMatchObject({
    state: 'optional',
    text: 'Experiment sandbox: bubblewrap is installed but blocked',
    fix: expect.stringContaining('user namespaces') as string,
  });
  expect(sandboxLine('linux', false, false)).toMatchObject({
    state: 'optional',
    text: 'Experiment sandbox (optional)',
    fix: expect.stringContaining('sudo apt install bubblewrap') as string,
  });
});

test('run copies are seeded with plain `cp -a` on macOS, which has no --reflink', async () => {
  expect(copyTreeArgs('linux')).toEqual(['-a', '--reflink=auto']);
  expect(copyTreeArgs('darwin')).toEqual(['-a']);
  // The macOS flags copy a folder and a link as they are (GNU cp here takes the same flags).
  const dir = await tempDir('mypi-copy-');
  try {
    mkdirSync(join(dir.path, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir.path, 'node_modules', 'pkg', 'index.js'), 'ok');
    symlinkSync('/somewhere/else', join(dir.path, 'data'));
    for (const name of ['node_modules', 'data'])
      execFileSync('cp', [
        ...copyTreeArgs('darwin'),
        join(dir.path, name),
        `${dir.path}/copy-${name}`,
      ]);
    expect(readFileSync(join(dir.path, 'copy-node_modules', 'pkg', 'index.js'), 'utf8')).toBe('ok');
    expect(lstatSync(join(dir.path, 'copy-data')).isSymbolicLink()).toBe(true);
  } finally {
    await dir.cleanup();
  }
});

test('Pi under MyPi does not check for updates or report usage, unless the person set it', () => {
  expect(quietPi({})).toEqual({ PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0' });
  expect(quietPi({ PI_TELEMETRY: '1', PI_SKIP_VERSION_CHECK: '0' })).toEqual({
    PI_TELEMETRY: '1',
    PI_SKIP_VERSION_CHECK: '0',
  });
  expect(piEnv({ HOME: '/h' })).toMatchObject({
    HOME: '/h',
    PI_CODING_AGENT_DIR: '/h/.pi/agent',
    PI_SKIP_VERSION_CHECK: '1',
    PI_TELEMETRY: '0',
  });
  expect(piEnv({ HOME: '/h', PI_TELEMETRY: '1' }).PI_TELEMETRY).toBe('1');
});

test('the background service sets the same Pi defaults in its own process when it starts', async () => {
  const dir = await tempDir('mypi-daemon-env-');
  const socket = join(dir.path, 'run', 'd.sock');
  mkdirSync(dirname(socket), { mode: 0o700 });
  // Another service already answers on this socket, so runDaemon prepares its process and leaves.
  const server = createServer((_request, response) => response.end('{}'));
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  const context = { dirs: { state: join(dir.path, 'state'), socket } } as ResolvedContext;
  const keys = ['PI_SKIP_VERSION_CHECK', 'PI_TELEMETRY'] as const;
  const saved = keys.map((key) => process.env[key]);
  try {
    for (const key of keys) delete process.env[key];
    await runDaemon(context);
    expect(process.env.PI_SKIP_VERSION_CHECK).toBe('1');
    expect(process.env.PI_TELEMETRY).toBe('0');
    // A value the person set stays.
    delete process.env.PI_SKIP_VERSION_CHECK;
    process.env.PI_TELEMETRY = '1';
    await runDaemon(context);
    expect(process.env.PI_SKIP_VERSION_CHECK).toBe('1');
    expect(process.env.PI_TELEMETRY).toBe('1');
  } finally {
    keys.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    });
    await new Promise((resolve) => server.close(resolve));
    await dir.cleanup();
  }
});

describe('the doctor line about the cloud', () => {
  it('never fails the check, and says where the dashboard is when signed in', () => {
    expect(cloudLine(null)).toMatchObject({
      state: 'optional',
      text: expect.stringContaining('Not signed in'),
    });
    const base = { server: 'https://cloud.example.com', name: 'MyPi Cloud', user: { name: 'Ann' } };
    expect(cloudLine({ ...base, state: 'ok' })).toEqual({
      state: 'ok',
      text: 'MyPi Cloud (https://cloud.example.com), signed in as Ann · 0 projects syncing · dashboard https://cloud.example.com/app',
      fix: '',
    });
    expect(cloudLine({ ...base, state: 'signed-out' })).toMatchObject({
      state: 'optional',
      text: 'MyPi Cloud (https://cloud.example.com): signed out',
      fix: expect.stringContaining('login'),
    });
    expect(cloudLine({ ...base, state: 'offline' }).state).toBe('optional');
  });
});

test("doctor says where Node comes from, what it is built for, and when MyPi's own is old", async () => {
  const { nodeLine } = await import('../../apps/mypi/src/commands/basics.js');
  const base = { platform: 'darwin', arch: 'arm64', home: '/Users/ann', pin: '24.22.3' };
  const own = nodeLine({
    ...base,
    version: '24.22.3',
    execPath: '/Users/ann/.local/opt/mypi/runtime/bin/node',
    own: true,
  });
  expect(own).toEqual({ state: 'ok', text: "Node 24.22.3 (MyPi's own, darwin-arm64)" });
  const old = nodeLine({
    ...base,
    version: '24.22.0',
    execPath: '/Users/ann/.local/opt/mypi/runtime/bin/node',
    own: true,
  });
  expect(old.state).toBe('optional');
  expect(old.fix).toMatch(/install line again/);
  // Someone else's Node is theirs to update: only its source is named.
  expect(
    nodeLine({
      ...base,
      version: '24.22.0',
      execPath: '/opt/homebrew/opt/node@24/bin/node',
      own: false,
    }),
  ).toEqual({ state: 'ok', text: 'Node 24.22.0 (Homebrew, darwin-arm64)' });
  expect(
    nodeLine({
      ...base,
      version: '24.22.1',
      execPath: '/Users/ann/.nvm/versions/node/v24.22.1/bin/node',
      own: false,
    }).text,
  ).toContain('(nvm, darwin-arm64)');
  expect(
    nodeLine({ ...base, version: '26.0.0', execPath: '/usr/bin/node', own: false }).state,
  ).toBe('optional');
  expect(
    nodeLine({ ...base, version: '22.11.0', execPath: '/usr/bin/node', own: false }).state,
  ).toBe('bad');
});
