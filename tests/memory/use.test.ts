import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory, retrieveItems, type Row } from '@mypi/memory';
import { editedPath, noteCommands, pathWords, ranCommand, surePath } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';
import { claude, writeClaudeSession } from '../helpers/sessions.js';

// 0.24: which recalled notes helped, for agents that rarely cite: the recall that showed a cited
// note gets the credit, and running a note's command or editing its file counts as using it.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let root: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  root = join(dir.path, 'claude');
  memory = Memory.open({
    vault: join(dir.path, 'vault'),
    sessions: join(dir.path, 'pi'),
    agentSessions: { 'claude-code': root, codex: join(dir.path, 'codex') },
  });
  memory.updateSettings({ learnClaudeCode: true } as never);
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const BEFORE = Date.UTC(2026, 10, 15, 9, 0); // the transcript helper writes 10:xx
const recallRow = (session: string, refs: string[], at = BEFORE) =>
  Number(
    memory.db
      .prepare('INSERT INTO recalls(session, at, refs, tokens) VALUES (?, ?, ?, 10)')
      .run(session, at, JSON.stringify(refs)).lastInsertRowid,
  );
const row = (id: number) =>
  memory.db.prepare('SELECT cited, applied FROM recalls WHERE id = ?').get(id) as Row;
const uses = (id: number) =>
  Number((memory.db.prepare('SELECT use_count FROM items WHERE id = ?').get(id) as Row).use_count);
/** A note's uses, split (0.30): cited, then acted on. */
const split = (id: number) => {
  const item = memory.items.get(id)!;
  return [item.cited, item.applied];
};

test('paths and commands a note names', () => {
  expect(
    pathWords(
      'Tests live in `tests/memory/`; see packages/memory/src/recall.ts:42, not and/or, @mypi/shared or https://x.io/a/b.',
    ).sort(),
  ).toEqual(['and/or', 'packages/memory/src/recall.ts', 'tests/memory'].sort());
  expect(surePath('and/or')).toBe(false);
  expect(surePath('tests/memory')).toBe(false);
  expect(surePath('src/app.ts')).toBe(true);
  expect(surePath('packages/memory/src')).toBe(false);
  expect(surePath('Browse/Continuity/Processing')).toBe(false);
  expect(surePath('notes/v0.4/v0.5')).toBe(false);
  expect(
    noteCommands('Run `pnpm test:docker` before a release; `pnpm` alone is not enough.'),
  ).toEqual(['pnpm test:docker']);
  expect(noteCommands('Run npm test for unit tests.', 'command')).toEqual(['npm test']);
  expect(noteCommands('Run npm test for unit tests.', 'lesson')).toEqual([]);
  expect(ranCommand('cd api && FOO=1 pnpm test:docker --watch=false', ['pnpm test:docker'])).toBe(
    true,
  );
  expect(ranCommand('pnpm test:dockerize', ['pnpm test:docker'])).toBe(false);
  expect(editedPath('/home/a/repo/src/upload.ts', ['src/upload.ts'])).toBe(true);
  expect(editedPath('/home/a/repo/src/upload.tsx', ['src/upload.ts'])).toBe(false);
});

test('a citation is credited to the recall that showed the note, not the latest one', async () => {
  const cwd = join(dir.path, 'repo');
  const a = memory.remember('Uploads retry three times.', { cwd, kind: 'project', type: 'fact' });
  const b = memory.remember('Logs go to /var/log/app.', { cwd, kind: 'project', type: 'fact' });
  const first = recallRow('claude:c1', [`m:${a.id}`]);
  const latest = recallRow('claude:c1', [`m:${b.id}`]);
  await writeClaudeSession(root, 'c1', cwd, [
    claude.user('why do uploads retry?'),
    claude.assistant([claude.text(`They retry three times [m:${a.id}].`)]),
  ]);
  await memory.index();
  expect(JSON.parse(String(row(first).cited))).toEqual([`m:${a.id}`]);
  expect(JSON.parse(String(row(latest).cited))).toEqual([]);
  expect(uses(a.id)).toBe(1);
  expect(split(a.id)).toEqual([1, 0]);
  expect(split(b.id)).toEqual([0, 0]);
});

