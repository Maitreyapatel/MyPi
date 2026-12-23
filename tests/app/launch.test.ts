// research/launch (0.32): the spec and every helper file a call brings are checked for a clash
// before anything is written. One with other content is replaced only when the call says so.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Memory } from '@mypi/memory';
import type { TaskRecord } from '@mypi/research';
import type { DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { researchPlugin } from '../../apps/mypi/src/daemon/research.js';
import { fakeAgents } from '../helpers/fake-agents.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

const SPEC = `# Goal
Faster tests.

# Metric
command: node .mypi/research/speed/time.mjs -- node test.js
parse: last-number
direction: minimize

# Scope
editable: lib.js
`;
type Handler = (body: Record<string, unknown>) => unknown;
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let routes: Map<string, Handler>;
let started: TaskRecord[];
const launch = (body: Record<string, unknown>) =>
  routes.get('/research/launch')!({ repo, name: 'speed', text: SPEC, ...body }) as Promise<{
    task: { id: string };
  }>;
const at = (path: string) => join(repo, path);
const read = (path: string) => readFileSync(at(path), 'utf8');
const put = async (path: string, text: string) => {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), text);
};
const helper = (content: string) => [{ path: '.mypi/research/speed/time.mjs', content }];

beforeEach(async () => {
  dir = await tempDir('mypi-launch-');
  await mkdir(join(dir.path, 'vault'), { recursive: true });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
  repo = await gitRepo(join(dir.path, 'toy'), { 'test.js': 'console.log(1);\n', 'lib.js': '\n' });
  // A stand-in Claude Code, so a run can start; nothing runs it.
  const bin = fakeAgents(dir.path, { claude: {} });
  vi.stubEnv('PATH', `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`);
  started = [];
  routes = new Map();
  const d = {
    memory,
    routes,
    events: { emit: () => {}, on: () => () => {} },
    context: {
      id: 'test',
      vault: join(dir.path, 'vault'),
      paths: { config: join(dir.path, 'config'), data: join(dir.path, 'data') },
      dirs: {
        research: join(dir.path, 'research'),
        worktrees: join(dir.path, 'worktrees'),
        state: join(dir.path, 'state'),
        socket: join(dir.path, 'mypi.sock'),
        agent: join(dir.path, 'pi'),
      },
    },
    log: () => {},
    addAlive: () => {},
    lead: () => {},
  } as unknown as DaemonContext;
  researchPlugin(d, { spawnWatch: () => null, spawnRun: (task) => void started.push(task) });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  memory.close();
  await dir.cleanup();
});

it('a helper file with other content is refused before anything is written', async () => {
  await put('.mypi/research/speed/time.mjs', 'mine\n');
  const files = [...helper('theirs\n'), { path: '.mypi/research/speed/extra.mjs', content: 'x\n' }];
  await expect(launch({ files })).rejects.toMatchObject({
    code: 'CONFLICT',
    message: '.mypi/research/speed/time.mjs already exists with different content.',
    fix: 'Choose another name, or confirm replacing it.',
  });
  // Nothing written: not the spec, not the other helper file, and the file is as it was.
  expect(read('.mypi/research/speed/time.mjs')).toBe('mine\n');
  expect(existsSync(at('.mypi/research/speed.md'))).toBe(false);
  expect(existsSync(at('.mypi/research/speed/extra.mjs'))).toBe(false);
  expect(started).toHaveLength(0);
  // The spec's own clash is found before a helper's, and also writes nothing.
  await put('.mypi/research/speed.md', `${SPEC}\n# Ideas\n- mine\n`);
  await expect(launch({ files })).rejects.toMatchObject({
    code: 'CONFLICT',
    message: 'speed.md already exists with different content.',
  });
  expect(existsSync(at('.mypi/research/speed/extra.mjs'))).toBe(false);
  // Confirmed: both are replaced, and the run starts.
  const { task } = await launch({ files, overwrite: true });
  expect(read('.mypi/research/speed/time.mjs')).toBe('theirs\n');
  expect(read('.mypi/research/speed.md')).toBe(SPEC);
  expect(read('.mypi/research/speed/extra.mjs')).toBe('x\n');
  expect(started.map((t) => t.id)).toEqual([task.id]);
});

it('with no clash it writes as before: new files, and files that already say the same', async () => {
  await put('.mypi/research/speed/time.mjs', 'same\n');
  const { task } = await launch({ files: helper('same\n') });
  expect(read('.mypi/research/speed.md')).toBe(SPEC);
  expect(read('.mypi/research/speed/time.mjs')).toBe('same\n');
  expect(started.map((t) => t.id)).toEqual([task.id]);
  // A spec that does not read is refused, and its helper files are not written.
  await expect(
    routes.get('/research/launch')!({
      repo,
      name: 'broken',
      text: '# Goal\nFaster.\n\n# Metric\nparse: last-number\n',
      files: [{ path: '.mypi/research/broken/a.mjs', content: 'a\n' }],
    }),
  ).rejects.toThrow('needs a "# Scope" section');
  expect(existsSync(at('.mypi/research/broken'))).toBe(false);
});

it('a link in the project, on the way to the spec or a helper file, is not written through', async () => {
  const outside = join(dir.path, 'outside');
  for (const [place, make] of [
    ['.mypi', () => symlinkSync(outside, at('.mypi'))],
    [
      '.mypi/research/speed',
      async () => {
        await mkdir(at('.mypi/research'), { recursive: true });
        symlinkSync(outside, at('.mypi/research/speed'));
      },
    ],
  ] as const) {
    await mkdir(join(outside, 'research'), { recursive: true });
    await make();
    await expect(launch({ files: helper('x\n'), overwrite: true }), place).rejects.toMatchObject({
      message: `\`${place}\` in this project is a link, so MyPi writes nothing there.`,
    });
    expect(readdirSync(outside)).toEqual(['research']);
    expect(readdirSync(join(outside, 'research'))).toEqual([]);
    await rm(at('.mypi'), { recursive: true });
  }
  expect(started).toEqual([]);
});
