// A plain session's evidence (0.33, STEP1 E1, E5): its checks with their newest results, the
// code the last passing check saw, the notes it relied on and what nobody checked. Built from
// plain rows; nothing here asks git or a model.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { openDb, setMeta } from '@mypi/memory';
import {
  buildSessionEvidence,
  personName,
  readRelied,
  reliedOn,
  type Detected,
  type SessionEvidenceInput,
  type SessionRow,
} from '@mypi/research';
import { evidenceProblem, renderCard, type EvidenceFile } from '@mypi/shared';
import { teamHas } from '@mypi/team';
import { onServer } from '../helpers/on-server.js';
import { tempDir } from '../helpers/tmp.js';

const NOW = Date.UTC(2026, 11, 19, 12);
const CLIENT = '0.33.0';
const HEAD = 'e17b2aa0'.padEnd(40, '1');
const BASE = '9c41e070'.padEnd(40, '2');
const FILES: EvidenceFile[] = [
  { path: 'src/due.ts', id: 'a'.repeat(40) },
  { path: 'tests/due.test.ts', id: 'b'.repeat(40) },
];
/** The code a check saw: a branch whose two changed files are committed. */
const SEEN = {
  branch: 'ann/fix-due-dates',
  head: HEAD,
  base: BASE,
  files: FILES,
  total: 2,
  clean: true,
};
let at = Date.UTC(2026, 11, 19, 9);
const row = (more: Partial<SessionRow>): SessionRow => ({
  kind: 'cmd',
  cmd: null,
  checkKind: null,
  ok: true,
  why: null,
  at: (at += 1000),
  branch: null,
  head: null,
  base: null,
  files: null,
  total: null,
  clean: null,
  ...more,
});
const check = (cmd: string, checkKind: string, more: Partial<SessionRow> = {}) =>
  row({ cmd, checkKind, ...SEEN, ...more });
const edit = (more: Partial<SessionRow> = {}) => row({ kind: 'edit', ...more });
const command = (cmd: string) => row({ cmd, checkKind: 'none' });
/** A repository with tests, a type check nobody detects, and lint by its own script. */
const REPO: Detected = {
  tool: 'node',
  test: 'pnpm test',
  candidates: [
    {
      name: 'lint',
      kind: 'optimize',
      title: 'Fix lint problems',
      why: '',
      metric: { unit: 'problems', direction: 'minimize' },
      text: '# Goal\nlint\n\n# Metric\ncommand: node .mypi/research/lint/count.mjs -- node_modules/.bin/eslint --format json .\n',
      files: [],
    },
  ],
  problems: [],
  own: { lint: 'pnpm lint' },
};
const input = (
  rows: SessionRow[],
  more: Partial<SessionEvidenceInput> = {},
): SessionEvidenceInput => ({
  session: 'codex:01a1f6cb',
  rows,
  detected: REPO,
  repo: 'github.com/acme/api',
  who: { person: 'Bob', agent: 'codex', model: null },
  client: CLIENT,
  made: NOW,
  ...more,
});
const build = (rows: SessionRow[], more: Partial<SessionEvidenceInput> = {}) => {
  const e = buildSessionEvidence(input(rows, more));
  // Whatever the rows, the record is one a server takes.
  expect(evidenceProblem(e)).toBeNull();
  return e;
};
const TEST_GAP = { kind: 'check-not-run', check: 'test', command: 'pnpm test' };
const LINT_GAP = { kind: 'check-not-run', check: 'lint', command: 'pnpm lint' };
const ALONE = [{ kind: 'no-opinion' }, { kind: 'not-repeated' }];

