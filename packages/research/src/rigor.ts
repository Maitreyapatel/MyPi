import type { CalibrationView, ConfirmationView } from '@mypi/shared';

/** Small, dependable statistics for research runs: noise, detectable effects, paired confirmation. */
export const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
export function sd(v: number[]): number {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}
/**
 * Pooled standard deviation of several groups of repeated runs (each group is one version): the
 * square root of all squared deviations from each group's mean over runs minus groups.
 */
export function pooledNoise(groups: number[][]): {
  sd: number;
  df: number;
  runs: number;
  versions: number;
} {
  let squares = 0;
  let df = 0;
  let runs = 0;
  let versions = 0;
  for (const g of groups) {
    if (g.length < 2) continue;
    const m = mean(g);
    squares += g.reduce((a, b) => a + (b - m) ** 2, 0);
    df += g.length - 1;
    runs += g.length;
    versions++;
  }
  return { sd: df ? Math.sqrt(squares / df) : 0, df, runs, versions };
}
const T: [number, number][] = [
  [1, 12.71],
  [2, 4.3],
  [3, 3.18],
  [4, 2.78],
  [5, 2.57],
  [6, 2.45],
  [7, 2.36],
  [8, 2.31],
  [9, 2.26],
  [10, 2.23],
  [12, 2.18],
  [15, 2.13],
  [20, 2.09],
  [30, 2.04],
  [Infinity, 1.96],
];
/** Two-sided 95% t value; between table rows the smaller df (the more cautious value) is used. */
export function tCritical(df: number): number {
  let value = T[0]![1];
  for (const [d, t] of T) if (d <= df) value = t;
  return value;
}
/** One-sided 95% minimum detectable difference between two means of r runs each. */
export const mde = (noise: number, r: number) => 1.645 * noise * Math.sqrt(2 / r);
/** The smallest gain that beats noise for these run counts (used by the keep rule). */
export const noiseFloor = (noise: number, rBest: number, rCand: number) =>
  1.645 * noise * Math.sqrt(1 / Math.max(1, rBest) + 1 / Math.max(1, rCand));
export type Calibration = CalibrationView;
/** How many baseline runs to spend on calibration: about 10% of the time budget, 2 to 5 runs. */
export const calibrationRuns = (hours: number, runMs: number) =>
  Math.max(2, Math.min(5, Math.floor((0.1 * hours * 3_600_000) / Math.max(1, runMs))));
/**
 * From baseline runs, pick the fewest repeats that can detect the minimum improvement (or 1% of the
 * baseline when none is set). If even 5 repeats cannot, raise the threshold and say so.
 */
export function calibrate(
  runs: number[],
  min: { value: number; percent: boolean },
  runMs: number,
  commit: string,
): Calibration {
  const m = mean(runs);
  const s = sd(runs);
  const target =
    min.value > 0
      ? min.percent
        ? (min.value / 100) * Math.abs(m)
        : min.value
      : 0.01 * Math.abs(m);
  const repeat = [1, 2, 3, 5].find((r) => mde(s, r) <= target) ?? 5;
  // With no minimum set, only the noise itself sets the bar (zero for a deterministic metric).
  const threshold = min.value > 0 ? Math.max(target, mde(s, repeat)) : mde(s, repeat);
  const pct = m ? ` (${((s / Math.abs(m)) * 100).toFixed(1)}%)` : '';
  return {
    commit,
    runs,
    mean: m,
    sd: s,
    runMs,
    repeat,
    threshold,
    applied: false,
    warning:
      mde(s, 5) > target
        ? `The metric varies by ±${Number(s.toPrecision(3))}${pct} between identical runs. Fix random seeds or raise min improvement; for now only gains above ${Number(threshold.toPrecision(3))} count.`
        : null,
  };
}
export type Confirmation = ConfirmationView;
/**
 * Paired comparison of baseline (a) and best (b) run alternately. `effect` is the gain in the good
 * direction; confirmed when the 95% interval excludes zero.
 */
export function confirm(
  pairs: [number, number][],
  direction: 'minimize' | 'maximize',
  margin: number,
): Confirmation {
  const sign = direction === 'minimize' ? -1 : 1;
  const d = pairs.map(([a, b]) => sign * (b - a));
  const effect = mean(d);
  const half = d.length > 1 ? tCritical(d.length - 1) * (sd(d) / Math.sqrt(d.length)) : Infinity;
  const ci: [number, number] = [effect - half, effect + half];
  const base = mean(pairs.map((p) => p[0]));
  const relative = base ? (effect / Math.abs(base)) * 100 : null;
  const verdict =
    ci[0] > 0 || (half === 0 && effect > 0) ? 'confirmed' : ci[1] < 0 ? 'worse' : 'not confirmed';
  const note =
    verdict === 'confirmed' && effect < margin ? 'smaller than your minimum improvement' : null;
  const a = mean(pairs.map((p) => p[0]));
  const b = mean(pairs.map((p) => p[1]));
  const f = (x: number) => Number(x.toPrecision(4)).toString();
  const rel =
    relative === null
      ? ''
      : ` (${sign * relative > 0 ? '+' : ''}${(sign * relative).toFixed(1)}% ± ${base && Number.isFinite(half) ? ((half / Math.abs(base)) * 100).toFixed(1) : '?'}%, 95% CI, ${pairs.length} pairs)`;
  const label =
    verdict === 'worse'
      ? 'worse than baseline'
      : verdict === 'not confirmed'
        ? 'not confirmed (within noise)'
        : 'confirmed';
  return {
    pairs,
    effect,
    relative,
    ci,
    verdict,
    note,
    line: `${f(a)} → ${f(b)}${rel}: ${label}${note ? `, ${note}` : ''}`,
  };
}
/**
 * A confirmation that stopped early: the pairs measured so far, what stopped it, and what the pairs
 * say when there are at least two.
 */
export function incomplete(
  pairs: [number, number][],
  planned: number,
  error: string,
  direction: 'minimize' | 'maximize',
  margin: number,
): Confirmation {
  const f = (x: number) => Number(x.toPrecision(4)).toString();
  const shown = pairs.map(([a, b]) => `${f(a)} → ${f(b)}`).join(', ');
  const stats = pairs.length >= 2 ? confirm(pairs, direction, margin) : null;
  const effect =
    stats?.effect ??
    (pairs[0] ? (direction === 'minimize' ? -1 : 1) * (pairs[0][1] - pairs[0][0]) : 0);
  return {
    pairs,
    effect,
    relative: stats?.relative ?? null,
    ci: stats?.ci ?? [effect, effect],
    verdict: 'incomplete',
    note:
      stats && stats.verdict !== 'not confirmed' ? `the pairs so far say ${stats.verdict}` : null,
    line: `${shown || 'no pairs'} (${pairs.length} of ${planned} pairs): incomplete, ${error.replace(/\.$/, '')}`,
    error,
    planned,
  };
}
/** How many confirmation pairs fit in about 15% of the budget (at most 2 hours): 3 to 8. */
export const confirmationPairs = (hours: number, runMs: number) =>
  Math.max(
    3,
    Math.min(8, Math.floor(Math.min(0.15 * hours * 3_600_000, 7_200_000) / Math.max(1, 2 * runMs))),
  );
