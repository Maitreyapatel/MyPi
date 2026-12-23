// A second opinion (0.31): a Build run's checker reads each kept change that makes acceptance
// pass, against the goal. A stand-in answers here; no model is called. Its rounds decide whether
// the run goes on and whether its result is called confirmed, and their cost counts.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  Board,
  buildConfirmation,
  createPlanner,
  Ideas,
  Inbox,
  OPINION_DISAGREES,
  opinionSentence,
  parseSpec,
  runCoordinator,
  TaskStore,
  type OpinionAnswer,
  type OpinionInput,
  type Spent,
} from '@mypi/research';
import type { Autonomy, OpinionRound } from '@mypi/shared';
import { fakeAgent, setup, waitFor, type Step } from '../helpers/research.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

const BUILD = `# Goal
Give lib.js the four arithmetic functions.

# Acceptance
command: node test.js
parse: regex:(\\d+) passed

# Scope
editable: lib.js
read-only: test.js

# Budget
experiments: 6
`;
/** Acceptance passes from two functions on; each one more raises the score, so it is kept. */
const TEST = `const lib = require('./lib.js');
let passed = 0;
const check = (f) => { try { if (f()) passed++; } catch {} };
check(() => lib.add(1, 2) === 3);
check(() => lib.mul(2, 3) === 6);
check(() => lib.sub(5, 2) === 3);
check(() => lib.div(6, 3) === 2);
console.log(passed + ' passed');
process.exit(passed >= 2 ? 0 : 1);
`;
const ADD = 'add: (a, b) => a + b';
const lib = (...fns: string[]) => `module.exports = { ${fns.join(', ')} };\n`;
const MUL = 'mul: (a, b) => a * b';
const SUB = 'sub: (a, b) => a - b';
const DIV = 'div: (a, b) => a / b';
/** Experiment n's agent: one more function each time, so each change is kept and passes. */
const steps = (more: Record<number, Partial<Step>> = {}): Record<number, Step> => ({
  1: { files: { 'lib.js': lib(ADD, MUL) }, submit: 'add mul', ...more[1] },
  2: { files: { 'lib.js': lib(ADD, MUL, SUB) }, submit: 'add sub', ...more[2] },
  3: { files: { 'lib.js': lib(ADD, MUL, SUB, DIV) }, submit: 'add div', ...more[3] },
});
const SPENT = { input: 120, output: 30, cost: 0.5 };
/** A stand-in checker: says each answer in turn (the last one again), and reports its cost. */
function checker(answers: (OpinionAnswer | Error)[]) {
  const seen: OpinionInput[] = [];
  const call = async (input: OpinionInput, spent: Spent) => {
    seen.push(input);
    spent(SPENT, 'stand-in/checker');
    const answer = answers[Math.min(seen.length, answers.length) - 1]!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { call, seen };
}
const PASS: OpinionAnswer = { verdict: 'pass', reasons: [] };
const MISSES: OpinionAnswer = {
  verdict: 'fail',
  reasons: ['It only covers the numbers the test uses.', 'div is missing.'],
};
/** A Build run in a fresh repository, with a checker unless `checker: null`. */
async function buildRun(
  options: {
    autonomy?: Autonomy;
    checker?: string | null;
    lib?: string;
    rounds?: OpinionRound[];
    /** Another spec and acceptance test (a pass-or-fail one). */
    spec?: string;
    test?: string;
  } = {},
) {
  const dir = await tempDir('mypi-opinion-');
  const repo = await gitRepo(join(dir.path, 'toy'), {
    'test.js': options.test ?? TEST,
    'lib.js': options.lib ?? lib(ADD),
  });
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const store = new TaskStore(db);
  const board = new Board(db);
  const inbox = new Inbox(db);
  const ideas = new Ideas(db);
  const task = store.create({
    id: 'build-1',
    name: 'arith',
    project: null,
    repo,
    specPath: '.mypi/research/arith.md',
    specHash: 'h',
    spec: parseSpec(options.spec ?? BUILD, join(repo, '.mypi/research/arith.md')),
    kind: 'build',
    isolation: 'worktree',
    direction: 'maximize',
    autonomy: options.autonomy ?? 'auto',
    checker: options.checker === undefined ? 'stand-in/checker' : options.checker,
  });
  for (const round of options.rounds ?? []) store.addOpinion(task.id, round);
  const deps = {
    artifacts: join(dir.path, 'research'),
    worktrees: join(dir.path, 'worktrees'),
    agentDir: join(dir.path, 'agent'),
    model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
    protect: [],
    tickMs: 30,
    store,
    board,
    plan: createPlanner({ store, board, inbox, ideas }),
  };
  const report = () => readFileSync(join(dir.path, 'research', task.id, 'report.md'), 'utf8');
  return { dir, db, store, board, inbox, ideas, task, deps, report };
}

describe('a Build run with a second opinion', () => {
  it('agrees: the run stops on the pass, confirmed, and the checker read the goal, the output and the diff', async () => {
    const { dir, db, store, board, task, deps, report } = await buildRun();
    try {
      const check = checker([PASS]);
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: check.call,
        agent: fakeAgent(steps(), new Map()),
      });
      expect(store.experiments(task.id).map((e) => [e.status, e.note])).toEqual([
        ['kept', 'acceptance passes'],
      ]);
      expect(final).toMatchObject({
        state: 'done',
        stopReason: 'the acceptance command passes',
        // The end check names the commit it ran on (0.33); a Build measures no base.
        confirmation: { verdict: 'confirmed', commit: final.bestCommit, baseCommit: null },
      });
      expect(final.bestCommit).toMatch(/^[0-9a-f]{40}$/);
      expect(final.opinion).toEqual([
        expect.objectContaining({
          experiment: 1,
          commit: final.bestCommit,
          verdict: 'pass',
          model: 'stand-in/checker',
        }),
      ]);
      const [input] = check.seen;
      expect(input!.goal).toBe('Give lib.js the four arithmetic functions.');
      expect(input!.acceptance).toBe('node test.js');
      expect(input!.output).toContain('2 passed');
      expect(input!.diff).toContain('mul: (a, b) => a * b');
      // Its call counts in the run's cost, on a board row of role critic.
      expect(final.cost).toBeCloseTo(0.5);
      expect(board.agents(task.id).filter((a) => a.role === 'critic')).toEqual([
        expect.objectContaining({ model: 'stand-in/checker', tokensIn: 120, tokensOut: 30 }),
      ]);
      expect(report()).toContain(
        '**Checked again:** The acceptance command passed 3 of 3 times: confirmed. Second opinion (stand-in/checker): agrees.',
      );
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  for (const autonomy of ['auto', 'full'] as const)
    it(`disagrees in ${autonomy === 'auto' ? 'Auto' : 'Full auto'}: the change stays kept, a fix goes first in line, and the run goes on`, async () => {
      const { dir, db, store, inbox, ideas, task, deps } = await buildRun({ autonomy });
      try {
        const final = await runCoordinator(task.id, {
          ...deps,
          secondOpinion: checker([MISSES, PASS]).call,
          agent: fakeAgent(
            steps({ 2: { until: () => ideas.list(task.id).length > 0 } }),
            new Map(),
          ),
        });
        expect(store.experiments(task.id).map((e) => [e.status, e.note])).toEqual([
          ['kept', OPINION_DISAGREES],
          ['kept', 'acceptance passes'],
        ]);
        expect(ideas.list(task.id)).toEqual([
          expect.objectContaining({
            title:
              'Fix what the second opinion found: It only covers the numbers the test uses. div is missing.',
            priority: 1,
          }),
        ]);
        expect(ideas.list(task.id)[0]!.brief).toContain('not only what the test checks');
        // Nothing waits for you in these modes.
        expect(inbox.list({ task: task.id }).filter((q) => q.kind === 'opinion')).toEqual([]);
        expect(final.opinion!.map((r) => [r.experiment, r.verdict])).toEqual([
          [1, 'fail'],
          [2, 'pass'],
        ]);
        expect(final).toMatchObject({ confirmation: { verdict: 'confirmed' } });
        expect(final.cost).toBeCloseTo(1);
        db.close();
      } finally {
        await dir.cleanup();
      }
    }, 60_000);

  it('disagrees in Ask: the run waits for your word, and "Keep it" ends it as a pass would', async () => {
    const { dir, db, store, inbox, task, deps, report } = await buildRun({ autonomy: 'ask' });
    try {
      const running = runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([MISSES]).call,
        agent: fakeAgent(steps(), new Map()),
      });
      const open = () =>
        inbox.list({ task: task.id, status: 'open' }).find((q) => q.kind === 'opinion');
      await waitFor(() => Boolean(open()));
      const question = open()!;
      expect(question).toMatchObject({
        options: ['Keep working', 'Keep it'],
        defaultAnswer: 'Keep working',
        blocking: true,
        deadline: null,
      });
      expect(question.text).toMatch(/^The second opinion says this misses the goal\./);
      expect(question.text).toContain('It only covers the numbers the test uses. div is missing.');
      // No new attempt starts while it waits.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(store.experiments(task.id)).toHaveLength(1);
      inbox.answer(question.id, 'Keep it', 'owner', 'test');
      const final = await running;
      expect(store.experiments(task.id)).toHaveLength(1);
      expect(final.opinion!.map((r) => r.verdict)).toEqual(['fail', 'kept']);
      expect(final).toMatchObject({
        stopReason: 'the acceptance command passes',
        confirmation: { verdict: 'confirmed' },
      });
      expect(report()).toContain(
        'Second opinion (stand-in/checker): kept by you over its objection.',
      );
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('disagrees in Ask: "Keep working" queues the fix and the run goes on', async () => {
    const { dir, db, store, inbox, ideas, task, deps } = await buildRun({ autonomy: 'ask' });
    try {
      const running = runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([MISSES, PASS]).call,
        agent: fakeAgent(steps(), new Map()),
      });
      const open = () =>
        inbox.list({ task: task.id, status: 'open' }).find((q) => q.kind === 'opinion');
      await waitFor(() => Boolean(open()));
      expect(ideas.list(task.id)).toEqual([]);
      inbox.answer(open()!.id, 'Keep working', 'owner', 'test');
      const final = await running;
      expect(ideas.list(task.id)[0]).toMatchObject({ priority: 1 });
      expect(ideas.list(task.id)[0]!.title).toMatch(/^Fix what the second opinion found: /);
      expect(store.experiments(task.id).map((e) => e.note)).toEqual([
        OPINION_DISAGREES,
        'acceptance passes',
      ]);
      expect(final.opinion!.map((r) => r.verdict)).toEqual(['fail', 'pass']);
      expect(final.confirmation?.verdict).toBe('confirmed');
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('pass-or-fail acceptance: the fix after a disagreement is kept though it gains nothing', async () => {
    // The test checks add only; the goal asks for all four. A shortcut passes it, and so does the
    // fix: with exit-code scoring both score 1, so only the disagreement lets the fix be kept.
    const spec = BUILD.replace('parse: regex:(\\d+) passed\n', '');
    const test = `const lib = require('./lib.js');
process.exit(lib.add(1, 2) === 3 ? 0 : 1);
`;
    const { dir, db, store, task, deps } = await buildRun({ spec, test, lib: lib('add: () => 0') });
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([MISSES, PASS]).call,
        agent: fakeAgent(
          {
            1: {
              files: { 'lib.js': lib('add: (a, b) => (a === 1 && b === 2 ? 3 : 0)') },
              submit: 'shortcut',
            },
            2: { files: { 'lib.js': lib(ADD, MUL, SUB, DIV) }, submit: 'all four' },
          },
          new Map(),
        ),
      });
      expect(store.experiments(task.id).map((e) => [e.status, e.note])).toEqual([
        ['kept', OPINION_DISAGREES],
        ['kept', 'acceptance passes'],
      ]);
      expect(final.opinion!.map((r) => r.verdict)).toEqual(['fail', 'pass']);
      expect(final.confirmation?.verdict).toBe('confirmed');
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('without a disagreement, a pass-or-fail Build keeps nothing that gains nothing', async () => {
    const spec = BUILD.replace('parse: regex:(\\d+) passed\n', '');
    const test = `const lib = require('./lib.js');
process.exit(lib.add(1, 2) === 3 ? 0 : 1);
`;
    const { dir, db, store, task, deps } = await buildRun({ spec, test, lib: lib('add: () => 0') });
    try {
      await runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([PASS]).call,
        agent: fakeAgent(
          {
            1: { files: { 'lib.js': lib(ADD) }, submit: 'add' },
            2: { files: { 'lib.js': lib(ADD, MUL) }, submit: 'mul' },
          },
          new Map(),
        ),
      });
      // It agreed with the first pass, so the run stopped there, as in 0.30.
      expect(store.experiments(task.id).map((e) => e.status)).toEqual(['kept']);
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('three disagreements end the run, not confirmed, with the reason', async () => {
    const { dir, db, store, ideas, task, deps, report } = await buildRun();
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([MISSES]).call,
        agent: fakeAgent(steps(), new Map()),
      });
      expect(store.experiments(task.id).map((e) => e.note)).toEqual([
        OPINION_DISAGREES,
        OPINION_DISAGREES,
        OPINION_DISAGREES,
      ]);
      expect(final.opinion!.map((r) => r.verdict)).toEqual(['fail', 'fail', 'fail']);
      expect(final.stopReason).toBe(
        'acceptance passes, but the second opinion says it misses the goal: It only covers the numbers the test uses',
      );
      expect(final.confirmation).toMatchObject({
        verdict: 'not confirmed',
        line: 'Acceptance passes, but the second opinion says it misses the goal: It only covers the numbers the test uses.',
      });
      // The fix went back to the front of the line after the second round, not after the third.
      expect(ideas.list(task.id)).toHaveLength(1);
      expect(report()).toContain(
        'Second opinion (stand-in/checker): disagrees: It only covers the numbers the test uses.',
      );
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('a checker call that fails is never agreement: the run stops, not confirmed, and says so', async () => {
    const { dir, db, store, task, deps, report } = await buildRun();
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([new Error('the call timed out')]).call,
        agent: fakeAgent(steps(), new Map()),
      });
      expect(store.experiments(task.id).map((e) => e.note)).toEqual(['acceptance passes']);
      // The end check asks once more; that fails too.
      expect(final.opinion).toEqual([
        expect.objectContaining({
          experiment: 1,
          verdict: 'error',
          reasons: ['the call timed out'],
        }),
        expect.objectContaining({ experiment: null, verdict: 'error' }),
      ]);
      expect(final.confirmation).toMatchObject({
        verdict: 'not confirmed',
        line: 'The acceptance command passed 3 of 3 times, but the second opinion could not run: the call timed out.',
      });
      expect(report()).toContain('Second opinion (stand-in/checker): could not run.');
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('after a call that failed, only a later round that agrees confirms the result', async () => {
    const { dir, db, task, deps } = await buildRun();
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([new Error('the call timed out'), PASS]).call,
        agent: fakeAgent(steps(), new Map()),
      });
      expect(final.opinion!.map((r) => [r.experiment, r.verdict])).toEqual([
        [1, 'error'],
        [null, 'pass'],
      ]);
      expect(final.confirmation?.verdict).toBe('confirmed');
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('a coordinator that starts again keeps the rounds: a third disagreement ends the run', async () => {
    const earlier = (n: number): OpinionRound => ({
      at: Date.now() - 60_000,
      experiment: n,
      commit: null,
      verdict: 'fail',
      reasons: ['div is missing.'],
      model: 'stand-in/checker',
    });
    const { dir, db, store, task, deps } = await buildRun({ rounds: [earlier(1), earlier(2)] });
    try {
      // What an earlier coordinator wrote is read back from the memory.
      expect(store.get(task.id)!.opinion!.map((r) => r.verdict)).toEqual(['fail', 'fail']);
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: checker([MISSES]).call,
        agent: fakeAgent(steps(), new Map()),
      });
      expect(store.experiments(task.id)).toHaveLength(1);
      expect(final.opinion!.map((r) => r.verdict)).toEqual(['fail', 'fail', 'fail']);
      expect(final.confirmation?.verdict).toBe('not confirmed');
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('acceptance that passes from the start: the checker reads the result at the end', async () => {
    const { dir, db, store, task, deps } = await buildRun({ lib: lib(ADD, MUL) });
    try {
      const check = checker([MISSES]);
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: check.call,
        agent: fakeAgent(steps(), new Map()),
      });
      expect(final.stopReason).toBe('the acceptance command already passes');
      expect(store.experiments(task.id)).toEqual([]);
      expect(final.opinion).toEqual([
        expect.objectContaining({ experiment: null, commit: final.bestCommit, verdict: 'fail' }),
      ]);
      expect(final.confirmation?.verdict).toBe('not confirmed');
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);

  it('without a checker a Build run is as before: no round, and nothing is asked', async () => {
    const { dir, db, store, task, deps } = await buildRun({ checker: null });
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        secondOpinion: () => Promise.reject(new Error('a run without a checker asked one')),
        agent: fakeAgent(steps(), new Map()),
      });
      expect(store.experiments(task.id).map((e) => e.note)).toEqual(['acceptance passes']);
      expect(final.opinion).toEqual([]);
      expect(final.confirmation).toMatchObject({
        verdict: 'confirmed',
        line: 'The acceptance command passed 3 of 3 times: confirmed.',
        commit: final.bestCommit,
        baseCommit: null,
      });
      expect(final.cost).toBe(0);
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);
});

describe('the end check of a Build run', () => {
  const round = (verdict: OpinionRound['verdict'], reasons: string[] = []): OpinionRound => ({
    at: 1,
    experiment: 2,
    commit: 'abc',
    verdict,
    reasons,
    model: 'codex/default',
  });
  it('without a checker: 3 of 3 is confirmed, fewer is flaky', () => {
    expect(buildConfirmation(3)).toMatchObject({
      verdict: 'confirmed',
      line: 'The acceptance command passed 3 of 3 times: confirmed.',
    });
    expect(buildConfirmation(2)).toMatchObject({
      verdict: 'not confirmed',
      line: 'The acceptance command passed 2 of 3 times: flaky.',
    });
  });
  it('with a checker: confirmed needs 3 of 3 and its last word to agree, or you to keep it', () => {
    expect(buildConfirmation(3, round('pass')).verdict).toBe('confirmed');
    expect(buildConfirmation(3, round('kept', ['div is missing.'])).verdict).toBe('confirmed');
    expect(buildConfirmation(3, round('fail', ['div is missing.']))).toMatchObject({
      verdict: 'not confirmed',
      line: 'Acceptance passes, but the second opinion says it misses the goal: div is missing.',
    });
    expect(buildConfirmation(3, round('error', ['no model answers']))).toMatchObject({
      verdict: 'not confirmed',
      line: 'The acceptance command passed 3 of 3 times, but the second opinion could not run: no model answers.',
    });
    expect(buildConfirmation(3, null).verdict).toBe('not confirmed');
    // A flaky acceptance is not confirmed, whatever the checker said.
    expect(buildConfirmation(2, round('pass')).verdict).toBe('not confirmed');
  });
  it('a checker nobody asked for that cannot answer is no verdict; one that disagrees is', () => {
    const confirmed = {
      verdict: 'confirmed',
      line: 'The acceptance command passed 3 of 3 times: confirmed.',
    };
    expect(buildConfirmation(3, round('error', ['no model answers']), true)).toMatchObject(
      confirmed,
    );
    expect(buildConfirmation(3, null, true)).toMatchObject(confirmed);
    expect(buildConfirmation(3, round('fail', ['div is missing.']), true)).toMatchObject({
      verdict: 'not confirmed',
    });
    expect(buildConfirmation(2, round('error'), true).verdict).toBe('not confirmed');
  });
  it("the report's word on it, by the last round", () => {
    const said = (r: OpinionRound) => opinionSentence({ checker: 'codex/default', opinion: [r] });
    expect(said(round('pass'))).toBe('Second opinion (Codex): agrees.');
    expect(said(round('fail', ['div is missing.']))).toBe(
      'Second opinion (Codex): disagrees: div is missing.',
    );
    expect(said(round('kept'))).toBe('Second opinion (Codex): kept by you over its objection.');
    expect(said(round('error', ['timed out']))).toBe('Second opinion (Codex): could not run.');
    expect(opinionSentence({ checker: null, opinion: [round('pass')] })).toBeNull();
    expect(opinionSentence({ checker: 'pi', opinion: [] })).toBeNull();
  });
});

describe("the per-change critic's cost", () => {
  it('counts in the run, and each call shows on the board as a critic row', async () => {
    const { dir, db, store, board, task, deps } = await setup('experiments: 2   agents: 1');
    try {
      const final = await runCoordinator(task.id, {
        ...deps,
        critic: async (_input, spent) => {
          spent({ input: 40, output: 8, cost: 0.25 }, 'stand-in/critic');
          return null;
        },
        agent: fakeAgent(
          {
            1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'x 50' },
            2: { files: { 'a.json': '{"x": 20}\n' }, submit: 'x 20' },
          },
          new Map(),
        ),
      });
      const kept = store.experiments(task.id).filter((e) => e.status === 'kept');
      expect(kept).toHaveLength(2);
      const critics = board.agents(task.id).filter((a) => a.role === 'critic');
      expect(critics).toHaveLength(2);
      expect(critics.map((a) => [a.model, a.tokensIn, a.tokensOut])).toEqual([
        ['stand-in/critic', 40, 8],
        ['stand-in/critic', 40, 8],
      ]);
      expect(critics.map((a) => a.experiment).sort()).toEqual([1, 2]);
      expect(final.cost).toBeCloseTo(0.5);
      db.close();
    } finally {
      await dir.cleanup();
    }
  }, 60_000);
});
