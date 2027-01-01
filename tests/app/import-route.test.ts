// The import's routes and loop (0.40): nothing is learned before Start; then every session, one call at a time, after
// daily learning; a model's limit makes it wait, not stop; Drop stops it. Made-up sessions only.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Memory, type Db, type Llm } from '@mypi/memory';
import type { ImportInfo, ImportPreview } from '@mypi/shared';
import { importRoutes } from '../../apps/mypi/src/daemon/imports.js';
import type { DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let routes: Map<string, (body: Record<string, unknown>) => unknown>;
let llm: Llm | null;
let clock: number;
let tick: () => Promise<void>;
let events: string[];
const T = Date.UTC(2026, 2, 10, 9);

beforeEach(async () => {
  dir = await tempDir('mypi-import-route-');
  repo = await gitRepo(join(dir.path, 'web'), { 'a.txt': 'a' });
  await mkdir(join(dir.path, 'vault'));
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
  routes = new Map();
  events = [];
  clock = T + 100 * 86_400_000;
  llm = fakeLlm([
    (_s, user) =>
      JSON.stringify({
        ops: user.includes('Mac build')
          ? [
              {
                op: 'add',
                kind: 'project',
                type: 'fact',
                text: 'Releases need the Mac build.',
                quote: 'the Mac build',
              },
            ]
          : [],
      }),
  ]);
  ({ tick } = service(routes));
});
/** The import's part of the service, with its routes in `into`: a second one is the service after a restart. */
function service(into: typeof routes) {
  return importRoutes(
    {
      memory,
      routes: into,
      log: () => undefined,
      events: { emit: (type: string) => void events.push(type) },
      jobs: { running: false },
      llm: async () => llm,
      lead: () => undefined,
      addAlive: () => undefined,
      addBusy: () => undefined,
      onStop: () => undefined,
    } as unknown as DaemonContext,
    { now: () => clock, idleMs: 0 },
  );
}
afterEach(async () => {
  await (routes.get('/import/drop')?.({}) as Promise<unknown> | undefined)?.catch(() => undefined);
  memory.close();
  await dir.cleanup();
});

async function piSession(path: string, id: string, at: number, said: string[]) {
  const lines: unknown[] = [
    { type: 'session', version: 3, id, timestamp: new Date(at).toISOString(), cwd: repo },
  ];
  said.forEach((text, n) =>
    lines.push({
      type: 'message',
      id: `${id}-${n}`,
      parentId: n ? `${id}-${n - 1}` : null,
      timestamp: new Date(at + n * 1000).toISOString(),
      message: { role: n % 2 ? 'assistant' : 'user', content: text },
    }),
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
async function folder() {
  const root = join(dir.path, 'old-laptop');
  await piSession(join(root, 'a.jsonl'), 'old-1', T, [
    'The release needs the Mac build first.',
    'Ok.',
  ]);
  await piSession(join(root, 'b.jsonl'), 'old-2', T + 1000, ['Rename the button.', 'Done.']);
  return root;
}
const call = async <T>(route: string, body: Record<string, unknown> = {}) =>
  (await routes.get(route)!(body)) as T;
const status = () => call<{ run: ImportInfo | null }>('/import/status');
function dump(db: Db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  );
}

test('nothing is learned before Start; then every session, and nothing joins the memory before Keep', async () => {
  const before = dump(memory.db);
  expect((await status()).run).toBeNull();
  const looked = await call<ImportInfo>('/import/look', { path: await folder() });
  expect(looked.found.sessions).toBe(2);
  await tick();
  expect((await status()).run!.learned.calls).toBe(0);
  await call('/import/start');
  await tick();
  await tick();
  await tick();
  const run = (await status()).run!;
  expect(run).toMatchObject({ state: 'done', learned: { sessions: 2, calls: 2, notes: 1 } });
  expect(dump(memory.db)).toEqual(before);
  const preview = await call<ImportPreview>('/import/preview');
  const notes = preview.groups.flatMap((g) => g.notes).map(({ id, v }) => ({ id, v }));
  const kept = await call<{ notes: number }>('/import/keep', { notes });
  expect(kept.notes).toBe(1);
  expect(memory.items.list({ limit: 10 }).map((i) => i.text)).toEqual([
    'Releases need the Mac build.',
  ]);
  expect(events).toContain('memory.changed');
});

test('daily learning goes first', async () => {
  await call('/import/look', { path: await folder() });
  await call('/import/start');
  // A session of the person's own waits to be learned today.
  await piSession(join(dir.path, 'sessions', 'today.jsonl'), 'today', clock - 60_000, [
    'Fix the date bug.',
    'Fixed.',
  ]);
  await memory.index();
  expect(memory.dueSessions(0).live).toEqual(['today']);
  await tick();
  expect((await status()).run!.learned.calls).toBe(0);
  memory.updateSettings({ extraction: false });
  await tick();
  expect((await status()).run!.learned.calls).toBe(1);
});

test('a model’s limit makes it wait, then go on; another failure is tried again, then passed', async () => {
  await call('/import/look', { path: await folder() });
  await call('/import/start');
  const real = llm!;
  let refuse: string | null = 'Rate limit reached. Try again in 5 min.';
  llm = {
    label: 'fake',
    complete: (s, u, signal) =>
      refuse ? Promise.reject(new Error(refuse)) : real.complete(s, u, signal),
  };
  await tick();
  let run = (await status()).run!;
  expect(run.state).toBe('learning');
  expect(run.waitUntil).toBe(clock + 5 * 60_000);
  expect(run.why).toContain('Rate limit');
  refuse = null;
  await tick();
  expect((await status()).run!.learned.calls).toBe(0);
  clock += 5 * 60_000 + 1;
  await tick();
  run = (await status()).run!;
  expect(run.learned.calls).toBe(1);
  expect(run.waitUntil).toBeUndefined();
  // A failure that is no limit: once more after a minute, then that window is passed.
  refuse = 'The model returned nonsense.';
  await tick();
  expect((await status()).run!.waitUntil).toBe(clock + 60_000);
  clock += 60_001;
  await tick();
  run = (await status()).run!;
  expect(run).toMatchObject({ state: 'learning', learned: { sessions: 2 } });
});

test('no learning model: it waits and says why', async () => {
  llm = null;
  await call('/import/look', { path: await folder() });
  await call('/import/start');
  await tick();
  expect((await status()).run).toMatchObject({
    why: 'No learning model is set up.',
    waitUntil: clock + 60_000,
  });
});

test('pause and drop', async () => {
  await call('/import/look', { path: await folder() });
  await call('/import/start');
  await call('/import/pause');
  await tick();
  expect((await status()).run).toMatchObject({ state: 'paused', learned: { calls: 0 } });
  await call('/import/drop');
  expect((await status()).run).toBeNull();
  await expect(call('/import/preview')).rejects.toThrow('No import is open.');
});

test('keep, drop, then forget: the import is taken back, and only by its name', async () => {
  await call('/import/look', { path: await folder() });
  await call('/import/start');
  for (let n = 0; n < 4; n++) await tick();
  const preview = await call<ImportPreview>('/import/preview');
  const notes = preview.groups.flatMap((g) => g.notes).map(({ id, v }) => ({ id, v }));
  expect(notes).toHaveLength(1);
  await call('/import/keep', { notes });
  const { run } = await status();
  await expect(call('/import/forget', { id: run!.id })).rejects.toThrow(
    'Drop the draft of this import first.',
  );
  await call('/import/drop');
  const { past } = await call<{ past: { id: string; notes: number; sessions: number }[] }>(
    '/import/status',
  );
  expect(past).toEqual([{ id: run!.id, at: expect.any(Number), notes: 1, sessions: 1 }]);
  events.length = 0;
  expect(await call('/import/forget', { id: run!.id })).toEqual({
    notes: 1,
    notesStayed: 0,
    sessions: 1,
    stayed: 0,
    batch: expect.any(String),
  });
  expect(events).toEqual(['memory.changed', 'import.changed']);
  expect(memory.items.list({ limit: 10 })).toEqual([]);
  expect((await call<{ past: unknown[] }>('/import/status')).past).toEqual([]);
  await expect(call('/import/forget', { id: 'nope' })).rejects.toThrow('No such import.');
  await expect(call('/import/forget', {})).rejects.toThrow();
});

test('Keep and Drop at once take turns (random walks of 0.40, 4)', async () => {
  await call('/import/look', { path: await folder() });
  await call('/import/start');
  for (let n = 0; n < 4; n++) await tick();
  const preview = await call<ImportPreview>('/import/preview');
  const notes = preview.groups.flatMap((g) => g.notes).map(({ id, v }) => ({ id, v }));
  const [kept, dropped] = await Promise.allSettled([
    call('/import/keep', { notes }),
    call('/import/drop'),
  ]);
  expect(kept).toMatchObject({ status: 'fulfilled', value: { notes: 1 } });
  expect(dropped).toMatchObject({ status: 'fulfilled' });
  expect(memory.items.list({ limit: 10 }).map((i) => i.text)).toEqual([
    'Releases need the Mac build.',
  ]);
  expect((await status()).run).toBeNull();
});

test('Start and Drop at once take turns (random walks of 0.40, round 2, 1)', async () => {
  for (const order of ['start first', 'drop first', 'start first', 'drop first']) {
    await call('/import/look', { path: await folder() });
    const both = [() => call('/import/start'), () => call('/import/drop')];
    if (order === 'drop first') both.reverse();
    const results = await Promise.allSettled(both.map((go) => go()));
    const dropped = results[order === 'drop first' ? 0 : 1];
    expect(dropped).toMatchObject({ status: 'fulfilled', value: { dropped: true } });
    expect((await status()).run).toBeNull();
    expect(await readdir(join(dir.path, 'vault', 'imports')).catch(() => [])).toEqual([]);
  }
});

test('Preview beside Drop shows the draft, or says no import is open (random walks of 0.40, round 3, 1)', async () => {
  for (let delay = 0; delay < 12; delay++) {
    await call('/import/look', { path: await folder() });
    await call('/import/start');
    const dropped = call('/import/drop');
    for (let n = 0; n < delay; n++) await Promise.resolve();
    const previewed = await call('/import/preview').then(
      () => 'shown',
      (e: Error) => e.message,
    );
    await dropped;
    expect(['shown', 'No import is open.']).toContain(previewed);
  }
});

test('right after a restart, a look goes on with the open draft (random walks of 0.40, round 3, 2)', async () => {
  await call('/import/look', { path: await folder() });
  const first = (await status()).run!.id;
  const drafts = async () =>
    (await readdir(join(dir.path, 'vault', 'imports'))).filter((name) => /^\d{4}-/.test(name));
  const path = await folder();
  for (const delay of [0, 1, 2, 4, 8]) {
    const again: typeof routes = new Map();
    service(again);
    const go = async <T>(route: string, body: Record<string, unknown> = {}) =>
      (await again.get(route)!(body)) as T;
    const looked = (async () => {
      for (let n = 0; n < delay; n++) await Promise.resolve();
      return go<ImportInfo>('/import/look', { path });
    })();
    const [, after] = await Promise.all([go('/import/status'), looked]);
    expect(after.id).toBe(first);
    expect(await drafts()).toEqual([first]);
  }
});
