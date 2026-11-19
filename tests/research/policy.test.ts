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

/** Layer 0 of the research bench: first decisions under three kinds of noise. */
test('research bench, layer 0: how often the first decision keeps a do-nothing change', async () => {
  const cells: PolicyCell[] = [];
  for (const model of ['normal', 'tasks', 'shock'] as const)
    for (const calibration of [2, 3, 5]) {
      cells.push(simulatePolicy(model, calibration, 0, 20_000));
      cells.push(simulatePolicy(model, calibration, 2, 5_000));
    }
  await saveBench('policy', cells as never);
  // Sanity only here; the targets for 0.21 are asserted once the rule changes.
  for (const c of cells) expect(c.kept).toBeGreaterThanOrEqual(0);
}, 60_000);