test('running a note’s command or editing its file counts once; a note shown later does not', async () => {
  const cwd = join(dir.path, 'repo');
  const command = memory.remember('Run `pnpm test:docker` before a release.', {
    cwd,
    kind: 'project',
    type: 'convention',
  });
  const file = memory.remember('Upload retries live in src/upload.ts.', {
    cwd,
    kind: 'project',
    type: 'fact',
  });
  const unrelated = memory.remember('Run `make docs` to build the site.', {
    cwd,
    kind: 'project',
    type: 'command',
  });
  const tooLate = memory.remember('Lint with `pnpm lint:fix` first.', {
    cwd,
    kind: 'project',
    type: 'convention',
  });
  const shown = recallRow('claude:c2', [`m:${command.id}`, `m:${file.id}`, `m:${unrelated.id}`]);
  // Shown after the session's commands ran (an hour after the transcript's lines).
  recallRow('claude:c2', [`m:${tooLate.id}`], Date.UTC(2026, 10, 15, 12, 0));
  await writeClaudeSession(root, 'c2', cwd, [
    claude.user('make the upload retry configurable'),
    claude.assistant([
      claude.tool('Edit', { file_path: join(cwd, 'src/upload.ts') }),
      claude.tool('Bash', { command: 'pnpm lint:fix && pnpm test:docker' }),
      claude.tool('Bash', { command: 'pnpm test:docker' }),
    ]),
  ]);
  await memory.index();
  expect(JSON.parse(String(row(shown).applied)).sort()).toEqual(
    [`m:${command.id}`, `m:${file.id}`].sort(),
  );
  expect(uses(command.id)).toBe(1);
  expect(uses(file.id)).toBe(1);
  expect(uses(unrelated.id)).toBe(0);
  expect(uses(tooLate.id)).toBe(0);
  expect([command, file, unrelated].map((n) => split(n.id))).toEqual([
    [0, 1],
    [0, 1],
    [0, 0],
  ]);
});

// 0.27: a search an agent ran is logged as a recall row, so a citation of what it found has a row
// to credit. It is only a log: nothing ranking reads may change.
const counters = () =>
  memory.db.prepare('SELECT id, injected, use_count, last_used FROM items ORDER BY id').all();
const searches = () =>
  (memory.db.prepare('SELECT * FROM recalls ORDER BY id').all() as Row[]).filter((r) =>
    String(r.why ?? '').includes('"via":"search"'),
  );

test('a searched note cited in a transcript credits the search row; injected is unchanged', async () => {
  const cwd = join(dir.path, 'repo');
  const ship = memory.remember('Deploy the upload service with `make ship`.', {
    cwd,
    kind: 'project',
    type: 'command',
  });
  memory.remember('Uploads retry three times.', { cwd, kind: 'project', type: 'fact' });
  const before = counters();
  const found = await memory.search('how do we deploy the upload service', {
    cwd,
    session: 'claude:c3',
  });
  expect(found.items.map((i) => i.id)).toContain(ship.id);
  const [logged, ...more] = searches();
  expect(more).toEqual([]);
  expect(logged).toMatchObject({
    session: 'claude:c3',
    refs: JSON.stringify(found.items.map((i) => `m:${i.id}`)),
    cited: '[]',
    applied: '[]',
  });
  const why = JSON.parse(String(logged!.why)) as { ref: string; via: string }[];
  expect(why.map((w) => w.ref)).toEqual(found.items.map((i) => `m:${i.id}`));
  expect(why.every((w) => w.via === 'search')).toBe(true);
  // The search wrote the log and nothing else: no note was "recalled", used or touched.
  expect(counters()).toEqual(before);

  // The transcript helper writes its lines in the past: the search came before them.
  memory.db.prepare('UPDATE recalls SET at = ? WHERE id = ?').run(BEFORE, Number(logged!.id));
  await writeClaudeSession(root, 'c3', cwd, [
    claude.user('deploy the upload service'),
    claude.assistant([
      claude.text(`It ships with make ship [m:${ship.id}].`),
      claude.tool('Bash', { command: 'make ship' }),
    ]),
  ]);
  await memory.index();
  expect(JSON.parse(String(row(Number(logged!.id)).cited))).toEqual([`m:${ship.id}`]);
  // The citation counts as a use, as it did before 0.27 with no row to credit.
  expect(uses(ship.id)).toBe(1);
  expect(split(ship.id)).toEqual([1, 0]);
  expect(memory.items.get(ship.id)!.injected).toBe(0);
  // Acting on a note the agent searched for is not counted: that would add to its use count.
  expect(JSON.parse(String(row(Number(logged!.id)).applied))).toEqual([]);
});

