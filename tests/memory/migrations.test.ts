import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  evidenceChoice,
  lastReset,
  markNoteUseSent,
  memoryProblem,
  noteUse,
  noteUseSent,
  openDb,
  reachCounts,
  reachedIn,
  reachNote,
  recordEdit,
  resetSession,
  SCHEMA_COMPAT,
  SCHEMA_VERSION,
  sessionEdits,
  setEvidenceChoice,
  setNoteUse,
} from '@mypi/memory';
import { tempDir } from '../helpers/tmp.js';

// A memory never goes backwards silently: older code refuses data it cannot use, every migration
// starts from a copy, and two processes opening at once never both run a step.
const FIXTURE = fileURLToPath(new URL('../fixtures/vault/mypi-0.15.1.sqlite', import.meta.url));
let dir: { path: string; cleanup: () => Promise<void> };
let vault: string;
let backups: string;
beforeEach(async () => {
  dir = await tempDir();
  vault = join(dir.path, 'mypi.sqlite');
  backups = join(dir.path, 'backups');
  copyFileSync(FIXTURE, vault);
});
afterEach(() => dir.cleanup());
const raw = (path = vault) => new DatabaseSync(path);
const one = (db: DatabaseSync, sql: string) => Object.values(db.prepare(sql).get() as object)[0];
const meta = (db: DatabaseSync, key: string) => {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string };
  return row ? JSON.parse(row.value) : undefined;
};
/** Take the fixture back to schema 13 (the step before WORKSPACES). */
function backTo13() {
  const db = raw();
  db.exec('ALTER TABLE team_projects DROP COLUMN personal');
  db.exec('ALTER TABLE team_projects DROP COLUMN workspace');
  db.exec('PRAGMA user_version=13');
  db.close();
}

describe('a memory made by MyPi 0.18.2 (the release before 0.19)', () => {
  it('opens with every note and a clean check', () => {
    const copy = join(dir.path, 'mypi-0.18.2.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.18.2.sqlite', import.meta.url)),
      copy,
    );
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });
});

describe('a memory made by MyPi 0.19.1 (the release before 0.20)', () => {
  it('opens with every note; summaries get an id, projects a key, and nothing is shared yet', () => {
    const copy = join(dir.path, 'mypi-0.19.1.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.19.1.sqlite', import.meta.url)),
      copy,
    );
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, 'SELECT COUNT(*) FROM items WHERE private_to IS NOT NULL')).toBe(0);
    expect(one(db, "SELECT COUNT(*) FROM episodes WHERE uid LIKE 'e_%' AND share = 'local'")).toBe(
      1,
    );
    expect(one(db, "SELECT key FROM projects WHERE name = 'api'")).toBe('github.com/example/api');
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // A summary written now gets its id from the trigger.
    db.exec(
      "INSERT INTO episodes(project, session, source, summary) VALUES (NULL, 'pi:new', 'extract', 'x')",
    );
    expect(one(db, "SELECT uid IS NOT NULL FROM episodes WHERE session = 'pi:new'")).toBe(1);
    db.close();
  });
});

describe('a memory made by MyPi 0.23.0 (the release before 0.24)', () => {
  it('opens with every note; earlier recalls get an empty applied list and a session index', () => {
    const copy = join(dir.path, 'mypi-0.23.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.23.0.sqlite', import.meta.url)),
      copy,
    );
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT applied FROM recalls WHERE session = 'pi:s1'")).toBe('[]');
    expect(
      one(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'recalls_session'",
      ),
    ).toBe(1);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    // An additive step: the release before can still use this memory.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    db.close();
  });
});

