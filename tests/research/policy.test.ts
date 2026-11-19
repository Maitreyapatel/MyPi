import { expect, test } from 'vitest';
import { nextStep, type Evidence } from '@mypi/research';
import { simulatePolicy, type PolicyCell } from '../helpers/policy-sim.js';
import { saveBench } from '../helpers/research-sim.js';

const base: Evidence = {
  direction: 'minimize',
  margin: 0,
  incumbent: [100, 100],
  candidate: [90],
  noise: { sd: 2, df: Infinity },
  repeat: 1,
  maxRuns: 2,
};

test('the keep rule asks for a second run before keeping on one run of a noisy metric', () => {
  expect(nextStep(base).step).toBe('measure');
  expect(nextStep({ ...base, candidate: [90, 91] }).step).toBe('keep');
  expect(nextStep({ ...base, candidate: [90, 106] }).step).toBe('discard');
  // Recheck off (one run allowed): keep at once.
  expect(nextStep({ ...base, maxRuns: 1 }).step).toBe('keep');
  // Worse or invalid never keeps.
  expect(nextStep({ ...base, candidate: [101] }).step).toBe('discard');
  expect(nextStep({ ...base, candidate: [Number.NaN] }).step).toBe('discard');
  expect(nextStep({ ...base, noise: { sd: -1, df: 3 } }).step).toBe('discard');
});

test('0.21: a promising change gets another run; one run decides only when there is no noise at all', () => {
  // 98 against 100 is a 2-point gain: under the 3.3 bar, but promising (over half of it).
  expect(nextStep({ ...base, candidate: [90, 106], maxRuns: 3 }).step).toBe('measure');
  expect(nextStep({ ...base, candidate: [90, 106, 92], maxRuns: 3 }).step).toBe('keep');
  // A change that does not look promising is dropped after one run.
  expect(nextStep({ ...base, candidate: [99], maxRuns: 3 }).step).toBe('discard');
  // Identical baseline runs (and per-task results): one run decides.
  const exact = { ...base, incumbent: [100], noise: { sd: 0, df: 4, exact: true } };
  expect(nextStep({ ...exact, candidate: [99] }).step).toBe('keep');
  // Equal totals that may be luck: a gain still needs a second run.
  const lucky = { ...exact, noise: { sd: 0, df: 2 } };
  expect(nextStep({ ...lucky, candidate: [99] }).step).toBe('measure');
  expect(nextStep({ ...lucky, candidate: [99, 101] }).step).toBe('discard');
  // A noise estimate from 2 runs (df 1) sets a bar of 6.3 noise widths.
  expect(nextStep({ ...base, noise: { sd: 2, df: 1 }, candidate: [90, 91] }).bar).toBeCloseTo(
    6.314 * 2,
    6,
  );
});

/** Layer 0 of the research bench: first decisions under three kinds of noise. */
test('research bench, layer 0: how often the first decision keeps a do-nothing change', async () => {
  const cells: PolicyCell[] = [];
  for (const model of ['normal', 'tasks', 'shock'] as const)
    for (const calibration of [2, 3, 5]) {
      cells.push(simulatePolicy(model, calibration, 0, 20_000));
      cells.push(simulatePolicy(model, calibration, 2, 5_000));
    }
  await saveBench('policy', cells as never);
  for (const c of cells) {
    const what = `${c.model}, ${c.calibration} baseline runs, effect ${c.effect}`;
    if (c.effect === 0) {
      // A change that does nothing is kept at most about 1 time in 20, whatever the noise.
      expect(c.kept, what).toBeLessThanOrEqual(0.055);
      // And it costs little: most are dropped after one run.
      expect(c.runsPerChange, what).toBeLessThanOrEqual(1.3);
    } else if (c.calibration === 3 && c.model !== 'shock')
      // A real win of 2 noise widths is kept at least 2 times in 5 with 3 baseline runs.
      expect(c.kept, what).toBeGreaterThanOrEqual(0.4);
  }
}, 60_000);
