import { expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  calibrate,
  confirm,
  decide,
  lintSpec,
  mde,
  parseSpec,
  runCoordinator,
  detectable,
  noiseFloor,
  sd,
  tCritical,
  tOne,
} from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';

test('0.21: a noise level measured from few runs is uncertain, and calibration says what can be found', () => {
  expect(tOne(1)).toBe(6.314);
  expect(tOne(2)).toBe(2.92);
  expect(tOne(11)).toBe(1.812); // between rows: the more cautious value
  expect(tOne(Infinity)).toBe(1.645);
  // Three baseline runs (df 2) need about 1.8 times the bar a perfectly known noise would.
  expect(noiseFloor(1, 3, 2, 2) / noiseFloor(1, 3, 2)).toBeCloseTo(2.92 / 1.645, 6);
  expect(detectable(1, 4, 5, 3)).toBeCloseTo((2.132 + 0.842) * Math.sqrt(1 / 5 + 1 / 3), 6);
  // A 10-minute metric gets one run up front, whatever the noise: more runs come only if promising.
  const slow = calibrate([12, 13, 12], { value: 3, percent: false }, 600_000, 'c');
  expect(slow).toMatchObject({ repeat: 1, threshold: 3, df: 2 });
  expect(slow.detectable).toBeGreaterThan(0);
  // The noise is a separate bar in the keep rule: it no longer raises the minimum improvement.
  const fast = calibrate([100, 104, 96, 101, 99], { value: 0, percent: false }, 100, 'c');
  expect(fast.threshold).toBe(0);
  expect(fast.warning).toContain('to be found reliably');
});

test('statistics: spread, t values, detectable effects and paired verdicts', () => {
  expect(sd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
  expect(tCritical(4)).toBe(2.78);
  expect(tCritical(11)).toBe(2.23); // between rows: the more cautious value
  expect(mde(2, 2)).toBeCloseTo(1.645 * 2, 6);
  const quiet = calibrate([10, 10, 10], { value: 0, percent: false }, 100, 'c');
  expect(quiet).toMatchObject({ repeat: 1, threshold: 0, warning: null });
  const noisy = calibrate([100, 104, 96, 101, 99], { value: 1, percent: true }, 100, 'c');
  expect(noisy.repeat).toBe(5);
  expect(noisy.warning).toContain('varies');
  const real = confirm(
    [
      [10, 8],
      [10.2, 8.1],
      [9.9, 7.9],
    ],
    'minimize',
    0.5,
  );
  expect(real.verdict).toBe('confirmed');
  expect(real.line).toContain(': confirmed');
  const noise = confirm(
    [
      [10, 9.8],
      [10, 10.3],
      [10.1, 9.9],
    ],
    'minimize',
    0,
  );
  expect(noise.verdict).toBe('not confirmed');
  expect(
    confirm(
      [
        [10, 12],
        [10, 12.2],
        [10.1, 12.1],
      ],
      'minimize',
      0,
    ).verdict,
  ).toBe('worse');
});

test('the keep rule respects calibrated noise; the spec lint catches an editable metric', async () => {
  const spec = parseSpec(
    '# Goal\nx\n\n# Metric\ncommand: node bench.js\ndirection: minimize\n\n# Scope\neditable: **\n',
    'x.md',
  );
  expect(decide(spec, [100], [99]).keep).toBe(true);
  expect(decide(spec, [100], [99], 2).keep).toBe(false); // a 1-point gain is inside 2 points of noise
  expect(decide(spec, [100, 100], [90, 90], 2).keep).toBe(true);
  const lint = lintSpec(spec);
  expect(lint[0]).toMatchObject({ severity: 'high' });
  expect(lint.map((l) => l.text).join(' ')).toContain('bench.js');
});

test('a run calibrates on noisy baseline runs and confirms a real gain at the end', async () => {
  const { dir, db, store, task, deps } = await setup(
    'experiments: 1   agents: 1   metric timeout: 30s',
  );
  try {
    // A deterministic-looking jitter: the score wobbles by ±1 between runs.
    const metric = join(store.get(task.id)!.repo, 'metric.js');
    writeFileSync(
      metric,
      `const fs = require('fs'); const a = require('./a.json'); const b = require('./b.json');
const f = ${JSON.stringify(join(dir.path, 'measured'))}; let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
console.log(JSON.stringify({ score: a.x + b.y + (n % 2 ? 1 : -1) }));
`,
    );
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'jitter'], {
      cwd: store.get(task.id)!.repo,
    });
    const final = await runCoordinator(task.id, {
      ...deps,
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map()),
    });
    expect(final.calibration).toMatchObject({ applied: true });
    expect(final.calibration!.sd).toBeGreaterThan(0);
    expect(final.kept).toBe(1);
    expect(final.confirmation).toMatchObject({ verdict: 'confirmed' });
    expect(final.confirmation!.pairs.length).toBeGreaterThanOrEqual(3);
    expect(final.review.length).toBeGreaterThan(0);
    // The report leads with what the paired runs measured, not the best of the noisy ones.
    const report = readFileSync(join(deps.artifacts, task.id, 'report.md'), 'utf8');
    // Which way it moved, in words (0.32): not "improved by +50" for a lower-is-better score.
    expect(report).toMatch(
      /\*\*Result:\*\* score [\d.,]+ lower \(better, [\d.]+%; 95% interval [\d.,]+ to [\d.,]+ lower; 8 paired runs\): confirmed\./,
    );
    expect(report).toContain('Best during the run:');
    expect(report).toContain('when it looked promising');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