describe('a memory made by MyPi 0.26.0 (the release before 0.27)', () => {
  it('opens with every note and its research run; earlier attempts hold no cause, expected value or decision', () => {
    const copy = join(dir.path, 'mypi-0.26.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.26.0.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.26.0 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(18);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.26.0', schema: 18 });
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    // Migration 19: three columns, empty on the attempts that were there.
    const attempts = 'SELECT n, status, metric, delta, cause, expected, decision FROM experiments';
    const old = { cause: null, expected: null, decision: null };
    expect(db.prepare(`${attempts} ORDER BY n`).all()).toEqual([
      { n: 1, status: 'kept', metric: 500, delta: -500, ...old },
      { n: 2, status: 'discarded', metric: 900, delta: 400, ...old },
    ]);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.26.0 (schema 18) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBeLessThanOrEqual(18);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v18-.*\.sqlite$/)]);
  });
});

describe('a memory made by MyPi 0.29.0 (the release before 0.30)', () => {
  it('opens with every note and its run; the record of what was tried exists, and notes count their uses', () => {
    const copy = join(dir.path, 'mypi-0.29.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.29.0.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.29.0 left it; recalls are logged here as 0.29.0 logs them.
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(19);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.29.0', schema: 19 });
    const [a, b, c] = (
      before.prepare('SELECT id FROM items ORDER BY id').all() as { id: number }[]
    ).map((r) => `m:${r.id}`);
    const recall = before.prepare(
      'INSERT INTO recalls(session, at, refs, tokens, cited, applied) VALUES (?, ?, ?, 10, ?, ?)',
    );
    const list = (...refs: (string | undefined)[]) => JSON.stringify(refs);
    recall.run('pi:s1', 1, list(a, b, c), list(a), list(b));
    recall.run('pi:s2', 2, list(a, b), list(a, b), list());
    recall.run('pi:s3', 3, list(a), list(), list(a));
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    // Migration 20: the table is there and empty (a one-time job of the service fills it).
    const columns = (table: string) =>
      (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[])
        .map((r) => r.name)
        .sort();
    expect(columns('tried')).toEqual(
      [
        'id',
        'project',
        'task',
        'n',
        'run_name',
        'metric',
        'direction',
        'cause',
        'change',
        'expected',
        'measured',
        'base',
        'noise',
        'runs',
        'result',
        'gain',
        'agent',
        'model',
        'at',
        'origin',
        'idea',
      ].sort(),
    );
    expect(one(db, 'SELECT COUNT(*) FROM tried')).toBe(0);
    expect(
      one(db, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'tried_project'"),
    ).toBe(1);
    // Each note's citations and acted-on uses, counted from the recalls logged before. No note
    // from before is marked measured: only a run's notes built from its record are.
    expect(db.prepare('SELECT cited, applied, measured FROM items ORDER BY id').all()).toEqual([
      { cited: 2, applied: 1, measured: 0 },
      { cited: 1, applied: 1, measured: 0 },
      { cited: 0, applied: 0, measured: 0 },
    ]);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.29.0 (schema 19) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v19-.*\.sqlite$/)]);
  });
});

describe('a memory made by MyPi 0.30.0 (the release before 0.31)', () => {
  it('opens with every note, its run and attempts; watches and the second opinion columns exist', () => {
    const copy = join(dir.path, 'mypi-0.30.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.30.0.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.30.0 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(20);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.30.0', schema: 20 });
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const columns = (table: string) =>
      (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[])
        .map((r) => r.name)
        .sort();
    // Migration 21: the watches table, empty, one watch per spec, repository and branch.
    expect(columns('watches')).toEqual(
      [
        'id',
        'name',
        'repo',
        'project',
        'branch',
        'kind',
        'metric',
        'direction',
        'spec_hash',
        'every_ms',
        'at_minute',
        'next_at',
        'state',
        'good_commit',
        'good_value',
        'noise_sd',
        'noise_df',
        'threshold',
        'repeat',
        'last_commit',
        'last_value',
        'last_at',
        'last_error',
        'tripped_commit',
        'tripped_value',
        'tripped_at',
        'reason',
        'alerted',
        'investigation',
        'pid',
        'heartbeat',
        'created',
      ].sort(),
    );
    expect(one(db, 'SELECT COUNT(*) FROM watches')).toBe(0);
    const watch = (branch: string) =>
      db
        .prepare(
          `INSERT INTO watches(id, name, repo, branch, kind, every_ms, next_at, created)
           VALUES (?, 'speed', '/repo', ?, 'optimize', 86400000, 1, 1)`,
        )
        .run(`w-${branch}`, branch);
    watch('main');
    expect(() => watch('main')).toThrow(/UNIQUE/);
    expect(db.prepare('SELECT state, alerted FROM watches').get()).toEqual({
      state: 'watching',
      alerted: 0,
    });
    // The run from before has no second opinion: both columns are empty.
    expect(columns('tasks')).toEqual(expect.arrayContaining(['checker', 'opinion']));
    expect(db.prepare('SELECT checker, opinion FROM tasks').all()).toEqual([
      { checker: null, opinion: null },
    ]);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.30.0 (schema 20) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v20-.*\.sqlite$/)]);
  });
});

