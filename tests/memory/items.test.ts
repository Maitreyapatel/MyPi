import { afterEach, beforeEach, expect, test } from 'vitest';
import { join } from 'node:path';
import { Items, openDb, type Db } from '@mypi/memory';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let db: Db;
let items: Items;
beforeEach(async () => {
  dir = await tempDir();
  db = openDb(join(dir.path, 'mypi.sqlite'));
  db.prepare(
    "INSERT INTO projects(id, name, created, last_seen) VALUES ('p1', 'demo', 0, 0)",
  ).run();
  items = new Items(db);
});
afterEach(async () => {
  db.close();
  await dir.cleanup();
});

test('add, edit, supersede and forget are journaled and undoable', () => {
  const a = items.add(
    { kind: 'project', type: 'convention', project: 'p1', text: 'Use npm.', source: 'user' },
    'user',
  );
  expect(a.status).toBe('active');
  const b = items.supersede(a.id, 'Use pnpm, not npm.', 'user correction');
  expect(items.get(a.id)?.status).toBe('superseded');
  expect(items.get(a.id)?.supersededBy).toBe(b.id);
  expect(items.list({ project: 'p1' }).map((i) => i.text)).toEqual(['Use pnpm, not npm.']);

  const undone = items.undo();
  expect(undone.changes).toBe(2);
  expect(items.get(b.id)).toBeUndefined();
  expect(items.get(a.id)?.status).toBe('active');

  items.forget(a.id, 'user');
  expect(items.get(a.id)).toBeUndefined();
  items.undo();
  expect(items.get(a.id)?.text).toBe('Use npm.');
});

test("a run's note built from what it measured says so, also after forget and undo (0.30)", () => {
  const note = (measured?: boolean) =>
    items.add(
      {
        kind: 'project',
        type: 'lesson',
        project: 'p1',
        text: `speed: Kept: Cache the config — score 16 → 22 (${String(measured)})`,
        source: 'research:run-1',
        ...(measured === undefined ? {} : { measured }),
      },
      'research',
    );
  const measured = note(true);
  expect(measured.measured).toBe(true);
  expect(note().measured).toBe(false);
  expect(note(false).measured).toBe(false);
  items.forget(measured.id, 'user');
  items.undo();
  expect(items.get(measured.id)?.measured).toBe(true);
  // A correction is a person's text: not measured.
  const fixed = items.supersede(measured.id, 'speed: Caching the config helped a lot.', 'user');
  expect(fixed.measured).toBe(false);
});

test('forget with purge leaves no copy of the text in the journal', () => {
  const a = items.add(
    {
      kind: 'profile',
      type: 'preference',
      project: null,
      text: 'secret-ish detail',
      source: 'user',
    },
    'user',
  );
  items.forget(a.id, 'user', true);
  const rows = db.prepare('SELECT before, after FROM journal WHERE item = ?').all(a.id) as {
    before: string | null;
    after: string | null;
  }[];
  expect(
    rows.every((r) => !r.before?.includes('secret-ish') && !r.after?.includes('secret-ish')),
  ).toBe(true);
});

test('text is redacted and trimmed; profile items carry no project', () => {
  const a = items.add(
    {
      kind: 'profile',
      type: 'preference',
      project: 'p1',
      text: '  token=sk-abcdefghijklmnop   keep   short ',
      source: 'user',
    },
    'user',
  );
  expect(a.project).toBeNull();
  expect(a.text).toBe('token=[REDACTED] keep short');
  expect(() =>
    items.add({ kind: 'project', type: 'fact', project: null, text: 'x', source: 'user' }, 'user'),
  ).toThrow(/needs a project/);
});

test('feedback and usage counters update without becoming undo targets', () => {
  const a = items.add(
    {
      kind: 'project',
      type: 'fact',
      project: 'p1',
      text: 'Results live in runs/.',
      source: 'user',
    },
    'user',
  );
  items.feedback(a.id, false);
  items.markUsed([a.id]);
  const after = items.get(a.id)!;
  expect(after.unhelpful).toBe(1);
  expect(after.useCount).toBe(1);
  expect(items.undo().batch).toMatch(/^add:/);
});

test('replacing an imported note twice works: the replacement says where its text came from', () => {
  const old = items.add(
    {
      kind: 'project',
      type: 'command',
      project: 'p1',
      text: 'Run npm test.',
      source: 'import:v0.4:abc',
    },
    'import',
  );
  const first = items.supersede(
    old.id,
    'Run pnpm test.',
    'extract',
    undefined,
    null,
    'session:claude:s1',
  );
  expect(first.source).toBe('session:claude:s1');
  const old2 = items.add(
    { kind: 'project', type: 'fact', project: 'p1', text: 'Node 22.', source: 'import:v0.4:def' },
    'import',
  );
  // Without a source, the cause stands in for the imported one (which must stay unique).
  expect(items.supersede(old2.id, 'Node 24.', 'tidy').source).toBe('tidy');
});
