import { mean, noiseFloor } from './rigor.js';
import type { Spec } from './spec.js';

/** Run-to-run noise of the metric: a standard deviation and the degrees of freedom behind it. */
export interface Noise {
  sd: number;
  df: number;
}
/** The noise the keep rule uses, from a run's noise estimate (measurements.ts `noiseFrom`). */
export const noiseOf = (view: { used: number }): Noise => ({ sd: view.used, df: Infinity });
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
/** Most runs one candidate may get: a second run checks a keep made on one run. */
export function maxRunsOf(spec: Spec): number {
  return spec.kind === 'optimize' && spec.budget.recheck !== false ? 2 : 1;
}
/**
 * The keep rule, one run at a time. A candidate is kept only if it beats the best by the minimum
 * improvement and by more than noise allows for these run counts. A keep made on a single run of
 * a noisy metric is measured once more first: a lucky first run is the most common false win.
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
  const spread = range(e.incumbent) + range(e.candidate);
  const floor = e.noise
    ? noiseFloor(e.noise.sd, e.incumbent.length, e.candidate.length)
    : e.repeat === 1
      ? 0
      : spread;
  const bar = Math.max(e.margin, floor);
  const keep =
    gain > 0 && gain >= e.margin && (e.noise ? gain >= floor : e.repeat === 1 || gain > spread);
  if (keep && e.candidate.length < 2 && e.maxRuns >= 2 && (e.noise?.sd ?? 0) > 0)
    return { step: 'measure', delta, gain, bar };
  return { step: keep ? 'keep' : 'discard', delta, gain, bar };
}