describe('a memory made by MyPi 0.32.1 (the release before 0.33)', () => {
  it('opens with every note, its run and attempts; the evidence tables exist', () => {
    const copy = join(dir.path, 'mypi-0.32.1.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.32.1.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.32.1 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(21);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.32.1', schema: 21 });
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(28);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const columns = (table: string) =>
      (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[])
        .map((r) => r.name)
        .sort();
    // Migration 22: a session's commands and edits, empty.
    expect(columns('session_checks')).toEqual(
      [
        'id',
        'session',
        'call',
        'part',
        'at',
        'kind',
        'cmd',
        'check_kind',
        'tells',
        'ok',
        'why',
        'paths',
        'cwd',
        'branch',
        'head',
        'base',
        'files',
        'total',
        'clean',
        // 0.36: exit codes that a line printed itself.
        'codes',
      ].sort(),
    );
    expect(one(db, 'SELECT COUNT(*) FROM session_checks')).toBe(0);
    const row = (call: string | null, part: number) =>
      db
        .prepare(
          `INSERT INTO session_checks(session, call, part, at, kind, cmd)
           VALUES ('s1', ?, ?, 1, 'cmd', 'pnpm test')`,
        )
        .run(call, part);
    // One row for each check of one call; a call with no id is never taken for another.
    row('call-1', 0);
    row('call-1', 1);
    expect(() => row('call-1', 1)).toThrow(/UNIQUE/);
    row(null, 0);
    row(null, 0);
    expect(
      db.prepare("SELECT part, ok, why, files FROM session_checks WHERE call = 'call-1'").all(),
    ).toEqual([
      { part: 0, ok: null, why: null, files: null },
      { part: 1, ok: null, why: null, files: null },
    ]);
    expect(
      (
        db
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session_checks'
             AND name NOT LIKE 'sqlite_%' ORDER BY name`,
          )
          .all() as { name: string }[]
      ).map((r) => r.name),
    ).toEqual(['session_checks_call', 'session_checks_open', 'session_checks_session']);
    // And a project's answer to the question asked once: nobody was asked yet.
    expect(columns('evidence_choices')).toEqual(['at', 'post', 'project']);
    expect(evidenceChoice(db, 'p1')).toBeNull();
    setEvidenceChoice(db, 'p1', 'ask', 5);
    setEvidenceChoice(db, 'p2', 'never', 6);
    setEvidenceChoice(db, 'p1', 'always', 7);
    expect(evidenceChoice(db, 'p1')).toBe('always');
    expect(evidenceChoice(db, 'p2')).toBe('never');
    expect(db.prepare('SELECT * FROM evidence_choices ORDER BY project').all()).toEqual([
      { project: 'p1', post: 'always', at: 7 },
      { project: 'p2', post: 'never', at: 6 },
    ]);
    expect(() => setEvidenceChoice(db, 'p1', 'sometimes' as 'ask')).toThrow(/not a choice/);
    // A value this release does not know reads as no answer.
    db.prepare("UPDATE evidence_choices SET post = 'later' WHERE project = 'p2'").run();
    expect(evidenceChoice(db, 'p2')).toBeNull();
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.32.1 (schema 21) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v21-.*\.sqlite$/)]);
  });
});

describe('a memory made by MyPi 0.33.0 (the release before 0.34)', () => {
  it('opens with every note, its run and attempts; notes gain paths, and the tables of rules exist', () => {
    const copy = join(dir.path, 'mypi-0.33.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.33.0.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.33.0 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(22);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.33.0', schema: 22 });
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(28);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const columns = (table: string) =>
      (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[])
        .map((r) => r.name)
        .sort();
    // Migration 23: where a note applies. Every note from before applies everywhere.
    expect(columns('items')).toContain('paths');
    expect(one(db, 'SELECT COUNT(*) FROM items WHERE paths IS NOT NULL')).toBe(0);
    expect(columns('session_edits')).toEqual(['at', 'path', 'session']);
    expect(columns('note_reach')).toEqual(['at', 'cited', 'given', 'how', 'item', 'session']);
    expect(columns('session_resets')).toEqual(['at', 'session']);
    expect(columns('note_use')).toEqual(['again', 'at', 'cited', 'reached', 'uid']);
    expect(columns('note_use_sent')).toEqual(['at', 'cited', 'reached', 'uid']);
    for (const table of [
      'session_edits',
      'note_reach',
      'session_resets',
      'note_use',
      'note_use_sent',
    ])
      expect(one(db, `SELECT COUNT(*) FROM ${table}`)).toBe(0);
    expect(
      one(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'note_reach_item'",
      ),
    ).toBe(1);
    const [first, second] = db.prepare('SELECT id, uid FROM items ORDER BY id').all() as {
      id: number;
      uid: string;
    }[];
    // The paths an edit hook reported: one row a path, its latest time.
    recordEdit(db, 's1', 'tests/db.test.ts', 5);
    recordEdit(db, 's1', 'src/db/schema.ts', 6);
    recordEdit(db, 's1', 'tests/db.test.ts', 7);
    recordEdit(db, 's2', 'README.md', 8);
    expect(sessionEdits(db, 's1')).toEqual(['tests/db.test.ts', 'src/db/schema.ts']);
    expect(sessionEdits(db, 's3')).toEqual([]);
    // A note is given once a session: the first time and way stay.
    expect(reachNote(db, 's1', first!.id, 'edit', 10)).toBe(true);
    expect(reachNote(db, 's1', first!.id, 'prompt', 11)).toBe(false);
    expect(reachNote(db, 's2', first!.id, 'prompt', 12)).toBe(true);
    expect(reachNote(db, 's2', second!.id, 'lane', 13)).toBe(true);
    expect(() => reachNote(db, 's3', first!.id, 'mail' as 'edit')).toThrow(/not a way/);
    expect(db.prepare("SELECT how, at, given FROM note_reach WHERE session = 's1'").all()).toEqual([
      { how: 'edit', at: 10, given: 10 },
    ]);
    expect([...reachedIn(db, 's2')].sort()).toEqual([first!.id, second!.id].sort());
    // After compaction or /clear the agent forgot it: it may be given again, still one row.
    expect(lastReset(db, 's1')).toBeNull();
    resetSession(db, 's1', 15);
    resetSession(db, 's1', 14);
    expect(lastReset(db, 's1')).toBe(15);
    expect([...reachedIn(db, 's1')]).toEqual([]);
    expect([...reachedIn(db, 's1', 12)]).toEqual([first!.id]);
    expect(reachNote(db, 's1', first!.id, 'prompt', 16)).toBe(true);
    expect(reachNote(db, 's1', first!.id, 'edit', 17)).toBe(false);
    expect([...reachedIn(db, 's1')]).toEqual([first!.id]);
    expect(db.prepare("SELECT how, at, given FROM note_reach WHERE session = 's1'").all()).toEqual([
      { how: 'edit', at: 10, given: 16 },
    ]);
    expect(reachCounts(db, [first!.id, second!.id, 999])).toEqual(
      new Map([
        [first!.id, 2],
        [second!.id, 1],
        [999, 0],
      ]),
    );
    // The team's sums as the server gave them, and this computer's counts as sent.
    expect(noteUse(db, first!.uid)).toBeNull();
    setNoteUse(db, first!.uid, { reached: 4, cited: 1, again: 0 }, 20);
    setNoteUse(db, first!.uid, { reached: 5, cited: 2, again: 1 }, 21);
    expect(noteUse(db, first!.uid)).toEqual({ reached: 5, cited: 2, again: 1, at: 21 });
    expect(noteUseSent(db, first!.uid)).toBeNull();
    markNoteUseSent(db, first!.uid, { reached: 2, cited: 0 }, 22);
    expect(noteUseSent(db, first!.uid)).toEqual({ reached: 2, cited: 0, at: 22 });
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.33.0 (schema 22) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v22-.*\.sqlite$/)]);
  });
});

describe('a memory made by MyPi 0.34.0 (the release before 0.35)', () => {
  it('opens with every note, its run and attempts; the tables of your MyPi and of threads exist', () => {
    const copy = join(dir.path, 'mypi-0.34.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.34.0.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.34.0 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(23);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.34.0', schema: 23 });
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(28);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const columns = (table: string) =>
      (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[])
        .map((r) => r.name)
        .sort();
    // Migration 24: your page and rules, threads and what waits to go, drafts, answers. All empty.
    const tables = {
      agent_records: ['at', 'data', 'deleted', 'here', 'uid', 'what'],
      threads: [
        'asker',
        'asker_name',
        'created',
        'id',
        'kind',
        'owner',
        'owner_name',
        'project',
        'seen',
        'seq',
        'state',
        'team',
        'title',
        'updated',
      ],
      thread_messages: ['at', 'author', 'body', 'id', 'sources', 'thread', 'via'],
      thread_outbox: ['attempts', 'body', 'error', 'id', 'next', 'op', 'thread'],
      thread_drafts: ['at', 'data', 'kind', 'opened', 'state', 'thread', 'used'],
      agent_answers: ['asker', 'at', 'message', 'opened', 'thread', 'used'],
    };
    for (const [table, names] of Object.entries(tables)) {
      expect(columns(table), table).toEqual(names);
      expect(one(db, `SELECT COUNT(*) FROM ${table}`), table).toBe(0);
    }
    expect(
      (
        db
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
             AND tbl_name IN ('thread_messages', 'agent_answers') ORDER BY name`,
          )
          .all() as { name: string }[]
      ).map((r) => r.name),
    ).toEqual(['agent_answers_at', 'thread_messages_thread']);
    // A thread's messages go with it; a removal that waits to be sent stays.
    db.exec("INSERT INTO threads(id, team, kind) VALUES ('th_1', 't_acme', 'ask')");
    db.exec("INSERT INTO thread_messages(id, thread, body) VALUES ('tm_1', 'th_1', 'Which port?')");
    db.exec("INSERT INTO thread_outbox(thread, op) VALUES ('th_1', 'delete')");
    expect(() =>
      db.exec("INSERT INTO thread_messages(id, thread) VALUES ('tm_2', 'th_none')"),
    ).toThrow(/FOREIGN KEY/);
    expect(db.prepare('SELECT seq, seen FROM threads').get()).toEqual({ seq: 0, seen: 0 });
    db.exec("DELETE FROM threads WHERE id = 'th_1'");
    expect(one(db, 'SELECT COUNT(*) FROM thread_messages')).toBe(0);
    expect(db.prepare('SELECT attempts, next, error FROM thread_outbox').all()).toEqual([
      { attempts: 0, next: 0, error: null },
    ]);
    // The run from before was started for no thread, from what was checked out.
    expect(columns('tasks')).toEqual(expect.arrayContaining(['request', 'base']));
    expect(db.prepare('SELECT request, base FROM tasks').all()).toEqual([
      { request: null, base: null },
    ]);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.34.0 (schema 23) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v23-.*\.sqlite$/)]);
    const kept = raw(join(backups, readdirSync(backups)[0]!));
    expect(one(kept, 'PRAGMA user_version')).toBe(23);
    expect(one(kept, 'SELECT COUNT(*) FROM items')).toBe(3);
    kept.close();
  });
});