describe('buildSessionEvidence', () => {
  it('complete: each check after the last edit, on the commit they saw', () => {
    const test = check('pnpm test', 'test');
    const types = check('pnpm typecheck', 'types');
    const e = build([edit(), command('git status'), test, types], {
      recalls: [{ refs: ['m:1', 'm:2', 'm:3'], cited: ['m:1'], applied: ['m:2'] }],
      notes: [
        {
          id: 1,
          text: 'Due dates are stored in UTC and shown in the customer’s time zone.\nSee src/due.ts.',
          shared: true,
          author: 'Chen',
          at: Date.UTC(2026, 8, 12),
        },
        { id: 2, text: 'I keep my scratch notes in ~/notes.', shared: false, author: null, at: 1 },
      ],
    });
    expect(e).toEqual({
      v: 1,
      source: 'session',
      ref: 'codex:01a1f6cb',
      // A session has no goal of its own: the card shows the pull request's title.
      goal: null,
      repo: 'github.com/acme/api',
      branch: 'ann/fix-due-dates',
      base: BASE,
      covers: { commit: HEAD, files: FILES, total: 2 },
      // Newest first.
      checks: [
        {
          command: 'pnpm typecheck',
          kind: 'types',
          result: 'passed',
          why: null,
          afterLastEdit: true,
          at: types.at,
        },
        {
          command: 'pnpm test',
          kind: 'test',
          result: 'passed',
          why: null,
          afterLastEdit: true,
          at: test.at,
        },
      ],
      measure: null,
      tried: [],
      attempts: 0,
      kept: 0,
      opinion: null,
      relied: {
        shared: [
          {
            text: 'Due dates are stored in UTC and shown in the customer’s time zone.',
            author: 'Chen',
            at: Date.UTC(2026, 8, 12),
          },
        ],
        private: 1,
        shown: 3,
      },
      repeats: [],
      // Lint is the repository's own check, by the script a person types. A test file changed.
      gaps: [LINT_GAP, ...ALONE],
      who: { person: 'Bob', agent: 'codex', model: null },
      made: NOW,
      client: CLIENT,
    });
  });

  it('an edit after the check: the check is old, and what a later check saw is what counts', () => {
    const later = { ...SEEN, head: 'f'.repeat(40), files: [FILES[0]!], total: 1 };
    const e = build([
      edit(),
      check('pnpm test', 'test'),
      edit(),
      check('pnpm lint', 'lint', later),
    ]);
    expect(e.checks.map((c) => [c.command, c.result, c.afterLastEdit])).toEqual([
      ['pnpm lint', 'passed', true],
      ['pnpm test', 'passed', false],
    ]);
    // The lint run is the newest passed check after the last edit.
    expect(e.covers).toEqual({ commit: 'f'.repeat(40), files: [FILES[0]], total: 1 });
    // The tests did not run on this code; and no test file is among the changed ones.
    expect(e.gaps).toEqual([TEST_GAP, ...ALONE, { kind: 'no-test-change' }]);

    // No check passed after the last edit: the record says what the newest passed one saw.
    const stale = build([check('pnpm test', 'test'), check('pnpm lint', 'lint', later), edit()]);
    expect(stale.checks.map((c) => c.afterLastEdit)).toEqual([false, false]);
    expect(stale.covers.commit).toBe('f'.repeat(40));
    expect(stale.gaps).toEqual([TEST_GAP, LINT_GAP, ...ALONE, { kind: 'no-test-change' }]);
    // An edit that failed or was refused changed nothing; one with no word on its end did.
    const kept = [check('pnpm test', 'test')];
    for (const [after, old] of [
      [edit({ ok: false }), false],
      [edit({ ok: null, why: 'refused' }), false],
      [edit({ ok: null, why: null }), true],
      [edit({ ok: null, why: 'no-result' }), true],
    ] as const)
      expect(build([...kept, after]).checks[0]!.afterLastEdit).toBe(!old);
  });

  it('a failed check: its newest result is the failure, whatever passed before', () => {
    const e = build([
      edit(),
      check('pnpm test', 'test'),
      check('pnpm lint', 'lint'),
      check('pnpm  test', 'test', { ok: false }),
    ]);
    // One line for the two runs of the same command, however it was spaced: the newest result.
    expect(e.checks.map((c) => [c.command, c.result, c.why])).toEqual([
      ['pnpm test', 'failed', null],
      ['pnpm lint', 'passed', null],
    ]);
    // What a passed check saw is still named: the card says "partial" for the failure.
    expect(e.covers).toEqual({ commit: HEAD, files: FILES, total: 2 });
    // The tests ran: they are no gap. Their failure is the check's own line.
    expect(e.gaps).toEqual(ALONE);
    // A check that never passed covers nothing.
    const never = build([edit(), check('pnpm test', 'test', { ok: false })]);
    expect(never.covers).toEqual({ commit: null, files: [], total: 0 });
    expect(never.branch).toBe('ann/fix-due-dates');
    expect(never.base).toBeNull();
  });

  it('hidden lint: the result is unknown, and the gap says so', () => {
    const e = build([
      edit(),
      check('pnpm test', 'test'),
      check('pnpm lint', 'lint', { ok: null, why: 'hidden' }),
    ]);
    expect(e.checks.map((c) => [c.command, c.result, c.why])).toEqual([
      ['pnpm lint', 'unknown', 'hidden'],
      ['pnpm test', 'passed', null],
    ]);
    // Lint ran, so it is not "did not run": its result was hidden.
    expect(e.gaps).toEqual([{ kind: 'result-hidden', command: 'pnpm lint' }, ...ALONE]);
    expect(e.covers.commit).toBe(HEAD);
  });

  it('refused, and a call whose result never arrived: unknown, and not checked', () => {
    const e = build([
      edit(),
      check('pnpm test', 'test', { ok: null, why: 'refused' }),
      check('pnpm lint', 'lint', { ok: null, why: null, files: null }),
      check('pnpm typecheck', 'types', { ok: null, why: 'no-result' }),
    ]);
    expect(e.checks.map((c) => [c.command, c.result, c.why])).toEqual([
      ['pnpm typecheck', 'unknown', 'no-result'],
      ['pnpm lint', 'unknown', 'no-result'],
      ['pnpm test', 'unknown', 'refused'],
    ]);
    expect(e.covers).toEqual({ commit: null, files: [], total: 0 });
    expect(e.gaps).toEqual([TEST_GAP, LINT_GAP, ...ALONE]);
  });

  it('no checks: a record with none, for a session MyPi saw nothing of too', () => {
    const none = {
      v: 1,
      source: 'session',
      ref: 'codex:01a1f6cb',
      goal: null,
      branch: null,
      base: null,
      covers: { commit: null, files: [], total: 0 },
      checks: [],
      measure: null,
      tried: [],
      relied: { shared: [], private: 0, shown: 0 },
      gaps: [TEST_GAP, LINT_GAP, ...ALONE],
    };
    expect(build([])).toMatchObject(none);
    // Edits and commands that are no check, or not read yet, are no checks.
    expect(
      build([
        edit({ branch: 'ann/fix-due-dates' }),
        command('git status'),
        row({ cmd: './tools/x', checkKind: null }),
      ]),
    ).toMatchObject({ ...none, branch: 'ann/fix-due-dates' });
    // A repository whose checks could not be read has none to miss.
    expect(build([], { detected: null, repo: null }).gaps).toEqual(ALONE);
  });

  it('a private note is counted and never quoted', () => {
    const MARK = 'zebra-crossing-7731';
    const e = build([edit(), check('pnpm test', 'test')], {
      recalls: [
        { refs: ['m:1', 'm:2'], cited: ['m:1', 'm:2'], applied: [] },
        { refs: ['m:3', 'e:9'], cited: [], applied: ['m:3', 'm:4', 'e:9', 'bogus'] },
      ],
      notes: [
        { id: 1, text: `My own way: ${MARK}`, shared: false, author: 'Bob', at: 1 },
        { id: 2, text: 'Tests share one database.', shared: true, author: null, at: null },
        { id: 3, text: `\n\n  ${MARK} again, private too`, shared: false, author: null, at: 2 },
      ],
    });
    expect(e.relied).toEqual({
      shared: [{ text: 'Tests share one database.', author: null, at: null }],
      // Two private notes, and one that is gone since: counted, nothing of them quoted.
      private: 3,
      shown: 4,
    });
    expect(JSON.stringify(e)).not.toContain(MARK);
    expect(JSON.stringify(e)).not.toContain('private too');
  });

  it('lists results of the same moment newest call first', () => {
    const same = Date.UTC(2026, 11, 19, 10);
    const e = build([
      check('pnpm lint', 'lint', { at: same }),
      check('pnpm test', 'test', { at: same }),
      check('pnpm typecheck', 'types', { at: same }),
    ]);
    expect(e.checks.map((c) => c.command)).toEqual(['pnpm typecheck', 'pnpm test', 'pnpm lint']);
  });

  it('names the commit only when the working tree was exactly it', () => {
    const dirty = build([edit(), check('pnpm test', 'test', { clean: false })]);
    expect(dirty.covers).toEqual({ commit: null, files: FILES, total: 2 });
    expect(build([check('pnpm test', 'test', { head: null })]).covers.commit).toBeNull();
    // Nobody looked (no repository, or the result was old): the check passed, on no known code.
    const unseen = build([
      check('pnpm test', 'test', { files: [], total: 0, clean: false, head: null, base: null }),
    ]);
    expect(unseen.checks[0]).toMatchObject({ result: 'passed', afterLastEdit: true });
    expect(unseen.covers).toEqual({ commit: null, files: [], total: 0 });
  });

  it('says no test changed only when it knows every changed file', () => {
    const src = [{ path: 'src/due.ts', id: 'a'.repeat(40) }];
    const gaps = (more: Partial<SessionRow>) =>
      build([check('pnpm test', 'test', more), check('pnpm lint', 'lint', more)]).gaps;
    expect(gaps({ files: src, total: 1 })).toEqual([...ALONE, { kind: 'no-test-change' }]);
    expect(gaps({ files: FILES, total: 2 })).toEqual(ALONE);
    // The list was cut at 200 of 350: the test file may be among the rest.
    const cut = build([check('pnpm test', 'test', { files: src, total: 350 })]);
    expect(cut.covers).toEqual({ commit: HEAD, files: src, total: 350 });
    expect(cut.gaps).toEqual([LINT_GAP, ...ALONE]);
    // No file changed at all: there is no test to miss.
    expect(gaps({ files: [], total: 0 })).toEqual(ALONE);
  });

  it('one line with several checks: one for each kind, its whole line shown on the card', () => {
    const line = 'cd web && pnpm lint && pnpm test 2>&1 | tail -5';
    const e = build([
      edit(),
      check(line, 'lint', { ok: true }),
      check(line, 'test', { ok: null, why: 'hidden' }),
    ]);
    expect(e.checks.map((c) => [c.command, c.kind, c.result])).toEqual([
      [line, 'test', 'unknown'],
      [line, 'lint', 'passed'],
    ]);
    // The card names each one's kind, so the two rows read apart.
    const view = {
      now: { by: 'computer' as const, files: FILES, head: HEAD, total: 2 },
      title: null,
      pr: null,
    };
    const card = renderCard(e, { ...view, notes: 'count' });
    const cell = line.replace('|', '\\|');
    expect(card).toContain(`| Tests: \`${cell}\` | unknown |`);
    expect(card).toContain(`| Lint: \`${cell}\` | passed |`);
    // A line that held one check shows as before.
    expect(renderCard(build([check('pnpm test', 'test')]), { ...view, notes: 'count' })).toContain(
      '| `pnpm test` | passed |',
    );
  });

  it('keeps coverage and a check MyPi cannot name closer, and closes the test gap by coverage', () => {
    const e = build([
      check('pnpm test --coverage', 'coverage'),
      check('make verify', 'other'),
      check('pnpm lint', 'lint'),
    ]);
    expect(e.checks.map((c) => [c.command, c.kind])).toEqual([
      ['pnpm lint', 'lint'],
      ['make verify', 'other'],
      ['pnpm test --coverage', 'coverage'],
    ]);
    expect(e.gaps).toEqual(ALONE);
  });
});

