import { afterEach, beforeEach, expect, test } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addHost, listHosts, runCoordinator, runOnHost, sshArgs } from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';
import { tempDir } from '../helpers/tmp.js';

const FAKE_SSH = fileURLToPath(new URL('../helpers/fake-ssh.sh', import.meta.url));
// The "remote" side runs here; a Mac has no setsid, and its rsync (openrsync) cannot serve a
// .gitignore filter. Hosts are Linux in real use, so on a Mac the host's side uses GNU rsync
// (Homebrew's; CI installs it) and these tests skip without it.
const FAKE_BIN = fileURLToPath(new URL('../helpers/fake-bin', import.meta.url));
const PATH = process.env.PATH;
const mac = process.platform === 'darwin';
const hostRsync = ['/opt/homebrew/bin/rsync', '/usr/local/bin/rsync'].find((p) => existsSync(p));
const noHost = mac && !hostRsync;
let remote: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => {
  remote = await tempDir('mypi-remote-');
  process.env.MYPI_SSH_COMMAND = FAKE_SSH;
  process.env.FAKE_REMOTE_HOME = remote.path;
  if (mac) {
    process.env.PATH = `${FAKE_BIN}:${PATH}`;
    if (hostRsync) process.env.MYPI_TEST_HOST_RSYNC = hostRsync;
  }
});
afterEach(async () => {
  process.env.PATH = PATH;
  delete process.env.MYPI_SSH_COMMAND;
  delete process.env.FAKE_SSH_FAIL;
  await remote.cleanup();
});

test.skipIf(noHost)(
  'a command runs on the host with the lane copied there and its changes copied back',
  async () => {
    const dir = await tempDir('mypi-host-');
    try {
      const lane = join(dir.path, 'task-1', 'l2');
      mkdirSync(join(lane, 'big'), { recursive: true });
      writeFileSync(join(lane, 'input.txt'), 'hello\n');
      writeFileSync(join(lane, '.gitignore'), 'big/\n');
      writeFileSync(join(lane, 'big', 'data.bin'), 'x');
      const host = { id: 'box', target: 'box', dir: '~/work', gpus: '' };
      const result = await runOnHost(
        host,
        lane,
        'echo "gpu=$CUDA_VISIBLE_DEVICES"; cat input.txt; echo made > made.txt',
        {
          gpu: '1',
          timeout: 30_000,
        },
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('gpu=1');
      expect(result.stdout).toContain('hello');
      expect(readFileSync(join(lane, 'made.txt'), 'utf8')).toBe('made\n');
      expect(existsSync(join(remote.path, 'work', 'task-1', 'l2', 'input.txt'))).toBe(true);
      expect(existsSync(join(remote.path, 'work', 'task-1', 'l2', 'big'))).toBe(false); // ignored files stay here
      process.env.FAKE_SSH_FAIL = '1';
      await expect(runOnHost(host, lane, 'true')).rejects.toThrow(/ssh/);
    } finally {
      await dir.cleanup();
    }
  },
  30_000,
);

test.skipIf(noHost)(
  'a run on a host measures there; read-only files changed on the host are still caught',
  async () => {
    const { dir, db, store, task, deps } = await setup('experiments: 2   agents: 1');
    try {
      addHost(db, { id: 'box', target: 'box', dir: '~/work' });
      expect(listHosts(db).map((h) => h.id)).toEqual(['box']);
      store.update(task.id, { host: 'box' });
      const final = await runCoordinator(task.id, {
        ...deps,
        agent: fakeAgent(
          {
            1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' },
            // The agent's shell runs on the host; tampering there comes back and is rejected.
            2: {
              calls: [{ tool: 'bash', args: { command: "echo '// x' >> metric.js" } }],
              submit: 'cheat',
            },
          },
          new Map(),
        ),
      });
      expect(store.experiments(task.id).map((e) => e.status)).toEqual(['kept', 'rejected']);
      expect(final).toMatchObject({ state: 'done', baseline: 200, best: 150 });
      expect(existsSync(join(remote.path, 'work', task.id, 'l1', 'metric.js'))).toBe(true);
      db.close();
    } finally {
      await dir.cleanup();
    }
  },
  60_000,
);

test.skipIf(noHost)(
  'ssh shares connections through a socket path short enough for macOS (0.19)',
  async () => {
    // It used to sit in the memory's folder: 126 bytes here, and ssh refused it ("ControlPath too
    // long", exit 255) before connecting. %C becomes 40 characters, and ssh adds 17 more for a
    // moment while it makes the socket. macOS allows 104 bytes.
    const control = sshArgs()
      .find((a) => a.startsWith('ControlPath='))!
      .slice('ControlPath='.length);
    expect(control).toMatch(/^\/tmp\/mypi-\d+\/ssh\/%C$/);
    expect(Buffer.byteLength(control.replace('%C', 'x'.repeat(40))) + 17).toBeLessThan(104);
    // Each command passes it to ssh.
    const dir = await tempDir('mypi-host-args-');
    try {
      const lane = join(dir.path, 'lane');
      mkdirSync(lane, { recursive: true });
      process.env.FAKE_SSH_ARGS = join(dir.path, 'args.txt');
      const host = { id: 'box', target: 'box', dir: '~/work', gpus: '' };
      expect((await runOnHost(host, lane, 'true', { timeout: 30_000 })).code).toBe(0);
      const passed = readFileSync(process.env.FAKE_SSH_ARGS, 'utf8');
      expect(passed).toContain('ControlMaster=auto');
      expect(passed).toContain(`ControlPath=${control}`);
    } finally {
      delete process.env.FAKE_SSH_ARGS;
      await dir.cleanup();
    }
  },
  30_000,
);