describe('a memory made by MyPi 0.35.8 (the release before 0.36)', () => {
  it('opens with every note, its run and attempts; the tables of the board exist, and are empty', () => {
    const copy = join(dir.path, 'mypi-0.35.8.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.35.8.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.35.8 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(25);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.35.8', schema: 25 });
    const shape = (db: DatabaseSync) =>
      new Map(
        (
          db
            .prepare(
              "SELECT type || ' ' || name AS name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            )
            .all() as { name: string; sql: string }[]
        ).map((row) => [row.name, row.sql]),
      );
    const was = shape(before);
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const now = shape(db);
    const added = [...now.keys()].filter((name) => !was.has(name)).sort();
    expect(added).toEqual([
      'index expert_records_scope',
      'index experts_scope',
      'index experts_topic',
      'index experts_uid',
      'index goals_project',
      'table expert_records',
      'table expert_uses',
      'table experts',
      'table file_names',
      'table goal_proposals',
      'table goal_runs',
      'table goal_work',
      'table goals',
      'table heads_ups',
      'table teammate_files',
    ]);
    // Nothing that was there is another one now, but for one column more (and topics' `read` and curation's `tried_at` and `experts_at`,
    // 0.38).
    for (const [name, sql] of was)
      expect(
        now
          .get(name)
          ?.replace(/, codes TEXT\)$/, ')')
          .replace(name === 'table topics' ? /, read TEXT\)$/ : /^$/, ')')
          .replace(
            name === 'table curation' ? /, tried_at INTEGER, experts_at INTEGER\)$/ : /^$/,
            ')',
          ),
        name,
      ).toBe(sql);
    for (const name of added.filter((one) => one.startsWith('table ')))
      expect(one(db, `SELECT COUNT(*) FROM ${name.slice(6)}`), name).toBe(0);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.35.8 (schema 25) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v25-.*\.sqlite$/)]);
  });
});

