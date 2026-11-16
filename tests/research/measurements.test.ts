import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  incomplete,
  measure,
  Measurements,
  noiseFrom,
  parseSpec,
  pooledNoise,
  runCoordinator,
  type MetricRun,
} from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';

const sandbox = (dir: string) => ({
  isolation: 'worktree' as const,
  worktree: dir,
  readOnly: [],
  data: [],
  network: false,
  cache: join(dir, 'cache'),
  protect: [],
});
const spec = (command: string) => {
  const s = parseSpec(
    '# Goal\nx\n\n# Metric\ncommand: node m.js\nparse: json:score\ndirection: minimize\n\n# Scope\neditable: **\n',
    'x.md',
  );
  s.metric.command = command;
  return s;
};
/** A metric that fails (with `code`) the first `fails` times it runs, then prints a score. */
const flaky = (dir: string, fails: number, code: number) => {
  writeFileSync(
    join(dir, 'm.js'),
    `const fs = require('fs'); const f = ${JSON.stringify(join(dir, 'count'))};
let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
if (n < ${fails}) process.exit(${code});
console.log(JSON.stringify({ score: 7 }));`,
  );
  return spec(`node ${join(dir, 'm.js')}`);
};

test('pooled noise uses every version measured more than once, never below calibration', () => {
  const pooled = pooledNoise([[1, 3], [10, 12, 14], [5]]);
  expect(pooled).toMatchObject({ df: 3, runs: 5, versions: 2 });
  expect(pooled.sd).toBeCloseTo(Math.sqrt(10 / 3), 6);
  const row = (value: number, commit: string | null, experiment: number | null) => ({
    id: 0,
    task: 't',
    at: 0,
    kind: 'experiment' as const,
    commit,
    experiment,
    value,
    ms: 1,
    error: null,
    items: null,
    notes: null,
  });
  // Calibration said ±0.5; repeated runs of two versions say about ±1.4.
  const rows = [row(12, 'a', null), row(14, 'a', null), row(15, null, 3), row(13, null, 3)];
  const noise = noiseFrom(rows, 0.5);
  expect(noise.used).toBeCloseTo(Math.sqrt(4 / 2), 6);
  expect(noiseFrom([row(12, 'a', null), row(12, 'a', null)], 0.5).used).toBe(0.5);
});

test('a confirmation that stops early keeps its pairs and says why', () => {
  const c = incomplete(
    [
      [15, 13],
      [13, 14],
    ],
    3,
    'the metric failed: metric command exited 1',
    'maximize',
    0,
  );
  expect(c.verdict).toBe('incomplete');
  expect(c.pairs).toHaveLength(2);
  expect(c.line).toContain('15 → 13, 13 → 14 (2 of 3 pairs)');
  expect(c.line).toContain('exited 1');
  expect(incomplete([], 3, 'stopped', 'minimize', 0).line).toContain('no pairs');
});

test('trusted code retries one failure; other code does not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-retry-'));
  try {
    const runs: MetricRun[] = [];
    const ok = await measure(flaky(dir, 1, 1), sandbox(dir), undefined, {
      trusted: true,
      retryMs: 1,
      onRun: (r) => runs.push(r),
    });
    expect(ok).toMatchObject({ ok: true, mean: 7 });
    expect(runs.map((r) => r.error)).toEqual(['metric command exited 1', null]);
    rmSync(join(dir, 'count'));
    const failed = await measure(flaky(dir, 1, 1), sandbox(dir), undefined, { retryMs: 1 });
    expect(failed).toMatchObject({ ok: false, error: 'metric command exited 1' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exit 75 means "try later": MyPi waits and retries, then gives up as unavailable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mypi-tempfail-'));
  try {
    const later = await measure(flaky(dir, 2, 75), sandbox(dir), undefined, { waits: [1, 1, 1] });
    expect(later).toMatchObject({ ok: true, mean: 7 });
    rmSync(join(dir, 'count'));
    const gone = await measure(flaky(dir, 9, 75), sandbox(dir), undefined, { waits: [1, 1] });
    expect(gone).toMatchObject({ ok: false, unavailable: true });
    expect(gone.error).toContain('unavailable');
    // A stop during a wait ends the measurement at once.
    rmSync(join(dir, 'count'));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const started = Date.now();
    const stopped = await measure(flaky(dir, 9, 75), sandbox(dir), controller.signal, {
      waits: [60_000],
    });
    expect(stopped.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a run records every metric run: calibration, the experiment and confirmation', async () => {
  const { dir, db, store, task, deps } = await setup('experiments: 1   agents: 1');
  try {
    const final = await runCoordinator(task.id, {
      ...deps,
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map()),
    });
    const rows = new Measurements(db).list(task.id);
    const kinds = new Set(rows.map((r) => r.kind));
    expect(kinds).toEqual(new Set(['calibration', 'experiment', 'confirm']));
    expect(rows.filter((r) => r.kind === 'experiment')[0]).toMatchObject({
      experiment: 1,
      value: 150,
    });
    expect(final.noise).toMatchObject({ used: 0 });
    expect(store.experiments(task.id)[0]!.runs).toEqual([150]);
    store.remove(task.id);
    expect(new Measurements(db).list(task.id)).toHaveLength(0);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a failed calibration repeat fails the run with a report; resuming reuses its runs', async () => {
  const { dir, db, store, task, deps, repo } = await setup('experiments: 1   agents: 1');
  try {
    // While BROKEN exists, every metric run after the first exits 1 (so the one retry fails too).
    const broken = join(dir.path, 'BROKEN');
    writeFileSync(broken, '');
    writeFileSync(
      join(repo, 'metric.js'),
      `const fs = require('fs'); const f = ${JSON.stringify(join(dir.path, 'n'))};
let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
if (n >= 1 && fs.existsSync(${JSON.stringify(broken)})) process.exit(1);
const a = require('./a.json');
console.log(JSON.stringify({ score: a.x + 100 + (n % 2) }));`,
    );
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'm'], {
      cwd: repo,
    });
    const failed = await runCoordinator(task.id, deps);
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain('repeat of the unchanged code');
    expect(new Measurements(db).list(task.id).map((r) => r.value)).toEqual([200, null, null]);
    const report = readFileSync(join(deps.artifacts, task.id, 'report.md'), 'utf8');
    expect(report).toContain(`mypi research resume ${task.id.slice(0, 8)}`);
    // Fix the cause and resume (what /research/resume does): the first calibration run is reused.
    rmSync(broken);
    store.update(task.id, { state: 'running', error: null, ended: null });
    const final = await runCoordinator(task.id, {
      ...deps,
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map()),
    });
    expect(final.state).toBe('done');
    expect(final.calibration!.runs[0]).toBe(200);
    const calibration = new Measurements(db)
      .list(task.id)
      .filter((r) => r.kind === 'calibration' && r.value !== null);
    expect(calibration).toHaveLength(final.calibration!.runs.length);
    expect(final.kept).toBe(1);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
