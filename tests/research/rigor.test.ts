import { expect, test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  calibrate,
  confirm,
  decide,
  lintSpec,
  mde,
  parseSpec,
  runCoordinator,
  sd,
  tCritical,
} from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';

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
const f = '/tmp/mypi-rigor-' + process.ppid; let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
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
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
