import type { Parse, Spec } from './spec.js';
import { noiseFloor } from './rigor.js';
import { runIsolated, type SandboxConfig } from './sandbox.js';

/** Extract the metric from command output. */
export function parseMetric(output: string, parse: Parse): number | null {
  if (parse.kind === 'json') {
    for (const line of output.trim().split('\n').reverse()) {
      try {
        let value: unknown = JSON.parse(line.trim());
        for (const key of parse.path.split('.').filter(Boolean))
          value = (value as Record<string, unknown>)?.[key];
        if (typeof value === 'number' && Number.isFinite(value)) return value;
      } catch {
        /* not JSON */
      }
    }
    try {
      let value: unknown = JSON.parse(output);
      for (const key of parse.path.split('.').filter(Boolean))
        value = (value as Record<string, unknown>)?.[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }
  if (parse.kind === 'regex') {
    const matches = [...output.matchAll(new RegExp(parse.pattern, 'g'))];
    const raw = matches.at(-1)?.[1] ?? matches.at(-1)?.[0];
    if (raw === undefined || !raw.trim()) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }
  const numbers = output.match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/gi);
  const value = Number(numbers?.at(-1));
  return numbers && Number.isFinite(value) ? value : null;
}
export interface Measurement {
  ok: boolean;
  /** Every run exited 0 (build runs finish when this holds for a kept change). */
  passed?: boolean;
  runs: number[];
  mean: number | null;
  timedOut: boolean;
  /** The metric said "temporary, try later" (exit 75) and kept saying it through every wait. */
  unavailable?: boolean;
  error: string | null;
  output: string;
}
/** One run of the metric command, as it happened (recorded for noise and per-item results). */
export interface MetricRun {
  value: number | null;
  ms: number;
  error: string | null;
  output: string;
  /** Per-item results and notes, when the spec names them (v0.13). */
  items?: Record<string, number> | null;
  notes?: string | null;
}
const walk = (value: unknown, path: string) => {
  for (const key of path.split('.').filter(Boolean))
    value = (value as Record<string, unknown> | null)?.[key];
  return value;
};
/**
 * Per-item results (numbers or booleans) and a short note from the metric's output: the last JSON
 * line that has either. Items are capped at 500 and notes at 2000 characters.
 */
export function parseExtras(
  output: string,
  paths: { items?: string | undefined; notes?: string | undefined },
): { items: Record<string, number> | null; notes: string | null } {
  const candidates = [...output.trim().split('\n').reverse(), output];
  for (const text of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.trim());
    } catch {
      continue;
    }
    const raw = paths.items ? walk(parsed, paths.items) : undefined;
    const note = paths.notes ? walk(parsed, paths.notes) : undefined;
    const items: Record<string, number> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
      for (const [key, v] of Object.entries(raw as Record<string, unknown>).slice(0, 500)) {
        const n = typeof v === 'boolean' ? Number(v) : v;
        if (typeof n === 'number' && Number.isFinite(n)) items[key.slice(0, 120)] = n;
      }
    const hasItems = Object.keys(items).length > 0;
    if (hasItems || typeof note === 'string')
      return {
        items: hasItems ? items : null,
        notes: typeof note === 'string' && note.trim() ? note.trim().slice(0, 2000) : null,
      };
  }
  return { items: null, notes: null };
}
/** Exit code 75 (EX_TEMPFAIL): the metric's service is busy or down; try again later. */
export const TEMPFAIL = 75;
/** Waits after an exit 75, before giving up: 30 s, then 1, 2, 4 and 8 minutes. */
export const TEMPFAIL_WAITS = [30_000, 60_000, 120_000, 240_000, 480_000];
export interface MeasureOptions {
  /** Called after every run, including failed ones. */
  onRun?: (run: MetricRun) => void;
  /** Code MyPi already trusts (baseline, best, confirmation): retry a failure once. */
  trusted?: boolean;
  /** Waits after exit 75 (tests make them short). */
  waits?: number[];
  /** Wait before the one retry of trusted code. */
  retryMs?: number;
}
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
/** Run the metric command `repeat` times (harness-owned; the agent never runs this). */
export async function measure(
  spec: Spec,
  sandbox: SandboxConfig,
  signal?: AbortSignal,
  options: MeasureOptions = {},
): Promise<Measurement> {
  const runs: number[] = [];
  let output = '';
  let passed = true;
  const cancelled = (): Measurement => ({
    ok: false,
    passed: false,
    runs,
    mean: null,
    timedOut: false,
    error: 'metric command cancelled',
    output,
  });
  const failure = (error: string, extra: Partial<Measurement> = {}): Measurement => ({
    ok: false,
    runs,
    mean: null,
    timedOut: false,
    error,
    output,
    ...extra,
  });
  const scored = spec.metric.parse.kind !== 'exit-code' && !spec.metric.allowFailure;
  const waits = options.waits ?? TEMPFAIL_WAITS;
  for (let i = 0; i < spec.metric.repeat; i++) {
    let temporary = 0;
    let retried = false;
    for (;;) {
      if (signal?.aborted) return cancelled();
      const started = Date.now();
      const result = await runIsolated(sandbox, spec.metric.command, {
        timeout: spec.budget.metricTimeoutMs,
        ...(signal ? { signal } : {}),
      });
      output = `${result.stdout}\n${result.stderr}`.trim();
      // Cancellation is not a metric result, even for exit-code scoring or allowFailure.
      if (signal?.aborted) return cancelled();
      const ms = Date.now() - started;
      const value =
        result.timedOut || (result.code !== 0 && scored)
          ? null
          : spec.metric.parse.kind === 'exit-code'
            ? Number(result.code === 0)
            : (parseMetric(result.stdout, spec.metric.parse) ??
              parseMetric(output, spec.metric.parse));
      const error = result.timedOut
        ? 'metric command timed out'
        : result.code === TEMPFAIL && scored
          ? `the metric was unavailable (exit ${TEMPFAIL})`
          : result.code !== 0 && scored
            ? `metric command exited ${result.code}`
            : value === null
              ? 'could not find the metric in the output'
              : null;
      const extras =
        value !== null && (spec.metric.items || spec.metric.notes)
          ? parseExtras(output, { items: spec.metric.items, notes: spec.metric.notes })
          : null;
      options.onRun?.({ value, ms, error, output, ...(extras ?? {}) });
      if (result.timedOut) return failure(error!, { timedOut: true });
      if (result.code === TEMPFAIL && scored) {
        if (temporary < waits.length) {
          await wait(waits[temporary++]!, signal);
          continue;
        }
        return failure(`${error!}, still after ${temporary} waits`, { unavailable: true });
      }
      if (error && options.trusted && !retried) {
        retried = true;
        await wait(options.retryMs ?? 10_000, signal);
        continue;
      }
      if (error) return failure(error);
      if (result.code !== 0) passed = false;
      runs.push(value!);
      break;
    }
  }
  return {
    ok: true,
    passed,
    runs,
    mean: runs.reduce((a, b) => a + b, 0) / runs.length,
    timedOut: false,
    error: null,
    output,
  };
}
const range = (values: number[]) =>
  values.length > 1 ? Math.max(...values) - Math.min(...values) : 0;
