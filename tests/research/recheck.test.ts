import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpec, runCoordinator } from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';

/** A metric that prints the next value of a script, whatever the code (the last value repeats). */
async function scripted(values: number[], budget: string) {
  const ctx = await setup(budget);
  const counter = join(ctx.dir.path, 'n');
  writeFileSync(
    join(ctx.repo, 'metric.js'),
    `const fs = require('fs'); const values = ${JSON.stringify(values)};
let n = 0; try { n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')); } catch {}
fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));
console.log(JSON.stringify({ score: values[Math.min(n, values.length - 1)] }));`,
  );
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'm'], {
    cwd: ctx.repo,
  });
  // The spec asks for a 5-point gain, so one run per change is enough by calibration.
  const spec = ctx.store.get(ctx.task.id)!.spec!;
  spec.metric.minImprovement = { value: 5, percent: false };
  ctx.store.update(ctx.task.id, { spec });
  return ctx;
}
const halve = () =>
  fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map());

test('a win on one lucky run is measured again and dropped when the second run disagrees', async () => {
  // Calibration: 200 ± 1.6 over 5 runs; the change scores 190, then 205.
  const { dir, db, store, task, deps } = await scripted(
    [200, 202, 198, 201, 199, 190, 205],
    'experiments: 1   agents: 1',
  );
  try {
    const final = await runCoordinator(task.id, { ...deps, agent: halve() });
    expect(final.calibration!.repeat).toBe(1);
    const [e] = store.experiments(task.id);
    expect(e).toMatchObject({ status: 'discarded', runs: [190, 205] });
    expect(e!.note).toContain('looked better (190) but measured 205 on a second run');
    expect(final.kept).toBe(0);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a real win survives its second run, and "recheck: off" keeps on one run', async () => {
  const real = await scripted(
    [200, 202, 198, 201, 199, 190, 191, 190],
    'experiments: 1   agents: 1',
  );
  try {
    const final = await runCoordinator(real.task.id, { ...real.deps, agent: halve() });
    expect(real.store.experiments(real.task.id)[0]).toMatchObject({
      status: 'kept',
      runs: [190, 191],
    });
    expect(final.kept).toBe(1);
    real.db.close();
  } finally {
    await real.dir.cleanup();
  }
  const off = await scripted(
    [200, 202, 198, 201, 199, 190, 205, 205],
    'experiments: 1   agents: 1   recheck: off',
  );
  try {
    await runCoordinator(off.task.id, { ...off.deps, agent: halve() });
    expect(off.store.experiments(off.task.id)[0]).toMatchObject({ status: 'kept', runs: [190] });
    off.db.close();
  } finally {
    await off.dir.cleanup();
  }
}, 60_000);

test('the recheck key parses, and stored specs without it keep rechecking', () => {
  const text = (budget: string) =>
    `# Goal\nx\n\n# Metric\ncommand: node m.js\ndirection: minimize\n\n# Scope\neditable: a\n\n# Budget\n${budget}\n`;
  expect(parseSpec(text('recheck: off'), 'x.md').budget.recheck).toBe(false);
  expect(parseSpec(text('experiments: 3'), 'x.md').budget.recheck).toBeUndefined();
});
