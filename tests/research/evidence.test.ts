// A run's evidence (0.33, STEP1 E1): what its check measured, on exactly which code, what else
// was tried and what nobody checked. Real runs with a scripted agent in a temporary repository;
// nothing here calls a model or leaves the computer.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, projectIdentity, upsertProject } from '@mypi/memory';
import {
  Board,
  buildRunEvidence,
  createPlanner,
  evidenceGaps,
  Ideas,
  Inbox,
  parseSpec,
  ranOnCode,
  runCoordinator,
  runEvidence,
  runTried,
  TaskStore,
  type Detected,
  type GoalCandidate,
  type OpinionAnswer,
  type RunEvidenceInput,
  type TaskRecord,
} from '@mypi/research';
import {
  EVIDENCE_LIMITS,
  evidenceProblem,
  type ConfirmationView,
  type EvidenceCheck,
  type EvidenceFile,
} from '@mypi/shared';
import { teamHas } from '@mypi/team';
import { onServer } from '../helpers/on-server.js';
import { fakeAgent, setup } from '../helpers/research.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const NOW = Date.UTC(2026, 11, 19, 12);
const CLIENT = '0.33.0';
const ID = /^[0-9a-f]{40}$/;
const candidate = (name: string, command: string): GoalCandidate => ({
  name,
  kind: 'optimize',
  title: name,
  why: '',
  metric: { unit: '', direction: 'minimize' },
  text: `# Goal\n${name}\n\n# Metric\ncommand: ${command}\nparse: last-number\n`,
  files: [],
});
const LINT = 'node_modules/.bin/eslint --no-inline-config --format json .';
/** A repository with tests, lint and coverage, none of them this run's own command. */
const CHECKS: Detected = {
  tool: 'node',
  test: 'npm test',
  candidates: [
    candidate('test-time', 'node .mypi/research/test-time/time.mjs -- npm test'),
    candidate('lint', `node .mypi/research/lint/count.mjs -- ${LINT}`),
    candidate('coverage', 'node .mypi/research/coverage/coverage.mjs -- npm run coverage'),
  ],
  problems: [],
};
const NO_CHECKS: Detected = { tool: null, test: null, candidates: [], problems: [] };

