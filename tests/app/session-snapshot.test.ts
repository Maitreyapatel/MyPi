// The snapshot step (0.33, STEP1 E5): after an index pass, each check whose result just arrived
// gets the code it saw: the branch, the commit, and every file changed against the base branch
// with its content's id. It asks git only when there is something to record, never for a folder
// that is no repository, and it never throws.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { indexSessions, Memory, openChecks, openDb, sessionChecks, type Db } from '@mypi/memory';
import { codeNow, type CodeNow, type Detected } from '@mypi/research';
import { evidenceProblem, localProjectId } from '@mypi/shared';
import {
  forgetFolders,
  onRecordedChecks,
  sessionEvidence,
  SNAPSHOT_FRESH_MS,
  snapshotChecks,
  type SnapshotDeps,
} from '../../apps/mypi/src/daemon/evidence.js';
import { VERSION } from '../../apps/mypi/src/version.js';
import { Jobs } from '../../apps/mypi/src/daemon/jobs.js';
import { onServer } from '../helpers/on-server.js';
import { git, gitRepo, tempDir, writeSession } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let db: Db;
let repo: string;
let sessions: string;
let logged: string[];
let n = 0;
const ID = /^[0-9a-f]{40}$/;
const write = (path: string, content: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
const commit = (message: string) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};
/** A shell call and its result, as Pi writes them, at `at`. */
const ran = (command: string, text = 'ok', isError = false, at = Date.now()) => {
  const id = `c${++n}`;
  const timestamp = new Date(at).toISOString();
  return [
    {
      type: 'message',
      id: `a-${id}`,
      timestamp,
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id, name: 'bash', arguments: { command } }],
      },
    },
    {
      type: 'message',
      id: `r-${id}`,
      timestamp,
      message: {
        role: 'toolResult',
        toolCallId: id,
        toolName: 'bash',
        content: [{ type: 'text', text }],
        isError,
      },
    },
  ];
};
const index = () => indexSessions(db, [{ agent: 'pi', root: sessions, since: 0 }]);
/** The step with spies on what it asks: the repository's commands, and the code. */
function spied(more: SnapshotDeps = {}) {
  const asked = { detect: [] as string[], code: [] as string[] };
  const deps: SnapshotDeps = {
    log: (line) => logged.push(line),
    detect: async (cwd) => {
      asked.detect.push(cwd);
      return null;
    },
    code: (cwd) => {
      asked.code.push(cwd);
      return codeNow(cwd);
    },
    ...more,
  };
  return { asked, run: () => snapshotChecks(db, deps) };
}
const rows = (session: string) => sessionChecks(db, session);

beforeEach(async () => {
  dir = await tempDir('mypi-snapshot-');
  db = openDb(join(dir.path, 'mypi.sqlite'));
  sessions = join(dir.path, 'sessions');
  repo = await gitRepo(join(dir.path, 'api'), {
    'src/due.ts': 'export const due = 1;\n',
    'src/zone.ts': 'export const zone = 2;\n',
    'src/gone.ts': 'export const gone = 3;\n',
    '.gitignore': 'dist/\n',
  });
  logged = [];
  forgetFolders();
});
afterEach(async () => {
  db.close();
  await dir.cleanup();
});

