import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { openDb, type Db } from '@mypi/memory';
import type { TeamRecord } from '@mypi/shared';
import {
  fitRun,
  ownTried,
  ranHere,
  receiveTried,
  RUN_SIZE,
  type SentTried,
} from '../../packages/team/src/tried.js';
import { tempDir } from '../helpers/tmp.js';

const row = (n: number, result: string): SentTried => ({
  n,
  cause: `${n} `.padEnd(120, 'c'),
  change: `${n} `.padEnd(160, 'x'),
  expected: 20,
  measured: result === 'kept' ? 22 : 15,
  base: 16,
  result,
  gain: result === 'kept' ? 6 : -1,
  agent: 'claude-code',
  model: 'claude-code/opus',
  at: 1_765_000_000_000 + n,
});
/** A run record at its largest: 40 rows (newest first), a full report and a full playbook. */
const record = (report: string) => ({
  name: 'speed',
  goal: 'Make the test suite faster',
  metric: 'seconds',
  kept: Array.from({ length: 12 }, (_, i) => `${i} `.padEnd(200, 'k')),
  playbook: Array.from({ length: 40 }, (_, i) => ({
    section: 'failed',
    text: `${i} `.padEnd(300, 'p'),
  })),
  findings: [] as string[],
  report,
  tried: Array.from({ length: 40 }, (_, i) =>
    row(40 - i, (40 - i) % 4 === 1 ? 'kept' : 'discarded'),
  ),
  finished: 1_765_000_000_000,
});
const size = (r: unknown) => JSON.stringify(r).length;