/** The toy repository of the run tests, known as a project by its remote. */
async function optimizeRun(budget: string) {
  const run = await setup(budget);
  git(run.repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const project = upsertProject(run.db, projectIdentity(run.repo));
  run.db.prepare('UPDATE tasks SET project = ? WHERE id = ?').run(project, run.task.id);
  const evidence = (detected: Detected | null = CHECKS) =>
    runEvidence(
      {
        db: run.db,
        store: run.store,
        client: CLIENT,
        person: 'Ann',
        detect: async () => detected,
        now: () => NOW,
        has: teamHas(run.db, project),
      },
      run.task.id,
    );
  return { ...run, evidence };
}
/** When the run starts its end checks: after its attempts, before it confirms. */
function atTheEnd(board: Board, then: () => void) {
  const event = board.event.bind(board);
  board.event = (task, type, data) => {
    if (type === 'research.state' && data?.state === 'finishing') then();
    return event(task, type, data);
  };
}
/** What `buildRunEvidence` is given for a stored run, with other files or another task. */
function inputOf(
  run: { db: ReturnType<typeof openDb>; store: TaskStore; task: { id: string } },
  change: Partial<RunEvidenceInput> = {},
): RunEvidenceInput {
  const task = run.store.get(run.task.id)!;
  return {
    task,
    experiments: run.store.experiments(task.id),
    tried: runTried(run.db, task.id),
    files: [{ path: 'a.json', id: 'a'.repeat(40) }],
    detected: CHECKS,
    repo: 'github.com/acme/api',
    who: { person: 'Ann', agent: 'pi', model: null },
    client: CLIENT,
    made: NOW,
    ...change,
  };
}

describe('an optimize run', () => {
  it('confirmed: the check, the code it covers, what was tried and what nobody checked', async () => {
    const run = await optimizeRun('experiments: 2   agents: 1');
    try {
      const done = await runCoordinator(run.task.id, {
        ...run.deps,
        agent: fakeAgent(
          {
            1: {
              files: { 'a.json': '{"x": 50}\n' },
              submit: 'halve x',
              cause: 'x is large',
              expected: 140,
            },
            2: { files: { 'b.json': '{"y": 300}\n' }, submit: 'triple y', expected: 100 },
          },
          new Map(),
        ),
      });
      expect(done).toMatchObject({ state: 'done', kept: 1, baseline: 200, best: 150 });
      expect(done.confirmation).toMatchObject({ verdict: 'confirmed', commit: done.bestCommit });
      const pairs = done.confirmation!.pairs.length;
      expect(pairs).toBeGreaterThanOrEqual(3);

      const e = await run.evidence();
      expect(evidenceProblem(e)).toBeNull();
      expect(e).toEqual({
        v: 1,
        source: 'run',
        ref: 'speed',
        goal: 'Lower the score.',
        repo: 'github.com/acme/api',
        branch: done.branch,
        base: done.baseCommit,
        // The code the check saw: the result's commit, and the one changed file by its content.
        covers: {
          commit: done.bestCommit,
          files: [{ path: 'a.json', id: git(run.repo, 'rev-parse', `${done.bestCommit}:a.json`) }],
          total: 1,
        },
        checks: [
          {
            command: 'node metric.js',
            kind: 'other',
            result: 'passed',
            why: null,
            afterLastEdit: true,
            at: done.ended,
          },
        ],
        measure: {
          metric: 'score',
          direction: 'minimize',
          baseline: 200,
          best: 150,
          pairs,
          noise: 0,
          verdict: 'confirmed',
          line: expect.stringMatching(
            /^score 50 lower \(better, 25%; .*paired runs\): confirmed\.$/,
          ),
        },
        // Kept first; the numbers are the agent's guess and what MyPi measured.
        tried: [
          { change: 'halve x', expected: 140, measured: 150, result: 'kept' },
          { change: 'triple y', expected: 100, measured: 350, result: 'discarded' },
        ],
        attempts: 2,
        kept: 1,
        opinion: null,
        relied: { shared: [], private: 0, shown: 0 },
        repeats: [],
        gaps: [
          { kind: 'check-not-run', check: 'test', command: 'npm test' },
          { kind: 'check-not-run', check: 'lint', command: LINT },
          { kind: 'check-not-run', check: 'coverage', command: 'npm run coverage' },
          { kind: 'no-opinion' },
          { kind: 'not-repeated' },
          { kind: 'no-test-change' },
        ],
        who: { person: 'Ann', agent: 'pi', model: 'fixture/fixture' },
        made: NOW,
        client: CLIENT,
      });
      expect(e.branch).toMatch(/^mypi\/research\/speed-/);
      expect(e.base).toMatch(ID);
      expect(e.covers.commit).not.toBe(e.base);
      expect(e.covers.files[0]!.id).toMatch(ID);
      expect(e.covers.files[0]!.id).not.toBe(git(run.repo, 'rev-parse', `${e.base}:a.json`));
      // Nothing of this computer is in it: no folder, no absolute path.
      expect(JSON.stringify(e)).not.toContain(run.dir.path);
      // It is built when asked, the same each time, and nothing was written for it.
      expect(await run.evidence()).toEqual(e);
      expect(git(run.repo, 'status', '--porcelain')).toBe('');

      // When the run's command is the repository's own test command, tests are not a gap.
      const own = await run.evidence({ ...CHECKS, test: 'node metric.js' });
      expect(own.checks[0]).toMatchObject({ kind: 'test', result: 'passed' });
      expect(own.gaps.map((g) => (g.kind === 'check-not-run' ? g.check : g.kind))).toEqual([
        'lint',
        'coverage',
        'no-opinion',
        'not-repeated',
        'no-test-change',
      ]);
      // The repository's files say what it can check: this one has no tooling MyPi knows.
      const real = await runEvidence(
        { db: run.db, store: run.store, client: CLIENT, now: () => NOW },
        run.task.id,
      );
      expect(real).toEqual({
        ...e,
        who: { ...e.who, person: null },
        gaps: [{ kind: 'no-opinion' }, { kind: 'not-repeated' }, { kind: 'no-test-change' }],
      });
      // A repository that cannot be read for its checks still gives evidence.
      const unread = await runEvidence(
        {
          db: run.db,
          store: run.store,
          client: CLIENT,
          now: () => NOW,
          detect: () => Promise.reject(new Error('unreadable')),
        },
        run.task.id,
      );
      expect(unread).toEqual(real);
      run.db.close();
    } finally {
      await run.dir.cleanup();
    }
  }, 60_000);

  it('not confirmed: the check has no result, and the numbers are the pairs at the end', async () => {
    const run = await optimizeRun('experiments: 1   agents: 1');
    try {
      // From the end checks on, the score no longer depends on the change: only noise is left,
      // one run up and the next one down, so the pairs disagree about which side is better.
      const flat = join(run.dir.path, 'FLAT');
      writeFileSync(
        join(run.repo, 'metric.js'),
        `const fs = require('fs'); const a = require('./a.json'); const b = require('./b.json');
let score = a.x + b.y;
if (fs.existsSync(${JSON.stringify(flat)})) {
  const n = Number(fs.readFileSync(${JSON.stringify(flat)}, 'utf8') || 0);
  fs.writeFileSync(${JSON.stringify(flat)}, String(n + 1));
  score = 200 + (n % 2 ? -1 : 1);
}
console.log(JSON.stringify({ score }));`,
      );
      git(run.repo, 'commit', '-qam', 'a metric that can go flat');
      atTheEnd(run.board, () => writeFileSync(flat, ''));
      const done = await runCoordinator(run.task.id, {
        ...run.deps,
        agent: fakeAgent(
          { 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } },
          new Map(),
        ),
      });
      expect(done).toMatchObject({ state: 'done', kept: 1, best: 150 });
      expect(done.confirmation).toMatchObject({
        verdict: 'not confirmed',
        commit: done.bestCommit,
      });
      const e = await run.evidence();
      expect(evidenceProblem(e)).toBeNull();
      expect(e.checks).toEqual([
        {
          command: 'node metric.js',
          kind: 'other',
          result: 'unknown',
          why: 'no-result',
          afterLastEdit: true,
          at: done.ended,
        },
      ]);
      // Not the 200 and 150 of the run: what the pairs at the end measured, side by side.
      const pairs = done.confirmation!.pairs;
      const mean = (side: 0 | 1) => pairs.reduce((sum, p) => sum + p[side], 0) / pairs.length;
      expect(e.measure).toMatchObject({
        baseline: mean(0),
        best: mean(1),
        pairs: pairs.length,
        verdict: 'not confirmed',
      });
      expect(e.measure!.baseline).toBeGreaterThan(198);
      expect(e.measure!.best).toBeGreaterThan(198);
      expect(e.measure!.line).toMatch(/^no confirmed gain\. .* within noise\.$/);
      expect(e.covers).toMatchObject({ commit: done.bestCommit, total: 1 });
      expect(e.kept).toBe(1);
      run.db.close();
    } finally {
      await run.dir.cleanup();
    }
  }, 60_000);

  it('kept nothing: no check, no files, and it does not throw', async () => {
    const run = await optimizeRun('experiments: 1   agents: 1');
    try {
      const done = await runCoordinator(run.task.id, {
        ...run.deps,
        agent: fakeAgent(
          { 1: { files: { 'a.json': '{"x": 300}\n' }, submit: 'triple x', expected: 90 } },
          new Map(),
        ),
      });
      expect(done).toMatchObject({ state: 'done', kept: 0, confirmation: null });
      expect(done.bestCommit).toBe(done.baseCommit);
      const e = await run.evidence();
      expect(evidenceProblem(e)).toBeNull();
      expect(e).toMatchObject({
        source: 'run',
        base: done.baseCommit,
        covers: { commit: done.baseCommit, files: [], total: 0 },
        checks: [],
        measure: { baseline: 200, best: 200, pairs: 0, verdict: null, line: null },
        tried: [{ change: 'triple x', expected: 90, measured: 400, result: 'discarded' }],
        attempts: 1,
        kept: 0,
        opinion: null,
      });
      // Nothing changed, so nothing ran on a change, and there is no test to miss.
      expect(e.gaps).toEqual([
        { kind: 'check-not-run', check: 'test', command: 'npm test' },
        { kind: 'check-not-run', check: 'lint', command: LINT },
        { kind: 'check-not-run', check: 'coverage', command: 'npm run coverage' },
        { kind: 'no-opinion' },
        { kind: 'not-repeated' },
      ]);
      run.db.close();
    } finally {
      await run.dir.cleanup();
    }
  }, 60_000);

  it('never started, or an investigation: a record with no checks', async () => {
    const run = await optimizeRun('experiments: 1   agents: 1');
    try {
      // Created and never run: no branch, no commit, no measurement.
      const e = await run.evidence();
      expect(evidenceProblem(e)).toBeNull();
      expect(e).toMatchObject({
        ref: 'speed',
        branch: null,
        base: null,
        covers: { commit: null, files: [], total: 0 },
        checks: [],
        measure: { baseline: null, best: null, pairs: 0, noise: null, verdict: null, line: null },
        tried: [],
        attempts: 0,
        kept: 0,
        // No agent ran: the agent is the one that would have, and no model is known.
        who: { person: 'Ann', agent: 'pi', model: null },
      });
      // An investigation measures nothing: no check and no measure, whatever it recorded.
      const explore = buildRunEvidence(
        inputOf(run, {
          task: { ...run.store.get(run.task.id)!, kind: 'explore' },
          files: [],
          detected: NO_CHECKS,
        }),
      );
      expect(evidenceProblem(explore)).toBeNull();
      expect(explore).toMatchObject({ checks: [], measure: null, tried: [] });
      expect(explore.gaps).toEqual([{ kind: 'no-opinion' }, { kind: 'not-repeated' }]);
      await expect(
        runEvidence({ db: run.db, store: run.store, client: CLIENT }, 'no-such-run'),
      ).rejects.toThrow('No run "no-such-run".');
      run.db.close();
    } finally {
      await run.dir.cleanup();
    }
  });

  it("reads what it relied on from the run's own rows in the recall log", async () => {
    const run = await optimizeRun('experiments: 1   agents: 1');
    try {
      const { db } = run;
      const MARK = 'PRIVATE-MARKER-41c9';
      const project = run.store.get(run.task.id)!.project;
      const note = (text: string, share: string, author: string | null) =>
        Number(
          db
            .prepare(
              `INSERT INTO items(kind, project, type, text, source, created, updated, share, author)
               VALUES ('project', ?, 'lesson', ?, 'test', 1000, 1000, ?, ?)`,
            )
            .run(project, text, share, author).lastInsertRowid,
        );
      const recall = (session: string, refs: number[], cited: number[]) =>
        db
          .prepare(
            'INSERT INTO recalls(session, at, refs, tokens, cited, why) VALUES (?, 1, ?, 1, ?, ?)',
          )
          .run(
            session,
            JSON.stringify(refs.map((id) => `m:${id}`)),
            JSON.stringify(cited.map((id) => `m:${id}`)),
            JSON.stringify(refs.map((id) => ({ ref: `m:${id}`, via: 'search' }))),
          );
      db.prepare("INSERT INTO team_users(id, name) VALUES ('u-chen', 'Chen')").run();
      const shared = note('Tests share one database.\nReset it for each file.', 'shared', 'u-chen');
      const secret = note(`My own way: ${MARK}`, 'local', null);
      const other = note('Shown to another run.', 'shared', 'u-chen');
      for (const id of [shared, other]) onServer(db, project!, id, { author: 'u-chen' });
      // A run from before 0.33 searched under no session: it has no rows, and nothing throws.
      const old = await run.evidence();
      expect(old.relied).toEqual({ shared: [], private: 0, shown: 0 });

      // Two searches of this run; a row of another run and one of a person's session beside them.
      recall(`research:${run.task.id}`, [shared, secret], [shared]);
      recall(`research:${run.task.id}`, [secret, other], [secret]);
      recall('research:another-run', [other], [other]);
      recall(run.task.id, [other], [other]);
      recall('claude:c1', [other], [other]);
      const e = await run.evidence();
      expect(e.relied).toEqual({
        shared: [{ text: 'Tests share one database.', author: 'Chen', at: 1000 }],
        private: 1,
        shown: 3,
      });
      expect(evidenceProblem(e)).toBeNull();
      // A private note is counted, and nothing of it is in the record.
      expect(JSON.stringify(e)).not.toContain(MARK);
      expect(JSON.stringify(e)).not.toContain('My own way');
      // Nothing else of the record moved.
      expect({ ...e, relied: old.relied }).toEqual(old);
      // A caller that has read it already says so, and is taken at its word.
      const given = { shared: [], private: 2, shown: 5 };
      expect(
        (
          await runEvidence(
            { db, store: run.store, client: CLIENT, relied: given, detect: async () => CHECKS },
            run.task.id,
          )
        ).relied,
      ).toEqual(given);
      db.close();
    } finally {
      await run.dir.cleanup();
    }
  });
});