describe('the snapshot step', () => {
  it('keeps what a check saw: committed, uncommitted, untracked and deleted files', async () => {
    const base = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'ann/fix-due-dates');
    write('src/due.ts', 'export const due = 10;\n');
    const head = commit('the fix');
    write('src/zone.ts', 'export const zone = 20;\n');
    write('tests/due.test.ts', 'test\n');
    write('dist/built.js', 'ignored\n');
    unlinkSync(join(repo, 'src/gone.ts'));
    const file = await writeSession(sessions, 's1', repo, [...ran('pnpm test'), ...ran('ls src')]);
    await index();
    const step = spied();
    // 0.33: whoever listens hears of the checks a pass recorded (the evidence refresh does).
    const heard: unknown[] = [];
    const stop = onRecordedChecks((checks) => heard.push(...checks));
    const recorded = await step.run();
    stop();
    expect(heard).toEqual(recorded);
    const [test, ls] = rows('s1');
    expect(test).toMatchObject({
      cmd: 'pnpm test',
      checkKind: 'test',
      ok: true,
      branch: 'ann/fix-due-dates',
      head,
      base,
      files: [
        { path: 'src/due.ts', id: git(repo, 'rev-parse', 'HEAD:src/due.ts') },
        { path: 'src/gone.ts', id: '' },
        { path: 'src/zone.ts', id: git(repo, 'hash-object', 'src/zone.ts') },
        { path: 'tests/due.test.ts', id: git(repo, 'hash-object', 'tests/due.test.ts') },
      ],
      total: 4,
      // Not all of it is in the commit.
      clean: false,
    });
    expect(test!.files!.filter((f) => f.id).every((f) => ID.test(f.id))).toBe(true);
    // A command that is no check is read once, and gets no snapshot.
    expect(ls).toMatchObject({ cmd: 'ls src', checkKind: 'none', files: null, head: null });
    expect(recorded).toEqual([
      { id: test!.id, session: 's1', cwd: repo, branch: 'ann/fix-due-dates', seen: true },
    ]);
    expect(step.asked).toEqual({ detect: [repo], code: [repo] });
    expect(openChecks(db)).toEqual([]);
    expect(logged).toEqual([]);

    // Everything committed, then the check again: the commit is exactly what it saw.
    const all = commit('all of it');
    appendFileSync(
      file,
      ran('pnpm test')
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );
    await index();
    await step.run();
    const again = rows('s1').at(-1)!;
    expect(again).toMatchObject({ head: all, base, total: 4, clean: true });
    expect(again.files!.map((f) => f.path)).toEqual(test!.files!.map((f) => f.path));
    // The first check's row still says what it saw then.
    expect(rows('s1')[0]).toMatchObject({ head, clean: false });
    expect(rows('s1')[0]!.files).toEqual(test!.files);
  });

  it('does nothing, and asks git nothing, when no result is waiting', async () => {
    const step = spied();
    expect(await step.run()).toEqual([]);
    // A call with no result yet is not ready either.
    await writeSession(sessions, 's1', repo, [ran('pnpm test')[0]!]);
    await index();
    expect(await step.run()).toEqual([]);
    expect(step.asked).toEqual({ detect: [], code: [] });
    expect(rows('s1')[0]).toMatchObject({ ok: null, why: null, files: null });
  });

  it('looks once for checks that ended together, and for every kind of ending', async () => {
    git(repo, 'checkout', '-q', '-b', 'work');
    write('src/due.ts', 'export const due = 10;\n');
    await writeSession(sessions, 's1', repo, [
      ...ran('pnpm lint && pnpm test'),
      ...ran('pnpm typecheck', 'error TS1\n\nCommand exited with code 2', true),
      ...ran('pnpm test | tail -3'),
      ...ran('pnpm build', 'Blocked at the terminal. (bash: pnpm build)', true),
    ]);
    await index();
    const step = spied();
    const recorded = await step.run();
    expect(step.asked.code).toEqual([repo]);
    expect(recorded.map((r) => r.seen)).toEqual([true, true, true, true, true]);
    expect(
      rows('s1').map((r) => [r.cmd, r.ok, r.why, r.branch, r.files?.map((f) => f.path)]),
    ).toEqual([
      // 0.33: each row keeps its whole line.
      ['pnpm lint && pnpm test', true, null, 'work', ['src/due.ts']],
      ['pnpm lint && pnpm test', true, null, 'work', ['src/due.ts']],
      ['pnpm typecheck', false, null, 'work', ['src/due.ts']],
      ['pnpm test | tail -3', null, 'hidden', 'work', ['src/due.ts']],
      ['pnpm build', null, 'refused', 'work', ['src/due.ts']],
    ]);
  });

  it('reads a command with the repository’s own commands, once for a folder', async () => {
    const goals: Detected = {
      tool: 'make',
      test: './tools/verify',
      candidates: [],
      problems: [],
    };
    await writeSession(sessions, 's1', repo, [
      ...ran('./tools/verify --all'),
      ...ran('./tools/verify | tail -2'),
      ...ran('git status'),
      ...ran('./tools/other'),
    ]);
    await index();
    expect(rows('s1').map((r) => r.checkKind)).toEqual([null, null, null, null]);
    const step = spied({
      detect: async (cwd) => {
        step.asked.detect.push(cwd);
        return goals;
      },
    });
    await step.run();
    expect(rows('s1').map((r) => [r.cmd, r.checkKind, r.ok, r.why, r.files !== null])).toEqual([
      ['./tools/verify --all', 'test', true, null, true],
      ['./tools/verify | tail -2', 'test', null, 'hidden', true],
      ['git status', 'none', true, null, false],
      ['./tools/other', 'none', true, null, false],
    ]);
    expect(step.asked.detect).toEqual([repo]);
  });

  it('a repository’s own check run elsewhere says nothing, read from a folder reached by a link', async () => {
    const goals: Detected = { tool: 'make', test: './tools/verify', candidates: [], problems: [] };
    mkdirSync(join(repo, 'web'));
    // The session names the folder through a link; git names its real path.
    const linked = join(dir.path, 'linked');
    symlinkSync(repo, linked);
    await writeSession(sessions, 's1', linked, [
      ...ran('cd web && ./tools/verify'),
      ...ran('cd /tmp && ./tools/verify'),
      ...ran('true || ./tools/verify'),
    ]);
    await index();
    await snapshotChecks(db, { detect: async () => goals });
    expect(rows('s1').map((r) => [r.cmd, r.checkKind, r.ok, r.why])).toEqual([
      ['cd web && ./tools/verify', 'test', true, null],
      ['cd /tmp && ./tools/verify', 'test', null, 'hidden'],
      ['true || ./tools/verify', 'test', null, 'hidden'],
    ]);
  });

  it('reads a real repository’s commands when none are given', async () => {
    write('package.json', JSON.stringify({ scripts: { test: 'node run-tests.js' } }));
    await writeSession(sessions, 's1', repo, [...ran('npm test'), ...ran('node scripts/x.js')]);
    await index();
    await snapshotChecks(db, { log: (line) => logged.push(line) });
    expect(rows('s1').map((r) => [r.cmd, r.checkKind, r.files !== null])).toEqual([
      ['npm test', 'test', true],
      ['node scripts/x.js', 'none', false],
    ]);
    expect(rows('s1')[0]).toMatchObject({ branch: 'main', total: 1 });
    expect(logged).toEqual([]);
  });

  it('never runs for a folder that is no repository', async () => {
    const plain = join(dir.path, 'plain');
    mkdirSync(plain);
    await writeSession(sessions, 's1', plain, [...ran('pnpm test'), ...ran('./tools/verify')]);
    await writeSession(sessions, 's2', join(dir.path, 'gone'), ran('pnpm test'));
    await index();
    const step = spied();
    const recorded = await step.run();
    expect(step.asked).toEqual({ detect: [], code: [] });
    // The check is still a check, with nothing it covers; the other command is none.
    expect(rows('s1').map((r) => [r.cmd, r.checkKind, r.ok, r.files, r.head])).toEqual([
      ['pnpm test', 'test', true, [], null],
      ['./tools/verify', 'none', true, null, null],
    ]);
    expect(rows('s2')[0]).toMatchObject({ checkKind: 'test', files: [], total: 0, clean: false });
    expect(recorded.map((r) => r.seen)).toEqual([false, false]);
    expect(openChecks(db)).toEqual([]);
  });

  it('keeps no snapshot for a result that was old when it was first seen', async () => {
    git(repo, 'checkout', '-q', '-b', 'later-work');
    const old = Date.now() - SNAPSHOT_FRESH_MS - 60_000;
    await writeSession(sessions, 's1', repo, [
      ...ran('pnpm test', 'ok', false, old),
      ...ran('./tools/verify', 'ok', false, old),
      ...ran('pnpm lint'),
    ]);
    await index();
    const step = spied({
      detect: async () => ({ tool: 'make', test: './tools/verify', candidates: [], problems: [] }),
    });
    const recorded = await step.run();
    // The code of now is not what a check an hour ago saw: it covers nothing, and it does not
    // take the branch that is checked out today.
    expect(rows('s1').map((r) => [r.cmd, r.checkKind, r.branch, r.head, r.files?.length])).toEqual([
      ['pnpm test', 'test', null, null, 0],
      ['./tools/verify', 'test', null, null, 0],
      ['pnpm lint', 'lint', 'later-work', git(repo, 'rev-parse', 'HEAD'), 0],
    ]);
    expect(recorded.map((r) => r.seen)).toEqual([false, false, true]);
  });

  it('cuts a change of more than 200 paths and keeps the full count', async () => {
    git(repo, 'checkout', '-q', '-b', 'many');
    for (let i = 0; i < 205; i++) write(`gen/f${String(i).padStart(3, '0')}.txt`, `${i}\n`);
    await writeSession(sessions, 's1', repo, ran('pnpm test'));
    await index();
    await spied().run();
    const [row] = rows('s1');
    expect(row).toMatchObject({ total: 205, clean: false });
    expect(row!.files).toHaveLength(200);
    expect(row!.files![0]!.path).toBe('gen/f000.txt');
    expect(row!.files!.at(-1)!.path).toBe('gen/f199.txt');
  });

  it('never throws: a failure is logged, and the row is not asked about again', async () => {
    await writeSession(sessions, 's1', repo, [...ran('pnpm test'), ...ran('pnpm lint')]);
    await index();
    let calls = 0;
    const failing = spied({
      code: async (): Promise<CodeNow | null> => {
        calls++;
        throw new Error('git is not well');
      },
    });
    expect(await failing.run()).toEqual([]);
    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatch(/^evidence: no snapshot for a check of session s1: git is not well$/);
    expect(rows('s1').map((r) => [r.checkKind, r.ok, r.files])).toEqual([
      ['test', true, []],
      ['lint', true, []],
    ]);
    // One look was shared by both rows, and neither is open now.
    expect(calls).toBe(1);
    expect(await failing.run()).toEqual([]);
    expect(calls).toBe(1);
    // A memory that is closed is no reason to throw either.
    const other = openDb(join(dir.path, 'other.sqlite'));
    other.close();
    expect(await snapshotChecks(other, { log: (line) => logged.push(line) })).toEqual([]);
    expect(logged.at(-1)).toMatch(/^evidence: the session checks could not be read: /);
  });

  it('runs in the jobs loop after each index pass, and a failure there stops nothing', async () => {
    mkdirSync(join(dir.path, 'vault'));
    const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions });
    try {
      git(repo, 'checkout', '-q', '-b', 'work');
      await writeSession(sessions, 's1', repo, ran('pnpm test'));
      let passes = 0;
      const jobs = new Jobs({
        memory,
        events: { emit: () => undefined } as never,
        llm: async () => null,
        backups: join(dir.path, 'backups'),
        log: (line) => logged.push(line),
        afterIndex: async () => {
          // The pass before it is done: the row is there, and its transaction is over.
          expect(sessionChecks(memory.db, 's1')).toHaveLength(1);
          expect(memory.db.isTransaction).toBe(false);
          if (++passes === 2) throw new Error('not this time');
          return snapshotChecks(memory.db, { log: (line) => logged.push(line) });
        },
      });
      const tick = () => (jobs as unknown as { tick(): Promise<void> }).tick();
      await tick();
      expect(sessionChecks(memory.db, 's1')[0]).toMatchObject({
        checkKind: 'test',
        ok: true,
        branch: 'work',
        head: git(repo, 'rev-parse', 'HEAD'),
        files: [],
        clean: true,
      });
      // Nothing new to index, and the step still runs; when it fails, the loop goes on.
      await tick();
      await tick();
      expect(passes).toBe(3);
      expect(logged.filter((line) => line.startsWith('after indexing'))).toEqual([
        'after indexing: not this time',
      ]);
    } finally {
      memory.close();
    }
  });
});

