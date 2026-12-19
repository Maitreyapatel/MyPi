// The 56-case reliability scorecard the first real autoresearch run was measured on (34/56 at the
// start, 56/56 after five kept changes). Kept here as a regression test.
import { expect, test } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, measure, parseMetric, parseSpec, run } from '@mypi/research';
import { autoFocus, budgetReason, Mutex, Semaphore } from '../../packages/research/src/schedule.js';

const text = `# Goal
Reliability fixture.
# Metric
command: node metric.js
parse: json:score
direction: minimize
# Scope
editable: src/**
read-only: metric.js
network: off
# Budget
experiments: 4 hours: 1 plateau: 3 agents: 2 max agents: 2 metric slots: 1
`;
const spec = () => parseSpec(text);

// Missing/nonfinite output must not become a fabricated zero or a valid score.
for (const [label, output, parse, expected] of [
  ['nested JSON', 'log\n{"a":{"b":2.5}}', { kind: 'json', path: 'a.b' }, 2.5],
  ['pretty JSON', '{\n "score": 7\n}', { kind: 'json', path: 'score' }, 7],
  ['missing JSON field', '{"x":1}', { kind: 'json', path: 'score' }, null],
  ['null JSON field', '{"score":null}', { kind: 'json', path: 'score' }, null],
  ['string JSON field', '{"score":"0"}', { kind: 'json', path: 'score' }, null],
  ['overflow JSON field', '{"score":1e999}', { kind: 'json', path: 'score' }, null],
  ['last regex match', 'score=2 score=-1.5', { kind: 'regex', pattern: 'score=(-?[0-9.]+)' }, -1.5],
  ['missing regex match', 'no score', { kind: 'regex', pattern: 'score=(\\d+)' }, null],
  ['empty regex capture', 'score=', { kind: 'regex', pattern: 'score=(\\d*)' }, null],
  ['whitespace regex capture', 'score=   ', { kind: 'regex', pattern: 'score=(\\s+)' }, null],
  ['overflow regex', 'score=1e999', { kind: 'regex', pattern: 'score=(\\S+)' }, null],
  ['no last number', 'no result', { kind: 'last-number' }, null],
  ['scientific last number', 'loss -2.5e-3', { kind: 'last-number' }, -0.0025],
  ['leading decimal', 'loss .25', { kind: 'last-number' }, 0.25],
  ['negative leading decimal', 'loss -.25', { kind: 'last-number' }, -0.25],
] as const) {
  test(`parse: ${label}`, () => expect(parseMetric(output, parse)).toBe(expected));
}

for (const direction of ['minimize', 'maximize'] as const) {
  test(`decision: valid improvement ${direction}`, () => {
    const s = spec();
    s.metric.direction = direction;
    expect(decide(s, [10], [direction === 'minimize' ? 9 : 11]).keep).toBe(true);
  });
  test(`decision: ties rejected ${direction}`, () => {
    const s = spec();
    s.metric.direction = direction;
    expect(decide(s, [10], [10]).keep).toBe(false);
  });
  for (const [label, best, candidate, noise] of [
    ['empty best', [], [1], undefined],
    ['empty candidate', [1], [], undefined],
    ['NaN candidate', [10], [NaN], undefined],
    ['infinite best', [direction === 'minimize' ? Infinity : -Infinity], [1], undefined],
    ['infinite candidate', [10], [direction === 'minimize' ? -Infinity : Infinity], undefined],
    ['negative calibrated noise', [10], [direction === 'minimize' ? 9 : 11], -1],
  ] as const) {
    test(`decision: rejects ${label} ${direction}`, () => {
      const s = spec();
      s.metric.direction = direction;
      expect(decide(s, [...best], [...candidate], noise).keep).toBe(false);
    });
  }
}

test('decision: percent margin uses absolute negative baseline', () => {
  const s = spec();
  s.metric.minImprovement = { value: 10, percent: true };
  expect(decide(s, [-100], [-105]).keep).toBe(false);
  expect(decide(s, [-100], [-111]).keep).toBe(true);
});
test('decision: spread blocks noisy apparent gain', () => {
  const s = spec();
  s.metric.repeat = 2;
  expect(decide(s, [100, 90], [89, 95]).keep).toBe(false);
});

// Invalid settings must fail early instead of silently producing no-op commands or zero budgets.
for (const [label, input] of [
  ['empty metric command', text.replace('command: node metric.js', 'command:')],
  [
    'zero experiment timeout',
    text.replace('experiments: 4', 'experiment timeout: 0s experiments: 4'),
  ],
  ['zero metric timeout', text.replace('experiments: 4', 'metric timeout: 0ms experiments: 4')],
  [
    'sub-millisecond metric timeout',
    text.replace('experiments: 4', 'metric timeout: 0.1ms experiments: 4'),
  ],
  ['rounded-zero experiments', text.replace('experiments: 4', 'experiments: 0.1')],
  ['rounded-zero plateau', text.replace('plateau: 3', 'plateau: 0.1')],
  ['rounded-zero agents', text.replace('agents: 2 max', 'agents: 0.1 max')],
  ['rounded-zero metric slots', text.replace('metric slots: 1', 'metric slots: 0.1')],
  ['repeat zero', text.replace('direction: minimize', 'direction: minimize\nrepeat: 0')],
  [
    'negative minimum improvement',
    text.replace('direction: minimize', 'direction: minimize\nmin improvement: -1'),
  ],
] as const) {
  test(`spec: rejects ${label}`, () => expect(() => parseSpec(input)).toThrow());
}

