// A chart's linear axis runs between round values (0.31): its labels read 500, 550, 600.
import { describe, expect, it } from 'vitest';
import { metricTitle, roundStep } from '../../apps/web/src/util.js';

describe('roundStep', () => {
  it('picks 1, 2, 2.5 or 5 times a power of ten, for about five labels', () => {
    expect(roundStep(503.2, 645)).toBe(50);
    expect(roundStep(500, 1000)).toBe(100);
    expect(roundStep(516.4, 520.8)).toBe(1);
    expect(roundStep(0, 1)).toBeCloseTo(0.2);
    expect(roundStep(0, 12)).toBe(2.5);
    expect(roundStep(-3, 3)).toBe(2);
  });
});

describe('metricTitle', () => {
  it('says which way is better only when the run has a direction', () => {
    expect(metricTitle('ms', 'minimize')).toBe('ms (lower is better)');
    expect(metricTitle('score', 'maximize')).toBe('score (higher is better)');
    // A Build passes or fails: never "passes (lower is better)".
    expect(metricTitle('passes', null)).toBe('passes');
    expect(metricTitle(null, undefined)).toBe('Metric');
  });
});
