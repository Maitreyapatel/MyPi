import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinator } from '@mypi/research';
import { fakeAgent, seen, setup } from '../helpers/research.js';

// 0.27: when an agent submits, before MyPi measures, it may say what holds the metric back
// (`cause`) and the metric value it expects (`expected`). MyPi stores both with the attempt, and
// what its keep rule then decided. They are for the person: no agent reads them.
const BUDGET = 'agents: 1   metric timeout: 30s';

test('an attempt stores what its agent said before the measurement, and the decision after it', async () => {
  const { dir, db, store, task, deps } = await setup(`experiments: 4   ${BUDGET}`);
  const prompts = new Map<number, string>();
  const long = 'x is twice what the metric needs. '.repeat(20);
  const agent = fakeAgent(
    {
      // The score is a.x + b.y, 200 at the start. Kept: 150, where 151.25 was expected.
      1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x', cause: long, expected: 151.25 },
      // Worse (170), and the agent said neither: as before 0.27.
      2: { files: { 'b.json': '{"y": 120}\n' }, submit: 'raise y' },
      // Nothing changed, so nothing is measured: what was said is stored, with no decision.
      3: { submit: 'leave it', cause: '  nothing left to tune \n', expected: 149.5 },
      // An empty cause and a number that is not one are dropped; the attempt still counts.
      4: {
        calls: [
          { tool: 'past_experiments', args: {} },
          { tool: 'past_experiments', args: { n: 1 } },
        ],
        files: { 'b.json': '{"y": 90}\n' },
        submit: 'lower y',
        cause: ' \n ',
        expected: Number.NaN,
      },
    },
    prompts,
  );
  try {
    const final = await runCoordinator(task.id, { ...deps, agent });
    const [first, second, third, fourth] = store.experiments(task.id);
    expect(final).toMatchObject({ state: 'done', baseline: 200, best: 140, kept: 2 });
    expect(first).toMatchObject({
      status: 'kept',
      metric: 150,
      delta: -50,
      // Trimmed, and cut at 300 characters.
      cause: long.trim().slice(0, 300),
      expected: 151.25,
      decision: { step: 'keep', gain: 50, bar: 0, delta: -50, runs: 1 },
    });
    // The runs of the best version it was compared with: the baseline's.
    expect(first!.decision!.baseRuns).toBe(final.calibration!.runs.length);
    expect(second).toMatchObject({
      status: 'discarded',
      metric: 170,
      delta: 20,
      cause: null,
      expected: null,
      decision: { step: 'discard', gain: -20, bar: 0, delta: 20, runs: 1, baseRuns: 1 },
    });
    expect(third).toMatchObject({
      status: 'discarded',
      note: 'no changes',
      metric: null,
      cause: 'nothing left to tune',
      expected: 149.5,
      decision: null,
    });
    expect(fourth).toMatchObject({
      status: 'kept',
      metric: 140,
      cause: null,
      expected: null,
      decision: { step: 'keep', gain: 10, delta: -10 },
    });
    // Stored as the columns of migration 19, the decision as JSON.
    const row = db
      .prepare('SELECT cause, expected, decision FROM experiments WHERE task = ? AND n = 2')
      .get(task.id) as { cause: null; expected: null; decision: string };
    expect(row).toMatchObject({ cause: null, expected: null });
    expect(JSON.parse(row.decision)).toEqual(second!.decision);

    // No later agent reads them: not in its prompt, not from `past_experiments`, not in results.tsv.
    const shown = [
      ...prompts.values(),
      ...(seen.get(4) ?? []),
      readFileSync(join(deps.artifacts, task.id, 'results.tsv'), 'utf8'),
    ].join('\n');
    expect(seen.get(4)!.join('\n')).toContain('#1 kept 150');
    expect(shown).toContain('halve x');
    for (const said of ['twice what the metric needs', 'nothing left to tune', '151.25', '149.5'])
      expect(shown, said).not.toContain(said);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

// b's change is worth 20 alone, and 50 once a's change is in.
const PAIR = `const a = require('./a.json'); const b = require('./b.json');
let score = a.x + b.y;
if (b.pair && a.x < 100) score -= 30;
console.log(JSON.stringify({ score }));
`;
test('a change kept on top of a newer best stores the decision of that second measurement', async () => {
  const { dir, db, store, task, deps } = await setup(
    'experiments: 2   agents: 2   metric timeout: 30s',
    'auto',
    '',
    PAIR,
  );
  const done = (n: number) =>
    store.experiments(task.id).some((e) => e.n === n && e.status !== 'running');
  const started = (n: number) => store.experiments(task.id).some((e) => e.n === n);
  const agent = fakeAgent(
    {
      1: { until: () => started(2), files: { 'a.json': '{"x": 60}\n' }, submit: 'x to 60' },
      // Built on the baseline (200), where it measures 180. #1 lands first, so it is measured
      // again on top of #1 (160), where it measures 110.
      2: {
        until: () => done(1),
        files: { 'b.json': '{"y": 80, "pair": true}\n' },
        submit: 'pair y',
        cause: 'y waits for x',
        expected: 180,
      },
    },
    new Map(),
  );
  try {
    const final = await runCoordinator(task.id, { ...deps, agent });
    const [first, second] = store.experiments(task.id);
    expect(final).toMatchObject({ state: 'done', baseline: 200, best: 110, kept: 2 });
    expect(first).toMatchObject({
      status: 'kept',
      metric: 160,
      decision: { step: 'keep', gain: 40, delta: -40 },
    });
    // Alone the rule saw a gain of 20 over the baseline's runs. What is stored is the decision
    // that put it on the branch: 110 against #1's one run of 160.
    expect(second).toMatchObject({
      status: 'kept',
      metric: 110,
      runs: [110],
      delta: -50,
      cause: 'y waits for x',
      expected: 180,
      decision: { step: 'keep', gain: 50, bar: 0, delta: -50, runs: 1, baseRuns: 1 },
    });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