test('budget: hours still stop when in-flight work fills remaining slots', () => {
  const s = spec();
  const task = { spec: s, activeMs: 3_600_001, cost: 0, maxHours: null, maxExperiments: null };
  expect(budgetReason(task as never, [], 4)).toMatch(/time limit/);
});
test('budget: cost still stops when in-flight work fills remaining slots', () => {
  const s = spec();
  s.budget.costUsd = 1;
  const task = { spec: s, activeMs: 0, cost: 2, maxHours: null, maxExperiments: null };
  expect(budgetReason(task as never, [], 4)).toMatch(/cost limit/);
});
test('budget: unfinished in-budget work is allowed', () => {
  const task = { spec: spec(), activeMs: 0, cost: 0, maxHours: null, maxExperiments: null };
  expect(budgetReason(task as never, [], 2)).toBeNull();
});

test('mutex: a failed job releases the next waiter', async () => {
  const mutex = new Mutex();
  const order: number[] = [];
  const first = mutex.run(async () => {
    order.push(1);
    throw new Error('fixture');
  });
  const second = mutex.run(async () => {
    order.push(2);
    return 2;
  });
  await expect(first).rejects.toThrow('fixture');
  expect(await second).toBe(2);
  expect(order).toEqual([1, 2]);
});
test('semaphore: a rejected job releases its slot', async () => {
  const sem = new Semaphore(1);
  const first = sem.run(async () => {
    throw new Error('fixture');
  });
  const second = sem.run(async () => 2);
  await expect(first).rejects.toThrow('fixture');
  expect(await second).toBe(2);
});

test('process: pre-aborted work never executes side effects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-cancel-'));
  const marker = join(dir, 'marker');
  try {
    const controller = new AbortController();
    controller.abort();
    await run(
      process.execPath,
      ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`],
      { signal: controller.signal, timeout: 2000 },
    );
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('process: timeout is nonzero and preserves partial output', async () => {
  const result = await run(
    process.execPath,
    ['-e', "console.log('started'); setInterval(() => {}, 1000)"],
    { timeout: 1000 },
  );
  expect(result.timedOut).toBe(true);
  expect(result.code).not.toBe(0);
  expect(result.stdout).toContain('started');
});
test('process: ordinary nonzero exits remain failures', async () => {
  const result = await run(process.execPath, ['-e', "console.error('bad'); process.exit(7)"]);
  expect(result.code).toBe(7);
  expect(result.timedOut).toBe(false);
  expect(result.stderr).toContain('bad');
});

const sandbox = (dir: string) => ({
  isolation: 'worktree' as const,
  worktree: dir,
  readOnly: [],
  data: [],
  network: false,
  cache: join(dir, 'cache'),
  protect: [],
});
for (const [label, command, ok, score] of [
  ['valid output', `node -e 'console.log(JSON.stringify({score: 3}))'`, true, 3],
  [
    'nonzero command with valid output',
    `node -e 'console.log(JSON.stringify({score: 0})); process.exit(7)'`,
    false,
    null,
  ],
  ['missing score', `node -e 'console.log("no score")'`, false, null],
  ['overflow score', `node -e 'console.log("{\\"score\\":1e999}")'`, false, null],
] as const) {
  test(`measurement: ${label}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mypi-measure-'));
    try {
      const s = spec();
      s.metric.command = command;
      const result = await measure(s, sandbox(dir));
      expect(result.ok).toBe(ok);
      expect(result.mean).toBe(score);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
test('measurement: pre-aborted measurement cannot report a winning score', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-abort-measure-'));
  try {
    const s = spec();
    s.metric.command = `node -e 'console.log(JSON.stringify({score: 0}))'`;
    const controller = new AbortController();
    controller.abort();
    const result = await measure(s, sandbox(dir), controller.signal).catch(() => null);
    expect(result?.ok ?? false).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run's working headline reads its numbers as people do, as its Done one does (0.32)", () => {
  const task = {
    kind: 'optimize',
    metricName: 'bench ops/sec',
    baseline: 14215300,
    best: 16112700,
  };
  expect(autoFocus(task as never, [], 0).headline).toBe(
    'Waiting · bench ops/sec 14,215,300 → 16,112,700 (13.3%)',
  );
  // A close start and best stay apart.
  const close = { ...task, metricName: 'bench seconds', baseline: 1.1968, best: 1.1966 };
  expect(autoFocus(close as never, [], 1).headline).toBe(
    '1 agent working · bench seconds 1.1968 → 1.1966 (-0.0%)',
  );
});