describe('reliedOn and readRelied', () => {
  it('counts what was shown, and as relied on only what was cited or acted on', () => {
    expect(reliedOn([], [])).toEqual({ shared: [], private: 0, shown: 0 });
    const notes = [{ id: 1, text: 'One.\nTwo.', shared: true, author: 'Chen', at: 5 }];
    expect(reliedOn([{ refs: ['m:1', 'm:2'], cited: [], applied: [] }], notes)).toEqual({
      shared: [],
      private: 0,
      shown: 2,
    });
    // Cited in one row and acted on in another: one note.
    expect(
      reliedOn(
        [
          { refs: ['m:1'], cited: ['m:1'], applied: [] },
          { refs: ['m:1'], cited: [], applied: ['m:1'] },
        ],
        notes,
      ),
    ).toEqual({ shared: [{ text: 'One.', author: 'Chen', at: 5 }], private: 0, shown: 1 });
  });

  it('reads a session’s rows from memory: shared notes by author, private ones as a count', async () => {
    const dir = await tempDir('mypi-relied-');
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    try {
      const note = (text: string, share: string, author: string | null) =>
        Number(
          db
            .prepare(
              `INSERT INTO items(kind, project, type, text, source, created, updated, share, author)
               VALUES ('project', 'p1', 'fact', ?, 'user', 1000, 1000, ?, ?)`,
            )
            .run(text, share, author).lastInsertRowid,
        );
      db.prepare(
        "INSERT INTO team_users(id, name) VALUES ('u-chen', 'Chen'), ('u-ann', 'Ann')",
      ).run();
      const teammate = note(
        'Tests share one database.\nReset it for each file.',
        'shared',
        'u-chen',
      );
      const mine = note('Compiled fixtures are not safe to cache.', 'shared', null);
      const local = note('SECRET-MARK my own scratch habit', 'local', null);
      const waiting = note('SECRET-MARK not sent to the team yet', 'pending', null);
      const kept = note('SECRET-MARK kept on this computer', 'private', null);
      const unused = note('Shown and never used.', 'shared', 'u-chen');
      for (const id of [teammate, unused]) onServer(db, 'p1', id, { author: 'u-chen' });
      onServer(db, 'p1', mine, { author: 'u-me' });
      const has = teamHas(db, 'p1');
      const recall = (session: string, refs: number[], cited: number[], applied: number[]) =>
        db
          .prepare(
            'INSERT INTO recalls(session, at, refs, tokens, cited, applied) VALUES (?, 1, ?, 10, ?, ?)',
          )
          .run(
            session,
            JSON.stringify(refs.map((id) => `m:${id}`)),
            JSON.stringify(cited.map((id) => `m:${id}`)),
            JSON.stringify(applied.map((id) => `m:${id}`)),
          );
      recall('s1', [teammate, mine, local, unused], [teammate, local], [mine]);
      recall('s1', [waiting, kept], [], [waiting, kept]);
      recall('s2', [teammate], [teammate], []);
      // Nobody is signed in: the person's own shared note has no name to give.
      expect(personName(db)).toBeNull();
      expect(readRelied(db, 's1', has)).toEqual({
        shared: [
          { text: 'Tests share one database.', author: 'Chen', at: 1000 },
          { text: 'Compiled fixtures are not safe to cache.', author: null, at: 1000 },
        ],
        private: 3,
        shown: 6,
      });
      setMeta(db, 'team.me', 'u-ann');
      expect(personName(db)).toBe('Ann');
      db.prepare("INSERT INTO team_users(id, name) VALUES ('u-me', 'Ann')").run();
      const relied = readRelied(db, 's1', teamHas(db, 'p1'));
      expect(relied.shared[1]).toEqual({
        text: 'Compiled fixtures are not safe to cache.',
        author: 'Ann',
        at: 1000,
      });
      expect(JSON.stringify(relied)).not.toContain('SECRET-MARK');
      // Another session's rows are its own; a session with none relied on nothing.
      expect(readRelied(db, 's2', has)).toMatchObject({ private: 0, shown: 1 });
      // Who does not say what the team has gets no words, only the count.
      expect(readRelied(db, 's1')).toEqual({ shared: [], private: 5, shown: 6 });
      expect(readRelied(db, 'no-such-session')).toEqual({ shared: [], private: 0, shown: 0 });
      // The builder takes it as it is.
      const e = buildSessionEvidence(input([], { relied }));
      expect(e.relied).toEqual(relied);
    } finally {
      db.close();
      await dir.cleanup();
    }
  });
});