describe('a memory made by MyPi 0.37.1 (the release before 0.38)', () => {
  it('opens with every note, its run and attempts; the tables of experts exist, and are empty', () => {
    const copy = join(dir.path, 'mypi-0.37.1.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.37.1.sqlite', import.meta.url)),
      copy,
    );
    // The fixture is as 0.37.1 left it (tests/fixtures/vault/make-fixture.mjs).
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(26);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.37.1', schema: 26 });
    const shape = (db: DatabaseSync) =>
      new Map(
        (
          db
            .prepare(
              "SELECT type || ' ' || name AS name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            )
            .all() as { name: string; sql: string }[]
        ).map((row) => [row.name, row.sql]),
      );
    const was = shape(before);
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(28);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const now = shape(db);
    const added = [...now.keys()].filter((name) => !was.has(name)).sort();
    expect(added).toEqual([
      'index expert_records_scope',
      'index experts_scope',
      'index experts_topic',
      'index experts_uid',
      'table expert_records',
      'table expert_uses',
      'table experts',
    ]);
    // Nothing that was there changed, but topics have one column more, what a summary was written from, and curation one,
    // when the topic maker last asked its model.
    expect(now.get('table topics')).toMatch(/, read TEXT\)$/);
    expect(now.get('table curation')).toMatch(/, tried_at INTEGER, experts_at INTEGER\)$/);
    for (const [name, sql] of was)
      expect(
        now
          .get(name)
          ?.replace(name === 'table topics' ? /, read TEXT\)$/ : /^$/, ')')
          .replace(
            name === 'table curation' ? /, tried_at INTEGER, experts_at INTEGER\)$/ : /^$/,
            ')',
          ),
        name,
      ).toBe(sql);
    expect(one(db, 'SELECT COUNT(*) FROM topics WHERE read IS NOT NULL')).toBe(0);
    expect(one(db, 'SELECT COUNT(*) FROM experts')).toBe(0);
    expect(one(db, 'SELECT COUNT(*) FROM expert_uses')).toBe(0);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.37.1 (schema 26) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v26-.*\.sqlite$/)]);
  });
});