/**
 * Keep a candidate only if it beats the best by more than the minimum improvement and, with
 * repeats, by more than the spread of both sets of runs.
 */
export function decide(
  spec: Spec,
  best: number[],
  candidate: number[],
  noise?: number,
): { keep: boolean; delta: number } {
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const b = mean(best);
  const c = mean(candidate);
  const delta = spec.metric.direction === 'minimize' ? b - c : c - b;
  // Invalid measurements or calibration must never turn into a winning comparison. Check the
  // derived gain too: even finite inputs can overflow while averaging or subtracting.
  if (
    best.length === 0 ||
    candidate.length === 0 ||
    !best.every(Number.isFinite) ||
    !candidate.every(Number.isFinite) ||
    !Number.isFinite(delta) ||
    (noise !== undefined && (!Number.isFinite(noise) || noise < 0))
  )
    return { keep: false, delta: c - b };
  const margin = spec.metric.minImprovement.percent
    ? (spec.metric.minImprovement.value / 100) * Math.abs(b)
    : spec.metric.minImprovement.value;
  const spread = range(best) + range(candidate);
  // With a calibrated noise level, a gain must clear it for these run counts; otherwise fall back
  // to the spread of the runs.
  const keep =
    delta > 0 &&
    delta >= margin &&
    (noise !== undefined
      ? delta >= noiseFloor(noise, best.length, candidate.length)
      : spec.metric.repeat === 1 || delta > spread);
  return { keep, delta: c - b };
}