const BUILD = `# Goal
Give lib.js the four arithmetic functions.

# Acceptance
command: node test.js
parse: regex:(\\d+) passed

# Scope
editable: lib.js, lib.test.js
read-only: test.js

# Budget
experiments: 6
`;
const TEST = `const lib = require('./lib.js');
let passed = 0;
const check = (f) => { try { if (f()) passed++; } catch {} };
check(() => lib.add(1, 2) === 3);
check(() => lib.mul(2, 3) === 6);
console.log(passed + ' passed');
process.exit(passed >= 2 ? 0 : 1);
`;
/** A Build run in a fresh repository, with a stand-in for its second opinion. */
async function buildRun(answer: OpinionAnswer) {
  const dir = await tempDir('mypi-evidence-');
  const repo = await gitRepo(join(dir.path, 'api'), {
    'test.js': TEST,
    'lib.js': 'module.exports = { add: (a, b) => a + b };\n',
  });
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const store = new TaskStore(db);
  const board = new Board(db);
  const task = store.create({
    id: 'build-1',
    name: 'arith',
    project: null,
    repo,
    specPath: '.mypi/research/arith.md',
    specHash: 'h',
    spec: parseSpec(BUILD, join(repo, '.mypi/research/arith.md')),
    kind: 'build',
    isolation: 'worktree',
    direction: 'maximize',
    autonomy: 'auto',
    checker: 'codex/default',
  });
  const final = await runCoordinator(task.id, {
    artifacts: join(dir.path, 'research'),
    worktrees: join(dir.path, 'worktrees'),
    agentDir: join(dir.path, 'agent'),
    model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
    protect: [],
    tickMs: 30,
    store,
    board,
    plan: createPlanner({ store, board, inbox: new Inbox(db), ideas: new Ideas(db) }),
    secondOpinion: async (_input, spent) => {
      spent({ input: 120, output: 30, cost: 0.5 }, 'codex/gpt-6.2-sol');
      return answer;
    },
    agent: fakeAgent(
      {
        1: {
          files: {
            'lib.js': 'module.exports = { add: (a, b) => a + b, mul: (a, b) => a * b };\n',
            'lib.test.js': "require('./test.js');\n",
          },
          submit: 'add mul',
        },
      },
      new Map(),
    ),
  });
  const evidence = (detected: Detected | null) =>
    runEvidence(
      { db, store, client: CLIENT, person: 'Bob', detect: async () => detected },
      task.id,
    );
  return { dir, repo, db, store, task, final, evidence };
}