describe('fitting a run record to what a server takes (0.30)', () => {
  it('leaves a record that fits as it is', () => {
    const small = { ...record('A short report.'), tried: [row(2, 'discarded'), row(1, 'kept')] };
    expect(fitRun(small)).toBe(small);
  });

  it('drops attempts not kept first, oldest first; kept ones stay while they can', () => {
    const full = record('A line of the report.\n'.repeat(1363).slice(0, 30_000));
    expect(size(full)).toBeGreaterThan(64_000);
    const fitted = fitRun(full);
    expect(size(fitted)).toBeLessThanOrEqual(RUN_SIZE);
    expect(fitted.report).toBe(full.report);
    const kept = fitted.tried!.filter((r) => r.result === 'kept');
    expect(kept).toHaveLength(10);
    const left = fitted.tried!.filter((r) => r.result !== 'kept').map((r) => r.n);
    const gone = full.tried.map((r) => r.n).filter((n) => !fitted.tried!.some((r) => r.n === n));
    expect(gone.length).toBeGreaterThan(0);
    expect(Math.max(...gone)).toBeLessThan(Math.min(...left));
    // Still newest first, and the record it came from is untouched.
    expect(fitted.tried!.map((r) => r.at)).toEqual(
      [...fitted.tried!.map((r) => r.at)].sort().reverse(),
    );
    expect(full.tried).toHaveLength(40);
  });

  it('then drops kept attempts, oldest first, and last cuts the report', () => {
    const tight = fitRun(record('x'.repeat(30_000)), 50_000);
    expect(size(tight)).toBeLessThanOrEqual(50_000);
    expect(tight.tried!.every((r) => r.result === 'kept')).toBe(true);
    expect(tight.tried!.length).toBeGreaterThan(0);
    expect(tight.tried!.length).toBeLessThan(10);
    expect(tight.tried!.map((r) => r.n)).toEqual(
      [37, 33, 29, 25, 21, 17, 13, 9, 5, 1].slice(0, tight.tried!.length),
    );
    expect(tight.report).toHaveLength(30_000);
    const cut = fitRun(record('"\\'.repeat(15_000)));
    expect(cut.tried).toBeUndefined();
    expect(cut.report.startsWith('"\\"\\')).toBe(true);
    expect(cut.report).toMatch(
      /\n\n… \(Cut to fit\. The whole report is on its author's computer\.\)$/,
    );
    expect(size(cut)).toBeLessThanOrEqual(RUN_SIZE);
    // As much of the report as fits: within a few characters of the size.
    expect(size(cut)).toBeGreaterThan(RUN_SIZE - 10);
  });

  it("keeps a run's evidence while the report can be cut, and drops it last (0.33)", () => {
    const evidence = { v: 1, goal: 'g'.repeat(20_000) };
    const cut = fitRun({ ...record('x'.repeat(30_000)), evidence }, 50_000);
    expect(cut.evidence).toBe(evidence);
    expect(cut.tried).toBeUndefined();
    expect(cut.report).toMatch(/Cut to fit/);
    expect(size(cut)).toBeLessThanOrEqual(50_000);
    // Room for nothing else: the evidence goes too, and the record reads as one without it.
    const bare = fitRun({ report: 'A short report.', evidence }, 10_000);
    expect(bare).toEqual({ report: '' });
  });

  it('never splits a character in two', () => {
    const fitted = fitRun({ report: '😀'.repeat(20_000) }, 30_000);
    expect(fitted.report).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(size(fitted)).toBeLessThanOrEqual(30_000);
  });
});

describe('what other computers tried joins this record (0.30)', () => {
  let dir: { path: string; cleanup: () => Promise<void> };
  let db: Db;
  beforeEach(async () => {
    dir = await tempDir();
    db = openDb(join(dir.path, 'mypi.sqlite'));
    db.prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined)
       VALUES ('tp1', 'git:abc', 'api', 'github.com/acme/api', 'member', 0)`,
    ).run();
  });
  afterEach(async () => {
    db.close();
    await dir.cleanup();
  });
  const record = (
    uid: string,
    data: Record<string, unknown>,
    over: Partial<TeamRecord> = {},
  ): TeamRecord => ({
    kind: 'run',
    uid,
    project: 'tp1',
    author: uid.slice(0, uid.lastIndexOf(':')),
    updatedBy: 'u_ann',
    version: 1,
    deleted: false,
    data: { name: 'speed', metric: 'seconds', direction: 'minimize', ...data },
    seq: 1,
    created: 1,
    updated: 5,
    ...over,
  });
  const rows = () =>
    db.prepare('SELECT * FROM tried ORDER BY origin, task, n').all() as Record<string, unknown>[];

  it("keeps a teammate's rows once, under its origin and this computer's project", () => {
    const r = record('u_ann:run-1', { tried: [row(2, 'discarded'), row(1, 'kept')] });
    expect(receiveTried(db, r)).toBe(2);
    expect(rows()).toEqual([
      expect.objectContaining({
        project: 'git:abc',
        task: 'run-1',
        n: 1,
        run_name: 'speed',
        metric: 'seconds',
        direction: 'minimize',
        cause: row(1, 'kept').cause,
        change: row(1, 'kept').change,
        expected: 20,
        measured: 22,
        base: 16,
        result: 'kept',
        gain: 6,
        agent: 'claude-code',
        model: 'claude-code/opus',
        at: 1_765_000_000_001,
        origin: 'u_ann:run-1',
        noise: null,
        runs: null,
      }),
      expect.objectContaining({ n: 2, result: 'discarded', origin: 'u_ann:run-1' }),
    ]);
    // The same record again (a later version, a pull after a restore): nothing twice.
    expect(receiveTried(db, { ...r, version: 2 })).toBe(0);
    expect(rows()).toHaveLength(2);
    // A user id with a colon in it still gives the run's own id.
    expect(receiveTried(db, record('u:x:run-9', { tried: [row(1, 'kept')] }))).toBe(1);
    expect(rows().find((r) => r.origin === 'u:x:run-9')).toMatchObject({ task: 'run-9' });
  });

  it('skips rows that are not whole, and records that are not for this record', () => {
    const odd = [
      null,
      'a line of text',
      { ...row(1, 'kept'), n: 1.5 },
      { ...row(2, 'kept'), change: '  ' },
      { ...row(3, 'crashed') },
      { ...row(4, 'kept'), measured: '22', at: null, agent: 7 },
    ];
    expect(receiveTried(db, record('u_ann:run-1', { tried: odd }))).toBe(1);
    expect(rows()).toEqual([expect.objectContaining({ n: 4, measured: null, at: 5, agent: null })]);
    // A project this computer does not sync, a deleted record, a record without rows, a note.
    expect(
      receiveTried(db, record('u_ann:run-2', { tried: [row(1, 'kept')] }, { project: 'tp9' })),
    ).toBe(0);
    expect(
      receiveTried(db, record('u_ann:run-3', { tried: [row(1, 'kept')] }, { deleted: true })),
    ).toBe(0);
    expect(receiveTried(db, record('u_ann:run-4', {}))).toBe(0);
    expect(
      receiveTried(db, record('u_ann:run-5', { tried: [row(1, 'kept')] }, { kind: 'note' })),
    ).toBe(0);
    expect(rows()).toHaveLength(1);
  });

  it("never copies this computer's own runs: in its tasks, or removed with rows kept", () => {
    db.prepare(
      `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
       VALUES ('run-1', 'speed', 'git:abc', '/repo', 's.md', 'h', '{}', 'loop', 'done', 'worktree', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO tried(project, task, n, change, result, at) VALUES ('git:abc', 'run-2', 1, 'Cache it', 'kept', 1)`,
    ).run();
    expect(ranHere(db, 'run-1')).toBe(true);
    expect(ranHere(db, 'run-2')).toBe(true);
    expect(ranHere(db, 'run-3')).toBe(false);
    for (const run of ['run-1', 'run-2'])
      expect(
        receiveTried(db, record(`u_me:${run}`, { tried: [row(1, 'kept'), row(2, 'kept')] })),
      ).toBe(0);
    expect(rows()).toHaveLength(1);
    // Your run on another computer: not here, so its rows come.
    expect(receiveTried(db, record('u_me:run-3', { tried: [row(1, 'kept')] }))).toBe(1);
  });

  it('an attempt names the idea it was assigned, both ways; a free choice names none', () => {
    const own = db.prepare(
      `INSERT INTO tried(project, task, n, change, measured, result, at, idea)
       VALUES ('git:abc', 'run-7', ?, ?, 15, 'discarded', ?, ?)`,
    );
    own.run(1, 'Memoize the price lookup', 1, 'Cache price lookups in secret.js');
    own.run(2, 'Skip gift lines', 2, null);
    const clean = (text: string, max: number) => text.replace('secret', '[REDACTED]').slice(0, max);
    const sent = ownTried(db, 'run-7', clean);
    expect(sent.map((r) => [r.n, r.idea])).toEqual([
      [2, undefined],
      [1, 'Cache price lookups in [REDACTED].js'],
    ]);
    // A free choice leaves the key out, so its row is as it was before.
    expect('idea' in sent[0]!).toBe(false);
    expect(
      receiveTried(
        db,
        record('u_ann:run-8', {
          tried: [
            ...sent,
            { ...row(3, 'kept'), idea: 'x'.repeat(200) },
            { ...row(4, 'kept'), idea: 7 },
          ],
        }),
      ),
    ).toBe(4);
    expect(
      rows()
        .filter((r) => r.origin === 'u_ann:run-8')
        .map((r) => [r.n, r.idea]),
    ).toEqual([
      [1, 'Cache price lookups in [REDACTED].js'],
      [2, null],
      [3, 'x'.repeat(120)],
      [4, null],
    ]);
  });

  it('a deleted record leaves the rows it brought', () => {
    const r = record('u_ann:run-1', { tried: [row(1, 'kept')] });
    receiveTried(db, r);
    expect(receiveTried(db, { ...r, deleted: true, data: {} })).toBe(0);
    expect(rows()).toHaveLength(1);
  });
});
