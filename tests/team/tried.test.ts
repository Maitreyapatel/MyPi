import { describe, expect, it } from 'vitest';
import { fitRun, RUN_SIZE, type SentTried } from '../../packages/team/src/tried.js';

const row = (n: number, result: string): SentTried => ({
  n,
  cause: `${n} `.padEnd(120, 'c'),
  change: `${n} `.padEnd(160, 'x'),
  expected: 20,
  measured: result === 'kept' ? 22 : 15,
  base: 16,
  result,
  gain: result === 'kept' ? 6 : -1,
  agent: 'claude-code',
  model: 'claude-code/opus',
  at: 1_765_000_000_000 + n,
});
/** A run record at its largest: 40 rows (newest first), a full report and a full playbook. */
const record = (report: string) => ({
  name: 'speed',
  goal: 'Make the test suite faster',
  metric: 'seconds',
  kept: Array.from({ length: 12 }, (_, i) => `${i} `.padEnd(200, 'k')),
  playbook: Array.from({ length: 40 }, (_, i) => ({
    section: 'failed',
    text: `${i} `.padEnd(300, 'p'),
  })),
  findings: [] as string[],
  report,
  tried: Array.from({ length: 40 }, (_, i) =>
    row(40 - i, (40 - i) % 4 === 1 ? 'kept' : 'discarded'),
  ),
  finished: 1_765_000_000_000,
});
const size = (r: unknown) => JSON.stringify(r).length;

describe('fitting a run record to what a server takes (0.30)', () => {
  it('leaves a record that fits as it is', () => {
    const small = { ...record('A short report.'), tried: [row(2, 'discarded'), row(1, 'kept')] };
    expect(fitRun(small)).toBe(small);
  });

  it('drops attempts not kept first, oldest first; kept ones stay while they can', () => {
    const full = record('A line of the report.\n'.repeat(1363).slice(0, 30_000));
    expect(size(full)).toBeGreaterThan(64_000);
    const fitted = fitRun(full);
    expect(size(fitted)).toBeLessThanOrEqual(RUN_SIZE);
    expect(fitted.report).toBe(full.report);
    const kept = fitted.tried!.filter((r) => r.result === 'kept');
    expect(kept).toHaveLength(10);
    const left = fitted.tried!.filter((r) => r.result !== 'kept').map((r) => r.n);
    const gone = full.tried.map((r) => r.n).filter((n) => !fitted.tried!.some((r) => r.n === n));
    expect(gone.length).toBeGreaterThan(0);
    expect(Math.max(...gone)).toBeLessThan(Math.min(...left));
    // Still newest first, and the record it came from is untouched.
    expect(fitted.tried!.map((r) => r.at)).toEqual(
      [...fitted.tried!.map((r) => r.at)].sort().reverse(),
    );
    expect(full.tried).toHaveLength(40);
  });

  it('then drops kept attempts, oldest first, and last cuts the report', () => {
    const tight = fitRun(record('x'.repeat(30_000)), 50_000);
    expect(size(tight)).toBeLessThanOrEqual(50_000);
    expect(tight.tried!.every((r) => r.result === 'kept')).toBe(true);
    expect(tight.tried!.length).toBeGreaterThan(0);
    expect(tight.tried!.length).toBeLessThan(10);
    expect(tight.tried!.map((r) => r.n)).toEqual(
      [37, 33, 29, 25, 21, 17, 13, 9, 5, 1].slice(0, tight.tried!.length),
    );
    expect(tight.report).toHaveLength(30_000);
    const cut = fitRun(record('"\\'.repeat(15_000)));
    expect(cut.tried).toBeUndefined();
    expect(cut.report.startsWith('"\\"\\')).toBe(true);
    expect(cut.report).toMatch(
      /\n\n… \(Cut to fit\. The whole report is on its author's computer\.\)$/,
    );
    expect(size(cut)).toBeLessThanOrEqual(RUN_SIZE);
    // As much of the report as fits: within a few characters of the size.
    expect(size(cut)).toBeGreaterThan(RUN_SIZE - 10);
  });

  it('never splits a character in two', () => {
    const fitted = fitRun({ report: '😀'.repeat(20_000) }, 30_000);
    expect(fitted.report).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(size(fitted)).toBeLessThanOrEqual(30_000);
  });
});