describe('a Build run', () => {
  it('with a second opinion that agrees: the check passed, and the opinion is in the record', async () => {
    const run = await buildRun({ verdict: 'pass', reasons: [] });
    try {
      const { final } = run;
      expect(final).toMatchObject({ state: 'done', confirmation: { verdict: 'confirmed' } });
      // Its acceptance command is the repository's own test command here.
      const e = await run.evidence({ ...NO_CHECKS, tool: 'node', test: 'node test.js' });
      expect(evidenceProblem(e)).toBeNull();
      expect(e).toMatchObject({
        source: 'run',
        ref: 'arith',
        goal: 'Give lib.js the four arithmetic functions.',
        // No project, so no key and no record of what was tried.
        repo: null,
        base: final.baseCommit,
        covers: {
          commit: final.bestCommit,
          files: [
            { path: 'lib.js', id: git(run.repo, 'rev-parse', `${final.bestCommit}:lib.js`) },
            {
              path: 'lib.test.js',
              id: git(run.repo, 'rev-parse', `${final.bestCommit}:lib.test.js`),
            },
          ],
          total: 2,
        },
        checks: [
          {
            command: 'node test.js',
            kind: 'test',
            result: 'passed',
            why: null,
            afterLastEdit: true,
            at: final.ended,
          },
        ],
        measure: {
          pairs: 0,
          verdict: 'confirmed',
          line: 'The acceptance command passed 3 of 3 times: confirmed.',
        },
        tried: [],
        attempts: 1,
        kept: 1,
        opinion: {
          model: 'codex/gpt-6.2-sol',
          verdict: 'pass',
          reasons: [],
          commit: final.bestCommit,
        },
        who: { person: 'Bob', agent: 'pi', model: 'fixture/fixture' },
      });
      // Tests ran, an opinion was given and a test file changed: only the repeat is missing.
      expect(e.gaps).toEqual([{ kind: 'not-repeated' }]);
      run.db.close();
    } finally {
      await run.dir.cleanup();
    }
  }, 60_000);

  it('with a second opinion that disagrees: the check is not passed, and its reasons are kept', async () => {
    const run = await buildRun({
      verdict: 'fail',
      reasons: ['It only covers the numbers the test uses.', 'div is missing.'],
    });
    try {
      const { final } = run;
      expect(final.confirmation).toMatchObject({ verdict: 'not confirmed', effect: 3 });
      const e = await run.evidence(NO_CHECKS);
      expect(evidenceProblem(e)).toBeNull();
      // The command passed 3 of 3 times, so it did not fail; "passed" needs the confirmation.
      expect(e.checks).toMatchObject([
        { command: 'node test.js', kind: 'other', result: 'unknown', why: 'no-result' },
      ]);
      expect(e.measure).toMatchObject({ verdict: 'not confirmed' });
      expect(e.measure!.line).toContain('the second opinion says it misses the goal');
      expect(e.opinion).toMatchObject({
        verdict: 'fail',
        reasons: ['It only covers the numbers the test uses.', 'div is missing.'],
      });
      // It disagreed, but it was asked: that is no gap.
      expect(e.gaps).toEqual([{ kind: 'not-repeated' }]);

      // The same run, as if the acceptance command had failed once at the end: a failed check.
      const flaky: ConfirmationView = {
        ...final.confirmation!,
        effect: 2,
        line: 'The acceptance command passed 2 of 3 times: flaky.',
      };
      const input = inputOf(run, { repo: null, detected: NO_CHECKS });
      const failed = buildRunEvidence({ ...input, task: { ...input.task, confirmation: flaky } });
      expect(failed.checks).toMatchObject([{ result: 'failed', why: null }]);
      // A second opinion whose call failed said nothing: that is a gap again.
      const round = { ...input.task.opinion!.at(-1)!, verdict: 'error' as const };
      // A check that passes or fails: "expected 2, measured 1" would say nothing.
      const { spec } = input.task;
      const metric = { ...spec!.metric!, parse: { kind: 'exit-code' as const } };
      const row = { change: 'halve x', expected: 2, measured: 1, result: 'kept' as const };
      const task = { ...input.task, spec: { ...spec!, metric } };
      const yesNo = buildRunEvidence({ ...input, task, tried: [row as never] });
      expect(yesNo.tried).toEqual([{ ...row, expected: null, measured: null }]);
      const silent = buildRunEvidence({ ...input, task: { ...input.task, opinion: [round] } });
      expect(silent.opinion).toMatchObject({ verdict: 'error' });
      expect(silent.gaps).toContainEqual({ kind: 'no-opinion' });
      run.db.close();
    } finally {
      await run.dir.cleanup();
    }
  }, 60_000);
});

