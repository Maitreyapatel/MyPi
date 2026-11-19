import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from './git.js';
import type { MeasureKind, MeasureRow, MeasureWhere } from './measurements.js';
import { measure, type Measurement, type MeasureOptions, type MetricRun } from './metric.js';
import { calibrate, calibrationRuns, mean, type Calibration } from './rigor.js';
import type { SandboxConfig } from './sandbox.js';
import { classifyFailure } from './preflight.js';
import { globMatcher, type Spec } from './spec.js';
import type { TaskRecord, TaskStore } from './store.js';

export interface BaselineEnv {
  task: TaskRecord;
  /** The run's spec; calibration updates its repeats and threshold in place. */
  spec: Spec;
  dir: string;
  store: TaskStore;
  lanePath: string;
  sandbox: SandboxConfig;
  signal: AbortSignal;
  emit: (type: string, data?: Record<string, unknown>) => void;
  record: (kind: MeasureKind, where: MeasureWhere) => (run: MetricRun) => void;
  /** Calibration runs an earlier attempt already made on this commit (a resumed run reuses them). */
  saved: (commit: string) => MeasureRow[];
  retry?: Pick<MeasureOptions, 'waits' | 'retryMs'> | undefined;
  /** Plan runs as if each metric run took this long (the research bench simulates slow metrics). */
  assumeRunMs?: number | undefined;
}

/** Use the calibration's repeats and threshold from now on (recorded and shown to the owner). */
export function applyCalibration(spec: Spec, cal: Calibration) {
  spec.metric.repeat = cal.repeat;
  if (cal.threshold > 0) spec.metric.minImprovement = { value: cal.threshold, percent: false };
  cal.applied = true;
}
/**
 * Measure the unchanged code. The first time, run it a few times to learn how noisy the metric is.
 * Returns what went wrong, or null when the baseline is recorded.
 */
export async function runBaseline(
  env: BaselineEnv,
): Promise<{ error: string; printed: string } | null> {
  const { task, spec, dir, store, lanePath, signal, emit } = env;
  const sb = env.sandbox;
  const tracked = (await git(lanePath, 'ls-files')).split('\n').filter(Boolean);
  const ro = globMatcher(spec.scope.readOnly);
  sb.readOnly = tracked.filter((f) => ro(f)).map((f) => join(lanePath, f));
  const first = task.baseline === null;
  const once = { ...spec, metric: { ...spec.metric, repeat: 1 } };
  const commit = await git(lanePath, 'rev-parse', 'HEAD');
  let runMs = 0;
  const times: number[] = [];
  const items: (string | null)[] = [];
  const record = env.record(first ? 'calibration' : 'best', { commit });
  const options: MeasureOptions = {
    ...env.retry,
    trusted: true,
    onRun: (run) => {
      record(run);
      if (run.value === null) return;
      times.push(run.ms);
      runMs = mean(times);
      items.push(run.items ? JSON.stringify(Object.entries(run.items).sort()) : null);
    },
  };
  // A resumed run keeps the calibration runs it already made.
  const saved = first && spec.kind === 'optimize' ? env.saved(commit) : [];
  if (saved.length) runMs = saved.reduce((a, r) => a + (r.ms ?? 0), 0) / saved.length;
  let base: Measurement = saved.length
    ? {
        ok: true,
        passed: false,
        runs: saved.map((r) => r.value!),
        mean: null,
        timedOut: false,
        error: null,
        output: '',
      }
    : await measure(once, sb, signal, options);
  if (!saved.length) await writeFile(join(dir, 'baseline.log'), base.output, { mode: 0o600 });
  /** What went wrong, why, and what to change (preflight.ts), with the log to read. */
  const failed = (lead: string, m: Measurement, log: string) => {
    const p = classifyFailure(
      'metric',
      { output: m.output, timedOut: m.timedOut, error: m.error },
      spec,
    );
    return { error: `${lead}: ${m.error}. ${p.message} ${p.fix} See ${log}.`, printed: p.tail };
  };
  if (!base.ok) return failed('The metric failed on the unchanged code', base, 'baseline.log');
  const runs = [...base.runs];
  let passed = base.passed ?? false;
  const k = first
    ? calibrationRuns(task.maxHours ?? spec.budget.hours, env.assumeRunMs ?? runMs)
    : spec.metric.repeat;
  while (runs.length < k) {
    // Three identical runs say "no noise" only when their per-task results are identical too.
    const same =
      runs.every((r) => r === runs[0]) && items.every((i) => i !== null && i === items[0]);
    if (runs.length >= 3 && same) break;
    const more = await measure(once, sb, signal, options);
    if (!more.ok) {
      // The first run worked: keep what the failing repeat printed, it is the clue.
      await writeFile(join(dir, 'baseline-repeat.log'), more.output, { mode: 0o600 });
      return failed(
        `The metric failed on a repeat of the unchanged code (run ${runs.length + 1})`,
        more,
        'baseline-repeat.log',
      );
    }
    runs.push(...more.runs);
    passed = passed && (more.passed ?? false);
  }
  base = { ...base, runs, mean: mean(runs), passed };
  runMs = env.assumeRunMs ?? runMs;
  if (first && spec.kind === 'optimize') {
    const cal = calibrate(runs, spec.metric.minImprovement, runMs, commit, spec.budget.maxRuns);
    applyCalibration(spec, cal);
    store.update(task.id, { calibration: cal, spec });
    emit('research.calibrated', {
      mean: cal.mean,
      sd: cal.sd,
      runs: runs.length,
      repeat: cal.repeat,
      threshold: cal.threshold,
      warning: cal.warning,
    });
  }
  store.update(task.id, {
    ...(first ? { baseline: base.mean } : {}),
    best: first ? base.mean : (task.best ?? base.mean),
    bestRuns: base.runs,
  });
  if (first) emit('research.baseline', { value: base.mean });
  if (spec.kind === 'build' && base.passed)
    store.update(task.id, { stopReason: 'the acceptance command already passes' });
  return null;
}