describe('a memory of MyPi 0.38.2 (schema 27), opened by this release', () => {
  it('keeps everything; experts gain their record and their parts, and a table for those of other computers', () => {
    const copy = join(dir.path, 'mypi-0.38.2.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.38.2.sqlite', import.meta.url)),
      copy,
    );
    const before = raw(copy);
    expect(one(before, 'PRAGMA user_version')).toBe(27);
    expect(meta(before, 'schema_by')).toEqual({ release: 'MyPi 0.38.2', schema: 27 });
    const shape = (db: DatabaseSync) =>
      new Map(
        (
          db
            .prepare(
              "SELECT type || ' ' || name AS name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
            )
            .all() as { name: string; sql: string }[]
        ).map((row) => [row.name, row.sql]),
      );
    const was = shape(before);
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(28);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, "SELECT COUNT(*) FROM tasks WHERE state = 'done'")).toBe(1);
    expect(one(db, 'SELECT COUNT(*) FROM experiments')).toBe(2);
    const now = shape(db);
    const added = [...now.keys()].filter((name) => !was.has(name)).sort();
    expect(added).toEqual([
      'index expert_records_scope',
      'index experts_uid',
      'table expert_records',
    ]);
    // Nothing that was there changed, but experts have five columns more: the uid of its record, and each part with its time.
    const more =
      /, uid TEXT, written TEXT, written_at INTEGER, chosen TEXT, chosen_at INTEGER, chose_at INTEGER\)$/;
    expect(now.get('table experts')).toMatch(more);
    for (const [name, sql] of was)
      expect(now.get(name)?.replace(name === 'table experts' ? more : /^$/, ')'), name).toBe(sql);
    expect(one(db, 'SELECT COUNT(*) FROM expert_records')).toBe(0);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // An additive step: 0.38.2 (schema 27) can still use this memory. It was copied first.
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(SCHEMA_COMPAT).toBe(14);
    db.close();
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^mypi-before-v27-.*\.sqlite$/)]);
  });
});