test('a search with no session, or one that finds nothing, logs nothing', async () => {
  const cwd = join(dir.path, 'repo');
  memory.remember('Deploy the upload service with `make ship`.', { cwd, kind: 'project' });
  expect((await memory.search('deploy the upload service', { cwd })).items).toHaveLength(1);
  expect(
    (await memory.search('zebra quartz xylophone', { cwd, session: 'claude:c4' })).items,
  ).toEqual([]);
  expect(memory.db.prepare('SELECT count(*) AS n FROM recalls').get()).toEqual({ n: 0 });
});

test('a note MyPi showed unasked keeps its credit when a search finds it too', async () => {
  const cwd = join(dir.path, 'repo');
  const ship = memory.remember('Deploy the upload service with `make ship`.', {
    cwd,
    kind: 'project',
    type: 'command',
  });
  const shown = recallRow('claude:c5', [`m:${ship.id}`]);
  await memory.search('deploy the upload service', { cwd, session: 'claude:c5' });
  memory.db.prepare('UPDATE recalls SET at = ? WHERE id > ?').run(BEFORE, shown);
  await writeClaudeSession(root, 'c5', cwd, [
    claude.user('deploy the upload service'),
    claude.assistant([
      claude.text(`It ships with make ship [m:${ship.id}].`),
      claude.tool('Bash', { command: 'make ship' }),
    ]),
  ]);
  await memory.index();
  // As before 0.27: the recall that showed it has the citation and the use.
  expect(JSON.parse(String(row(shown).cited))).toEqual([`m:${ship.id}`]);
  expect(JSON.parse(String(row(shown).applied))).toEqual([`m:${ship.id}`]);
  expect(searches().map((r) => [r.cited, r.applied])).toEqual([['[]', '[]']]);
  expect(uses(ship.id)).toBe(2);
  expect(split(ship.id)).toEqual([1, 1]);
});

test('logged searches change no ranking: the same question gets the same notes and scores', async () => {
  const cwd = join(dir.path, 'repo');
  for (const text of [
    'Deploy the upload service with `make ship`.',
    'The upload service retries three times before it gives up.',
    'Run the upload tests with `pnpm vitest run tests/upload`.',
    'Logs of the upload service go to /var/log/upload.',
  ])
    memory.remember(text, { cwd, kind: 'project', type: 'fact' });
  const project = memory.project(cwd).id;
  const now = Date.now() + 60_000;
  const ranked = async () =>
    (
      await retrieveItems(memory.db, {
        project,
        query: 'how do we deploy and test the upload service',
        now,
        all: true,
      })
    ).map((s) => [s.item.id, s.score]);
  const recalled = async () =>
    (
      await memory.recall(
        { session: 'claude:c6', cwd, prompt: 'how do we deploy the upload service', first: true },
        { now, dryRun: true },
      )
    ).lines.map((l) => l.text);
  const before = { ranked: await ranked(), recalled: await recalled(), counters: counters() };
  for (const query of ['deploy the upload service', 'upload tests', 'upload service logs'])
    expect(
      (await memory.search(query, { cwd, session: 'claude:c6' })).items.length,
    ).toBeGreaterThan(0);
  expect(searches()).toHaveLength(3);
  expect({ ranked: await ranked(), recalled: await recalled(), counters: counters() }).toEqual(
    before,
  );
});