describe('sessionEvidence', () => {
  const NOW = Date.UTC(2026, 11, 19, 12);
  const goals: Detected = {
    tool: 'node',
    test: 'pnpm test',
    candidates: [],
    problems: [],
  };
  const of = (session: string) =>
    sessionEvidence({ memory: { db } }, session, { detect: async () => goals, now: () => NOW });
  /** An edit and its result, as Pi writes them. */
  const edited = (path: string) => {
    const id = `e${++n}`;
    const timestamp = new Date().toISOString();
    return [
      {
        type: 'message',
        id: `a-${id}`,
        timestamp,
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id, name: 'edit', arguments: { path } }],
        },
      },
      {
        type: 'message',
        id: `r-${id}`,
        timestamp,
        message: {
          role: 'toolResult',
          toolCallId: id,
          toolName: 'edit',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
        },
      },
    ];
  };

  it('gathers a session’s rows, what it relied on and the repository’s checks', async () => {
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
    const base = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'ann/fix-due-dates');
    write('src/due.ts', 'export const due = 10;\n');
    write('tests/due.test.ts', 'test\n');
    const head = commit('the fix');
    const file = await writeSession(sessions, 's1', repo, [
      ...edited('src/due.ts'),
      ...ran('pnpm lint | tail -5'),
      ...ran('pnpm test'),
    ]);
    // A teammate's note the session was shown and cited, and a private one it acted on.
    db.prepare("INSERT INTO team_users(id, name) VALUES ('u-chen', 'Chen')").run();
    const note = (text: string, share: string, author: string | null) =>
      Number(
        db
          .prepare(
            `INSERT INTO items(kind, project, type, text, source, created, updated, share, author)
             VALUES ('project', 'p1', 'fact', ?, 'user', 1000, 1000, ?, ?)`,
          )
          .run(text, share, author).lastInsertRowid,
      );
    const shared = note('Due dates are stored in UTC.', 'shared', 'u-chen');
    const own = note('PRIVATE-MARK my scratch habit', 'local', null);
    onServer(db, localProjectId('github.com/acme/api'), shared, { author: 'u-chen' });
    db.prepare(
      'INSERT INTO recalls(session, at, refs, tokens, cited, applied) VALUES (?, 1, ?, 10, ?, ?)',
    ).run('s1', `["m:${shared}","m:${own}"]`, `["m:${shared}"]`, `["m:${own}"]`);
    await index();
    await snapshotChecks(db, { detect: async () => goals });
    const e = await of('s1');
    expect(evidenceProblem(e)).toBeNull();
    expect(e).toEqual({
      v: 1,
      source: 'session',
      ref: 's1',
      goal: null,
      repo: 'github.com/acme/api',
      branch: 'ann/fix-due-dates',
      base,
      covers: {
        commit: head,
        files: [
          { path: 'src/due.ts', id: git(repo, 'rev-parse', 'HEAD:src/due.ts') },
          { path: 'tests/due.test.ts', id: git(repo, 'rev-parse', 'HEAD:tests/due.test.ts') },
        ],
        total: 2,
      },
      checks: [
        {
          command: 'pnpm test',
          kind: 'test',
          result: 'passed',
          why: null,
          afterLastEdit: true,
          at: expect.any(Number),
        },
        {
          command: 'pnpm lint | tail -5',
          kind: 'lint',
          result: 'unknown',
          why: 'hidden',
          afterLastEdit: true,
          at: expect.any(Number),
        },
      ],
      measure: null,
      tried: [],
      attempts: 0,
      kept: 0,
      opinion: null,
      relied: {
        shared: [{ text: 'Due dates are stored in UTC.', author: 'Chen', at: 1000 }],
        private: 1,
        shown: 2,
      },
      repeats: [],
      gaps: [
        { kind: 'result-hidden', command: 'pnpm lint | tail -5' },
        { kind: 'no-opinion' },
        { kind: 'not-repeated' },
      ],
      who: { person: null, agent: 'pi', model: null },
      made: NOW,
      client: VERSION,
    });
    // Nothing of this computer is in it, and nothing of the private note.
    expect(JSON.stringify(e)).not.toContain(dir.path);
    expect(JSON.stringify(e)).not.toContain('PRIVATE-MARK');
    // Built when asked, the same each time; and nothing was written to the repository.
    expect(await of('s1')).toEqual(e);
    expect(git(repo, 'status', '--porcelain')).toBe('');

    // An edit after the checks: the same record now says they are old.
    appendFileSync(
      file,
      edited('src/zone.ts')
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );
    await index();
    const after = await of('s1');
    expect(after.checks.map((c) => c.afterLastEdit)).toEqual([false, false]);
    expect(after.covers.commit).toBe(head);
    expect(after.gaps[0]).toEqual({ kind: 'check-not-run', check: 'test', command: 'pnpm test' });
  });

  it('gives a record with no checks for a session with none, or one it never read', async () => {
    await writeSession(sessions, 's1', repo, ran('git status'));
    await index();
    await snapshotChecks(db, { detect: async () => goals });
    const none = {
      source: 'session',
      covers: { commit: null, files: [], total: 0 },
      checks: [],
      relied: { shared: [], private: 0, shown: 0 },
      gaps: [
        { kind: 'check-not-run', check: 'test', command: 'pnpm test' },
        { kind: 'no-opinion' },
        { kind: 'not-repeated' },
      ],
    };
    // This repository has no remote: its key is not known.
    expect(await of('s1')).toMatchObject({
      ...none,
      ref: 's1',
      repo: null,
      who: { agent: 'pi' },
    });
    // No such session: nothing is known, not even the folder.
    const unknown = await of('claude:nobody');
    expect(evidenceProblem(unknown)).toBeNull();
    expect(unknown).toMatchObject({
      ...none,
      ref: 'claude:nobody',
      repo: null,
      branch: null,
      gaps: [{ kind: 'no-opinion' }, { kind: 'not-repeated' }],
      who: { person: null, agent: null, model: null },
    });
  });
});