describe('buildRunEvidence, from a stored run', () => {
  /** A finished run without running one: the record a confirmed run leaves. */
  async function stored() {
    const run = await optimizeRun('experiments: 1   agents: 1');
    const base = git(run.repo, 'rev-parse', 'HEAD');
    writeFileSync(join(run.repo, 'a.json'), '{"x": 50}\n');
    git(run.repo, 'commit', '-qam', 'halve x');
    const best = git(run.repo, 'rev-parse', 'HEAD');
    const confirmation: ConfirmationView = {
      pairs: [
        [200, 150],
        [202, 151],
        [198, 149],
      ],
      effect: 50,
      relative: 25,
      ci: [47.5, 52.5],
      verdict: 'confirmed',
      note: null,
      line: '200 → 150 (-25% ± 1.2%, 95% CI, 3 pairs): confirmed',
      commit: best,
      baseCommit: base,
    };
    run.store.update(run.task.id, {
      state: 'done',
      branch: 'ann/faster-score',
      baseCommit: base,
      bestCommit: best,
      baseline: 199,
      best: 148,
      calibration: {
        commit: base,
        runs: [199, 200, 198],
        mean: 199,
        sd: 1,
        runMs: 40,
        repeat: 1,
        threshold: 0,
        applied: true,
      },
      confirmation,
      ended: NOW - 60_000,
    });
    const task = () => run.store.get(run.task.id)!;
    const build = (change: Partial<TaskRecord>, more: Partial<RunEvidenceInput> = {}) =>
      buildRunEvidence(inputOf(run, { ...more, task: { ...task(), ...change } }));
    return { ...run, base, best, confirmation, build };
  }

  it('reads each verdict of the end check as the result it proves', async () => {
    const run = await stored();
    try {
      const { confirmation: c, build } = run;
      const result = (change: Partial<TaskRecord>) => {
        const e = build(change);
        expect(evidenceProblem(e)).toBeNull();
        return [e.checks[0]!.result, e.checks[0]!.why, e.measure!.verdict];
      };
      expect(result({})).toEqual(['passed', null, 'confirmed']);
      expect(result({ confirmation: { ...c, verdict: 'worse' } })).toEqual([
        'failed',
        null,
        'worse',
      ]);
      expect(result({ confirmation: { ...c, verdict: 'not confirmed' } })).toEqual([
        'unknown',
        'no-result',
        'not confirmed',
      ]);
      expect(result({ confirmation: { ...c, verdict: 'incomplete', pairs: [] } })).toEqual([
        'unknown',
        'no-result',
        'incomplete',
      ]);
      expect(result({ confirmation: { ...c, verdict: 'skipped' } })).toEqual([
        'unknown',
        'no-result',
        null,
      ]);
      // A run that was stopped before its end check.
      expect(result({ confirmation: null })).toEqual(['unknown', 'no-result', null]);
      // A confirmation of other code proves nothing about this result.
      expect(result({ confirmation: { ...c, commit: run.base } })).toEqual([
        'unknown',
        'no-result',
        null,
      ]);
      // One from before 0.33 names no commit: it was always the result's.
      const { commit: _commit, baseCommit: _base, ...old } = c;
      expect(result({ confirmation: old })).toEqual(['passed', null, 'confirmed']);
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });

  it('takes its numbers from the pairs at the end, else from the run', async () => {
    const run = await stored();
    try {
      const { confirmation: c, build } = run;
      // 200 and 150 are the means of the three pairs, not the run's own 199 and 148.
      expect(build({}).measure).toEqual({
        metric: 'score',
        direction: 'minimize',
        baseline: 200,
        best: 150,
        pairs: 3,
        // No noise measured during the run: the spread of the first measurements.
        noise: 1,
        verdict: 'confirmed',
        // As the report words it, from the pairs.
        line: 'score 50 lower (better, 25%; 95% interval 47.5 to 52.5 lower; 3 paired runs): confirmed.',
      });
      expect(build({ confirmation: { ...c, verdict: 'incomplete', pairs: [] } }).measure).toEqual(
        expect.objectContaining({ baseline: 199, best: 148, pairs: 0, verdict: 'incomplete' }),
      );
      const noise = { sd: 2, df: 4, runs: 6, versions: 2, calibrationSd: 1, used: 2 };
      expect(build({ noise }).measure!.noise).toBe(2);
      expect(build({ calibration: null, confirmation: null }).measure).toEqual({
        metric: 'score',
        direction: 'minimize',
        baseline: 199,
        best: 148,
        pairs: 0,
        noise: null,
        verdict: null,
        line: null,
      });
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });

  it("names the check without MyPi's own helper, and knows it as the repository's", async () => {
    const run = await stored();
    try {
      const spec = run.store.get(run.task.id)!.spec!;
      const withCommand = (command: string, detected: Detected | null = CHECKS) =>
        run.build({ spec: { ...spec, metric: { ...spec.metric, command } } }, { detected });
      // "Make the tests faster": the tests ran, so they are no gap; lint and coverage are.
      const timed = withCommand('node .mypi/research/test-time/time.mjs -- npm test');
      expect(timed.checks[0]).toMatchObject({ command: 'npm test', kind: 'test' });
      expect(timed.gaps.filter((g) => g.kind === 'check-not-run')).toEqual([
        { kind: 'check-not-run', check: 'lint', command: LINT },
        { kind: 'check-not-run', check: 'coverage', command: 'npm run coverage' },
      ]);
      // "Raise test coverage" runs the tests too: neither is a gap.
      const covered = withCommand('node .mypi/research/coverage/coverage.mjs -- npm run coverage');
      expect(covered.checks[0]).toMatchObject({ command: 'npm run coverage', kind: 'coverage' });
      expect(covered.gaps.filter((g) => g.kind === 'check-not-run')).toEqual([
        { kind: 'check-not-run', check: 'lint', command: LINT },
      ]);
      // "Fix lint problems" does not run the tests.
      const linted = withCommand(`node .mypi/research/lint/count.mjs -- ${LINT}`);
      expect(linted.checks[0]).toMatchObject({ command: LINT, kind: 'lint' });
      expect(linted.gaps.filter((g) => g.kind === 'check-not-run')).toEqual([
        { kind: 'check-not-run', check: 'test', command: 'npm test' },
        { kind: 'check-not-run', check: 'coverage', command: 'npm run coverage' },
      ]);
      // A well-known runner needs no knowledge of the repository; anything else is "other".
      expect(withCommand('cargo bench', null).checks[0]).toMatchObject({ kind: 'bench' });
      expect(withCommand('node scripts/measure.mjs', null).checks[0]).toMatchObject({
        command: 'node scripts/measure.mjs',
        kind: 'other',
      });
      expect(withCommand('cargo bench', null).gaps).toEqual([
        { kind: 'no-opinion' },
        { kind: 'not-repeated' },
        { kind: 'no-test-change' },
      ]);
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });

  it('a request’s own test is none of the project’s; its tests count when each change had to pass them', async () => {
    const run = await stored();
    try {
      const name = 'request-1a2b3c';
      const command = `node --test .mypi/research/${name}/state.test.js`;
      const spec = run.task.spec!;
      const gaps = (check: string | null, request: string | null = 'th_1') =>
        run
          .build({
            name,
            kind: 'build',
            request,
            spec: { ...spec, check, metric: { ...spec.metric, command } },
          })
          .gaps.flatMap((g) => (g.kind === 'check-not-run' ? [g.check] : []));
      expect(gaps(null)).toEqual(['test', 'lint', 'coverage']);
      expect(gaps('npm test')).toEqual(['lint', 'coverage']);
      // A run of your own is as it was.
      expect(gaps(null, null)).toEqual(['lint', 'coverage']);
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });
  it('reads the changed files from git, and a changed test file closes that gap', async () => {
    const run = await stored();
    try {
      // The result also adds a test with a space in its name and deletes a file.
      git(run.repo, 'rm', '-q', 'b.json');
      writeFileSync(join(run.repo, 'score check.test.js'), "require('./metric.js');\n");
      git(run.repo, 'add', '-A');
      git(run.repo, 'commit', '-qm', 'a test, and b is gone');
      const best = git(run.repo, 'rev-parse', 'HEAD');
      run.store.update(run.task.id, {
        bestCommit: best,
        confirmation: { ...run.confirmation, commit: best },
      });
      const e = await run.evidence(NO_CHECKS);
      expect(evidenceProblem(e)).toBeNull();
      const id = (path: string) => git(run.repo, 'rev-parse', `${best}:${path}`);
      expect(e.covers).toEqual({
        commit: best,
        files: [
          { path: 'a.json', id: id('a.json') },
          // Deleted: no content.
          { path: 'b.json', id: '' },
          { path: 'score check.test.js', id: id('score check.test.js') },
        ],
        total: 3,
      });
      expect(e.branch).toBe('ann/faster-score');
      expect(e.checks).toMatchObject([{ result: 'passed' }]);
      expect(e.gaps).toEqual([{ kind: 'no-opinion' }, { kind: 'not-repeated' }]);
      // A result whose commit git no longer has cannot be read: that is said, not papered over.
      run.store.update(run.task.id, { bestCommit: 'f'.repeat(40) });
      await expect(run.evidence(NO_CHECKS)).rejects.toThrow(
        /^MyPi could not read the changes of run "speed" from git: git diff failed/,
      );
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });

  it('fits a large run into the limits, and still counts all of it', async () => {
    const run = await stored();
    try {
      const files: EvidenceFile[] = Array.from({ length: 450 }, (_, n) => ({
        path: `src/modules/billing/invoices/file-${String(n).padStart(3, '0')}.ts`,
        id: n.toString(16).padStart(40, '0'),
      }));
      const tried = Array.from({ length: 30 }, (_, n) => ({
        ...runTriedRow(n),
        result: n === 17 ? ('kept' as const) : ('discarded' as const),
      }));
      const e = run.build({ goal: 'Lower the score. '.repeat(100) }, { files, tried });
      expect(evidenceProblem(e)).toBeNull();
      expect(JSON.stringify(e).length).toBeLessThanOrEqual(EVIDENCE_LIMITS.record);
      // The list is cut; the count is not, so a cut list never reads as the whole change.
      expect(e.covers.total).toBe(450);
      expect(e.covers.files.length).toBeLessThan(450);
      expect(e.covers.files.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.files);
      expect(e.covers.commit).toBe(run.best);
      expect(e.tried.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.tried);
      expect(e.tried[0]).toMatchObject({ change: 'attempt 17', result: 'kept' });
      expect(e.goal!.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.goal);
      expect(e.checks).toHaveLength(1);
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });

  it('leaves out what must not leave the computer', async () => {
    const run = await stored();
    try {
      const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
      const spec = run.store.get(run.task.id)!.spec!;
      const e = run.build(
        {
          goal: `Lower the score of /home/ann/work/api with ${token}`,
          spec: { ...spec, metric: { ...spec.metric, command: `TOKEN=${token} node metric.js` } },
        },
        {
          tried: [
            { ...runTriedRow(1), change: 'read the fixtures from /home/ann/work/api/fixtures' },
            { ...runTriedRow(2), change: `call the service with ${token}` },
          ],
          who: { person: 'Ann', agent: 'claude-code', model: 'claude-code/default' },
        },
      );
      expect(evidenceProblem(e)).toBeNull();
      expect(JSON.stringify(e)).not.toContain(token);
      expect(JSON.stringify(e)).not.toContain('/home/ann');
      // A goal with a secret is left out whole; a home folder is shortened.
      expect(e.goal).toBeNull();
      expect(e.tried).toEqual([
        expect.objectContaining({ change: 'read the fixtures from ~/work/api/fixtures' }),
      ]);
      // The check's command held the token: the check is left out, never shown as passed.
      expect(e.checks).toEqual([]);
      expect(e.who).toEqual({ person: 'Ann', agent: 'claude-code', model: 'claude-code/default' });
    } finally {
      run.db.close();
      await run.dir.cleanup();
    }
  });
});

/** A row of the record of what was tried, as `runTried` gives it. */
function runTriedRow(n: number) {
  return {
    id: n + 1,
    project: 'git:1',
    task: 'lanes-1',
    n,
    runName: 'speed',
    metric: 'score',
    direction: 'minimize' as const,
    cause: null,
    change: `attempt ${n}`,
    expected: 150 - n,
    measured: 160 + n,
    base: 200,
    noise: 1,
    runs: 1,
    result: 'discarded' as const,
    gain: -n,
    agent: 'pi',
    model: null,
    at: NOW - n * 1000,
    origin: '',
  };
}

describe('evidenceGaps', () => {
  const check = (command: string, kind: EvidenceCheck['kind'], more: Partial<EvidenceCheck> = {}) =>
    ({
      command,
      kind,
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: NOW,
      ...more,
    }) satisfies EvidenceCheck;
  const repo = [
    { kind: 'test' as const, command: 'pnpm test' },
    { kind: 'lint' as const, command: 'pnpm lint' },
    { kind: 'coverage' as const, command: 'pnpm run coverage' },
  ];
  const AGREED = { model: 'codex/default', verdict: 'pass' as const, reasons: [], commit: null };
  const gaps = (checks: EvidenceCheck[], paths = ['src/a.ts', 'tests/a.test.ts']) =>
    evidenceGaps({
      checks,
      repo,
      opinion: AGREED,
      repeats: [
        { by: 'Chen', at: NOW, base: 412, head: 338, noise: 6, verdict: 'confirmed' as const },
      ],
      paths,
    });
  const TEST_GAP = { kind: 'check-not-run', check: 'test', command: 'pnpm test' };
  const LINT_GAP = { kind: 'check-not-run', check: 'lint', command: 'pnpm lint' };
  const COVERAGE_GAP = { kind: 'check-not-run', check: 'coverage', command: 'pnpm run coverage' };

  it("lists the repository's checks that did not run on this code", () => {
    expect(gaps([])).toEqual([TEST_GAP, LINT_GAP, COVERAGE_GAP]);
    // A check of the same kind covers it, whatever its command.
    expect(gaps([check('npx vitest run', 'test')])).toEqual([LINT_GAP, COVERAGE_GAP]);
    expect(gaps([check('pnpm lint', 'lint'), check('pnpm check', 'other')])).toEqual([
      TEST_GAP,
      COVERAGE_GAP,
    ]);
    // A coverage run runs the tests, so it covers them too. A test run measures no coverage.
    expect(gaps([check('npx vitest run --coverage', 'coverage')])).toEqual([LINT_GAP]);
    expect(gaps([check('pnpm  test', 'test'), check('eslint .', 'lint')])).toEqual([COVERAGE_GAP]);
    // The same command covers it, whatever kind it was read as.
    expect(
      gaps([
        check('pnpm  test', 'test'),
        check('eslint .', 'lint'),
        check('pnpm run coverage', 'other'),
      ]),
    ).toEqual([]);
    // A failed check ran: the gap is closed, and the failure is the check's own line.
    expect(gaps([check('pnpm test', 'test', { result: 'failed' })])).toEqual([
      LINT_GAP,
      COVERAGE_GAP,
    ]);
  });

  it('keeps a gap whose check has no command a person would type', () => {
    const of = (checks: EvidenceCheck[]) =>
      evidenceGaps({
        checks,
        repo: [{ kind: 'lint', command: '' }],
        opinion: AGREED,
        repeats: [{ by: 'Chen', at: NOW, base: 1, head: 1, noise: 0, verdict: 'passed' }],
        paths: [],
      });
    expect(of([check('pnpm test', 'test')])).toEqual([
      { kind: 'check-not-run', check: 'lint', command: '' },
    ]);
    expect(of([check('npx eslint .', 'lint')])).toEqual([]);
  });

  it('does not count a check before the last edit, a refused one or one with no result', () => {
    const stale = check('pnpm test', 'test', { afterLastEdit: false });
    const refused = check('pnpm test', 'test', { result: 'unknown', why: 'refused' });
    const lost = check('pnpm lint', 'lint', { result: 'unknown', why: 'no-result' });
    expect(ranOnCode([stale, refused, lost])).toEqual([]);
    expect(gaps([stale, refused, lost])).toEqual([TEST_GAP, LINT_GAP, COVERAGE_GAP]);
    // Unless the caller knows they ran, as a run knows of its own check.
    expect(
      evidenceGaps({ checks: [lost], ran: [lost], repo, opinion: AGREED, repeats: [], paths: [] }),
    ).toEqual([TEST_GAP, COVERAGE_GAP, { kind: 'not-repeated' }]);
  });

  it('says so when the shell hid a result: the check ran, and nobody knows how it ended', () => {
    const hidden = check('pnpm test | tail -20', 'test', { result: 'unknown', why: 'hidden' });
    expect(ranOnCode([hidden])).toEqual([hidden]);
    expect(
      gaps([
        hidden,
        hidden,
        check('pnpm lint || true', 'lint', { result: 'unknown', why: 'hidden' }),
      ]),
    ).toEqual([
      COVERAGE_GAP,
      { kind: 'result-hidden', command: 'pnpm test | tail -20' },
      { kind: 'result-hidden', command: 'pnpm lint || true' },
    ]);
  });

  it('adds no opinion, no repeat and no test change, each when it is so', () => {
    const all = [
      check('pnpm test', 'test'),
      check('pnpm lint', 'lint'),
      check('pnpm run coverage', 'coverage'),
    ];
    const of = (more: Partial<Parameters<typeof evidenceGaps>[0]>) =>
      evidenceGaps({ checks: all, repo, opinion: AGREED, repeats: [], paths: [], ...more });
    expect(of({})).toEqual([{ kind: 'not-repeated' }]);
    expect(of({ opinion: null })).toEqual([{ kind: 'no-opinion' }, { kind: 'not-repeated' }]);
    expect(of({ opinion: { ...AGREED, verdict: 'error' } })).toEqual([
      { kind: 'no-opinion' },
      { kind: 'not-repeated' },
    ]);
    // An opinion that disagrees, or one the person overruled, was still given.
    expect(of({ opinion: { ...AGREED, verdict: 'fail' } })).toEqual([{ kind: 'not-repeated' }]);
    expect(of({ opinion: { ...AGREED, verdict: 'kept' } })).toEqual([{ kind: 'not-repeated' }]);
    expect(of({ paths: ['src/a.ts', 'docs/tests.md'] })).toEqual([
      { kind: 'not-repeated' },
      { kind: 'no-test-change' },
    ]);
    for (const path of [
      'tests/unit/a.ts',
      'test/a.js',
      'src/a.test.ts',
      'src/a.spec.tsx',
      'pkg/a_test.go',
      'app/test_views.py',
      'src/__tests__/a.js',
      'spec/models/user_spec.rb',
    ])
      expect(of({ paths: ['src/a.ts', path] })).toEqual([{ kind: 'not-repeated' }]);
  });
});