describe('dates of teammates’ notes, from a memory of MyPi 0.33.0', () => {
  it('a note dated later than the server got it is dated then; the others keep their dates', () => {
    const copy = join(dir.path, 'mypi-0.33.0.sqlite');
    copyFileSync(
      fileURLToPath(new URL('../fixtures/vault/mypi-0.33.0.sqlite', import.meta.url)),
      copy,
    );
    const before = raw(copy);
    const note = (uid: string, author: string | null, created: number, record: number | null) => {
      before
        .prepare(
          `INSERT INTO items(uid, kind, type, project, text, source, author, confidence, created, updated)
           VALUES (?, 'project', 'convention', 'git:x', ?, 'team', ?, 0.8, ?, 1)`,
        )
        .run(uid, `Rule ${uid}.`, author, created);
      if (record !== null)
        before
          .prepare(
            `INSERT INTO team_records(kind, uid, team, author, updated_by, version, data, seq, created, updated)
             VALUES ('note', ?, 'p_api', 'u_ann', 'u_ann', 1, '{}', 1, ?, 1)`,
          )
          .run(uid, record);
    };
    note('n_future', 'u_ann', 9e15, 1000);
    note('n_early', 'u_ann', 500, 1000);
    note('n_mine', null, 9e15, 1000);
    note('n_unknown', 'u_ann', 9e15, null);
    before.close();
    const db = openDb(copy, { backups, release: 'MyPi test' });
    expect(
      db.prepare("SELECT uid, created FROM items WHERE project = 'git:x' ORDER BY uid").all(),
    ).toEqual([
      { uid: 'n_early', created: 500 },
      { uid: 'n_future', created: 1000 },
      { uid: 'n_mine', created: 9e15 },
      { uid: 'n_unknown', created: 9e15 },
    ]);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    db.close();
  });
});

