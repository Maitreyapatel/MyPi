import type { MeasureRow } from './measurements.js';
import { mean, noiseFloor } from './rigor.js';
import type { Spec } from './spec.js';

/** Run-to-run noise of the metric: a standard deviation and the degrees of freedom behind it. */
export interface Noise {
  sd: number;
  df: number;
  /** Identical repeated runs: the metric has no noise at all, so one run decides. */
  exact?: boolean | undefined;
}
/** The noise the keep rule uses, from a run's noise estimate (measurements.ts `noiseFrom`). */
export const noiseOf = (view: {
  used: number;
  usedDf?: number | undefined;
  exact?: boolean | undefined;
}): Noise => ({ sd: view.used, df: view.usedDf ?? Infinity, exact: view.exact });
/** What the keep rule knows about one candidate when it decides. */
export interface Evidence {
  direction: 'minimize' | 'maximize';
  /** The smallest gain that counts, as an absolute number (calibration sets it). */
  margin: number;
  /** Runs of the current best version. */
  incumbent: number[];
  /** Runs of the candidate so far. */
  candidate: number[];
  /** Run-to-run noise once calibrated; without it the spread of the runs decides. */
  noise?: Noise | undefined;
  /** Runs per measurement (calibration may raise it). */
  repeat: number;
  /**
   * A Build whose best passes, but whose second opinion disagreed with it (0.31): a change that is
   * no worse is kept, so the checker reads it again. A pass-or-fail test has no gain left to give.
   */
  reread?: boolean | undefined;
  /** Most runs one candidate may get. */
  maxRuns: number;
}
export type Step = 'keep' | 'discard' | 'measure';
export interface Decision {
  step: Step;
  /** Candidate minus best, as measured (its sign does not depend on the direction). */
  delta: number;
  /** The gain in the good direction. */
  gain: number;
  /** The smallest gain that would be kept with these runs. */
  bar: number;
}
const range = (values: number[]) =>
  values.length > 1 ? Math.max(...values) - Math.min(...values) : 0;

/** The smallest gain that counts for this spec, given the best version's mean. */
export function marginOf(spec: Spec, best: number): number {
  const min = spec.metric.minImprovement;
  return min.percent ? (min.value / 100) * Math.abs(best) : min.value;
}
/** What the keep rule needs to know about one candidate (the engine and the bench build it so). */
export function evidenceFor(
  spec: Spec,
  noise: Noise | undefined,
  incumbent: number[],
  candidate: number[],
): Evidence {
  return {
    direction: spec.metric.direction,
    margin: marginOf(spec, mean(incumbent)),
    incumbent,
    candidate,
    noise,
    repeat: spec.metric.repeat,
    maxRuns: maxRunsOf(spec),
  };
}
/**
 * Most runs one candidate may get: `max runs` in the spec, else 3 (or one more than the runs it
 * gets up front). `recheck: off` means one measurement decides.
 */
export function maxRunsOf(spec: Spec): number {
  if (spec.kind !== 'optimize' || spec.budget.recheck === false) return 1;
  return spec.budget.maxRuns ?? Math.max(3, spec.metric.repeat + 1);
}
/**
 * The keep rule, one run at a time. A candidate is kept when it beats the best by the minimum
 * improvement and by more than noise allows for these run counts (a one-sided 95% t bar, so a
 * noise level measured from few runs counts as uncertain). A keep needs at least two runs, unless
 * the metric has no noise at all: one lucky run is the most common false win. A change that looks
 * promising (at least half the bar) gets another run, up to `maxRuns`; others are dropped at once.
 */
export function nextStep(e: Evidence): Decision {
  const b = mean(e.incumbent);
  const c = mean(e.candidate);
  const gain = e.direction === 'minimize' ? b - c : c - b;
  const delta = c - b;
  // Invalid measurements or noise must never turn into a winning comparison. Check the derived
  // gain too: even finite inputs can overflow while averaging or subtracting.
  if (
    e.incumbent.length === 0 ||
    e.candidate.length === 0 ||
    !e.incumbent.every(Number.isFinite) ||
    !e.candidate.every(Number.isFinite) ||
    !Number.isFinite(gain) ||
    (e.noise !== undefined && (!Number.isFinite(e.noise.sd) || e.noise.sd < 0))
  )
    return { step: 'discard', delta, gain: 0, bar: Infinity };
  if (!e.noise) {
    if (e.reread && gain >= 0) return { step: 'keep', delta, gain, bar: 0 };
    // Not calibrated (builds): with repeats, the gain must beat the spread of both sets of runs.
    const spread = range(e.incumbent) + range(e.candidate);
    const keep = gain > 0 && gain >= e.margin && (e.repeat === 1 || gain > spread);
    return { step: keep ? 'keep' : 'discard', delta, gain, bar: Math.max(e.margin, spread) };
  }
  const exact = e.noise.sd === 0 && Boolean(e.noise.exact);
  const floor = noiseFloor(e.noise.sd, e.incumbent.length, e.candidate.length, e.noise.df);
  const bar = Math.max(e.margin, floor);
  const enough = exact || e.candidate.length >= 2 || e.maxRuns < 2;
  if (gain > 0 && gain >= bar && enough) return { step: 'keep', delta, gain, bar };
  if (gain > 0 && gain >= 0.5 * bar && e.candidate.length < e.maxRuns)
    return { step: 'measure', delta, gain, bar };
  return { step: 'discard', delta, gain, bar };
}
/** Runs that measure a version as it is, not as a candidate: baseline, firming, canary, confirmation. */
const STANDING = new Set(['calibration', 'best', 'canary', 'confirm']);
/**
 * The runs a candidate is compared against: those of the version it was built on, made after that
 * version was chosen (the latest 6). The runs that chose it are left out: picking the best of
 * several noisy measurements favours a lucky one, so they are biased high.
 */
export function incumbentRuns(rows: MeasureRow[], commit: string): number[] {
  return rows
    .filter((r) => r.commit === commit && r.value !== null && STANDING.has(r.kind))
    .slice(-6)
    .map((r) => r.value!);
}
