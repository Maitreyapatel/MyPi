import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noiseFrom, parseSpec, runCoordinator, type MeasureRow } from '@mypi/research';
import { fakeAgent, setup, spec as specText } from '../helpers/research.js';

// 0.21: the best version is measured again after a keep. The runs that chose it favour a lucky
// one; comparing later changes against them made every later change look worse (seen in a real
// benchmark run: after one lucky 16 of 24, nothing else could be kept).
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
  const text = specText(budget).replace('direction: minimize', 'direction: maximize');
  ctx.store.update(ctx.task.id, {
    spec: parseSpec(text, join(ctx.repo, '.mypi/research/speed.md')),
  });
  return ctx;
}

test('a lucky keep is measured again, and the next real win is kept against the fresh runs', async () => {
  // Baseline 12, 13, 12. #1 measures 16, 16 and is kept; measured again it gives 13, 14. #2
  // measures 15, 16: a win against 13.5, but it would lose against the lucky 16, 16.
  const values = [12, 13, 12, 16, 16, 13, 14, 15, 16, 15, 15, 12, 15, 15, 12, 12, 15];
  const ctx = await scripted(values, 'experiments: 2   agents: 1   hours: 4');
  try {
    const agent = fakeAgent(
      {
        1: { files: { 'a.json': '{"x": 90}\n' }, submit: 'one' },
        2: { files: { 'b.json': '{"y": 90}\n' }, submit: 'two' },
      },
      new Map(),
    );
    // Plan as for a 10-minute benchmark: 3 baseline runs, one run per change up front.
    const final = await runCoordinator(ctx.task.id, { ...ctx.deps, agent, assumeRunMs: 600_000 });
    expect(final.calibration).toMatchObject({ runs: [12, 13, 12], repeat: 1 });
    const [one, two] = ctx.store.experiments(ctx.task.id);
    expect(one).toMatchObject({ status: 'kept', runs: [16, 16] });
    expect(two).toMatchObject({ status: 'kept', runs: [15, 16] });
    const firmed = ctx.board
      .recent(ctx.task.id)
      .filter((e) => e.type === 'research.firmed')
      .map((e) => e.data);
    expect(firmed[0]).toMatchObject({ n: 1, selected: 16, again: 13.5 });
    // "Best" is the version's fresh runs, not the lucky ones that chose it.
    expect(final.best).toBe(15);
    ctx.db.close();
  } finally {
    await ctx.dir.cleanup();
  }
}, 60_000);

test('zero noise is trusted only after five identical runs, per-task results included', () => {
  const row = (id: number, items: Record<string, number> | null, value = 12): MeasureRow => ({
    id,
    task: 't',
    at: id,
    kind: 'calibration',
    commit: 'base',
    experiment: null,
    value,
    ms: 1,
    error: null,
    items,
    notes: null,
  });
  const shifting = [row(1, { a: 2, b: 0 }), row(2, { a: 0, b: 2 }), row(3, { a: 1, b: 1 })];
  expect(noiseFrom(shifting, 0, 2)).toMatchObject({ used: 0, exact: false });
  // Three identical runs, per-task results included, still happen by chance: five are needed.
  const same = (n: number) => Array.from({ length: n }, (_, i) => row(i, { a: 2, b: 0 }, 2));
  expect(noiseFrom(same(3), 0, 2).exact).toBe(false);
  expect(noiseFrom(same(5), 0, 4).exact).toBe(true);
  const plain = Array.from({ length: 5 }, (_, i) => row(i, null));
  expect(noiseFrom(plain.slice(0, 3), 0, 2).exact).toBe(false);
  expect(noiseFrom(plain, 0, 4).exact).toBe(true);
});