describe('a memory made by MyPi 0.15.1', () => {
  it('opens with every note, a clean check, and records compat and who wrote it', () => {
    const db = openDb(vault, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(one(db, 'SELECT COUNT(*) FROM items')).toBe(3);
    expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.exec("INSERT INTO items_fts(items_fts) VALUES('integrity-check')");
    expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
    expect(meta(db, 'schema_by')).toEqual({ release: 'MyPi test', schema: SCHEMA_VERSION });
    db.close();
    // 0.20 added a step since 0.15.1, so the memory was copied before it ran.
    expect(existsSync(backups)).toBe(true);
  });

  it('copies the memory before a migration, then migrates', () => {
    backTo13();
    const db = openDb(vault, { backups, release: 'MyPi test' });
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    expect(
      one(db, "SELECT COUNT(*) FROM pragma_table_info('team_projects') WHERE name = 'personal'"),
    ).toBe(1);
    db.close();
    const copies = readdirSync(backups);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^mypi-before-v13-.*\.sqlite$/);
    const copy = raw(join(backups, copies[0]!));
    expect(one(copy, 'PRAGMA user_version')).toBe(13);
    expect(one(copy, 'SELECT COUNT(*) FROM items')).toBe(3);
    copy.close();
  });

  it('does not migrate when the copy cannot be made', () => {
    backTo13();
    writeFileSync(backups, 'a file where the backups folder should be');
    expect(() => openDb(vault, { backups })).toThrow();
    const db = raw();
    expect(one(db, 'PRAGMA user_version')).toBe(13);
    db.close();
  });

  it('refuses a memory a newer MyPi made unusable, and says what to do', () => {
    const before = openDb(vault, { backups });
    before.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 5}' WHERE key = 'compat'`);
    before.exec(
      `UPDATE meta SET value = '{"release":"MyPi 9.9.9","schema":${SCHEMA_VERSION + 5}}' WHERE key = 'schema_by'`,
    );
    before.close();
    let error: (Error & { fix?: string }) | undefined;
    try {
      openDb(vault, { backups, release: 'MyPi 0.15.2' });
    } catch (e) {
      error = e as Error & { fix?: string };
    }
    expect(error?.message).toBe(
      'This memory was upgraded by MyPi 9.9.9. This MyPi (MyPi 0.15.2) cannot use it.',
    );
    expect(error?.fix).toMatch(/^Install that MyPi or a newer one/);
  });

  it('opens a newer memory whose change was additive (compat unchanged)', () => {
    openDb(vault, { backups }).close();
    const db = raw();
    db.exec('CREATE TABLE added_later(id INTEGER PRIMARY KEY)');
    db.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`);
    db.close();
    const again = openDb(vault, { backups });
    expect(one(again, 'PRAGMA user_version')).toBe(SCHEMA_VERSION + 1);
    expect(one(again, 'SELECT COUNT(*) FROM items')).toBe(3);
    again.close();
  });

  it('a process that is already open learns when another release moved the memory on', () => {
    const db = openDb(vault, { backups, release: 'MyPi 0.15.2' });
    expect(memoryProblem(db, vault, { release: 'MyPi 0.15.2' })).toBeNull();
    const other = raw();
    other.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'compat'`);
    other.close();
    expect(memoryProblem(db, vault, { release: 'MyPi 0.15.2' })).toMatch(/cannot use it/);
    db.close();
  });

  it('two processes opening at once both succeed, and no step runs twice', async () => {
    backTo13();
    const dist = fileURLToPath(new URL('../../packages/memory/dist/index.js', import.meta.url));
    const script = `import { openDb } from ${JSON.stringify(dist)}; openDb(process.argv[1], { backups: process.argv[2] }).close();`;
    const run = () =>
      new Promise<{ code: number; err: string }>((done) =>
        execFile(
          process.execPath,
          ['--input-type=module', '-e', script, vault, backups],
          (error, _o, err) => done({ code: error ? 1 : 0, err }),
        ),
      );
    mkdirSync(backups, { recursive: true });
    const results = await Promise.all([run(), run(), run()]);
    expect(
      results.map((r) => r.code),
      results.map((r) => r.err).join('\n'),
    ).toEqual([0, 0, 0]);
    const db = raw();
    expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
    db.close();
  });
});
