import { expect, test } from 'vitest';
import { additive, itemChanges, itemNoise, noiseFrom, type MeasureRow } from '@mypi/research';

// 0.21: what per-task results add. A tie on the total can hide a task nothing else ever solved
// (seen in a real benchmark run), and task-by-task noise says more than a few totals do.
let id = 0;
const row = (
  items: Record<string, number>,
  where: { commit?: string; experiment?: number; kind?: MeasureRow['kind'] },
): MeasureRow => ({
  id: ++id,
  task: 't',
  at: id,
  kind: where.kind ?? (where.experiment !== undefined ? 'experiment' : 'calibration'),
  commit: where.commit ?? null,
  experiment: where.experiment ?? null,
  value: Object.values(items).reduce((a, b) => a + b, 0),
  ms: 1,
  error: null,
  items,
  notes: null,
});

test('a tie that solves a task no earlier version solved says so', () => {
  const base = [
    row({ a: 2, b: 1, c: 0 }, { commit: 'base' }),
    row({ a: 2, b: 2, c: 0 }, { commit: 'base' }),
    row({ a: 2, b: 1, c: 0 }, { commit: 'base' }),
  ];
  const others = [row({ a: 2, b: 2, c: 0 }, { experiment: 1 })];
  // Experiment 2 loses one point on b (which flips by chance) and solves c: the total ties.
  const mine = [row({ a: 2, b: 0, c: 2 }, { experiment: 2 })];
  const rows = [...base, ...others, ...mine];
  expect(itemChanges(rows, 2, 'base', 'maximize', false)).toBe(
    'per task: +2 on task #3 (no earlier version reached it), −1.33 on task #2',
  );
  expect(itemChanges(rows, 2, 'base', 'maximize', true)).toContain('+2 on c');
  expect(itemChanges(rows, 9, 'base', 'maximize', false)).toBeNull();
});

test('per-task noise needs a score that adds up, and never lowers the noise below the totals', () => {
  expect(additive([row({ a: 1, b: 2 }, { commit: 'x' })])).toBe('sum');
  expect(additive([{ ...row({ a: 1, b: 3 }, { commit: 'x' }), value: 2 }])).toBe('mean');
  expect(additive([{ ...row({ a: 1, b: 3 }, { commit: 'x' }), value: 7 }])).toBeNull();
  // Twelve tasks that flip independently: per task, the noise has many more degrees of freedom.
  const flips = [0, 1, 2].map((k) =>
    row(
      Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`t${i}`, (i + k) % 3 === 0 ? 1 : 0]),
      ),
      {
        commit: 'base',
      },
    ),
  );
  const tasks = itemNoise(flips)!;
  expect(tasks.df).toBeGreaterThan(2);
  // Every task worse at once (a slow machine): the totals carry it, so the totals are used.
  const shock = [
    row({ a: 2, b: 2, c: 2 }, { commit: 'base' }),
    row({ a: 1, b: 1, c: 1 }, { commit: 'base' }),
    row({ a: 2, b: 2, c: 2 }, { commit: 'base' }),
  ];
  const view = noiseFrom(shock, Math.sqrt(3), 2);
  expect(view.source).not.toBe('tasks');
  expect(view.used).toBeCloseTo(1.732, 3);
});
