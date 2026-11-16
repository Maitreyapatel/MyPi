import { afterEach, beforeEach, expect, test } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addHost, listHosts, runCoordinator, runOnHost } from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';
import { tempDir } from '../helpers/tmp.js';

const FAKE_SSH = fileURLToPath(new URL('../helpers/fake-ssh.sh', import.meta.url));
let remote: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => {
  remote = await tempDir('mypi-remote-');
  process.env.MYPI_SSH_COMMAND = FAKE_SSH;
  process.env.FAKE_REMOTE_HOME = remote.path;
});
afterEach(async () => {
  delete process.env.MYPI_SSH_COMMAND;
  delete process.env.FAKE_SSH_FAIL;
  await remote.cleanup();
});

test('a command runs on the host with the lane copied there and its changes copied back', async () => {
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
}, 30_000);

test('a run on a host measures there; read-only files changed on the host are still caught', async () => {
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
}, 60_000);
