import {
  applyCalibration,
  calibrate,
  evidenceFor,
  nextStep,
  noiseOf,
  noiseFrom,
  parseSpec,
  type MeasureRow,
} from '@mypi/research';

/**
 * Layer 0 of the research bench: the first keep decision of a run, many thousand times, with the
 * engine's own calibration, noise estimate and keep rule (no git, no processes). It answers "how
 * often is a change that does nothing kept" and "how often is a real win kept".
 */
export type NoiseModel = 'normal' | 'tasks' | 'shock';
/** Per-task pass rates like a real agent benchmark (12 tasks, 2 trials each). */
export const TASK_RATES = [0.72, 0.03, 0.9, 0, 0.03, 0.16, 1, 1, 1, 0, 1, 0.94];
const TRIALS = 2;
/** Standard deviation of one run of the task benchmark's total. */
export const TASKS_SD = Math.sqrt(TASK_RATES.reduce((a, p) => a + TRIALS * p * (1 - p), 0));

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** One metric run: its value and per-task results; `gain` is added as an extra task. */
function draw(model: NoiseModel, gain: number, rand: () => number) {
  if (model === 'normal') {
    const g = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    return { value: gain + g, items: null };
  }
  // "shock": a quarter of runs are worse on every task at once (a slow machine, a busy service).
  const shock = model === 'shock' && rand() < 0.25 ? 0.35 : 0;
  const items: Record<string, number> = { gain };
  TASK_RATES.forEach((p, i) => {
    let n = 0;
    for (let k = 0; k < TRIALS; k++) if (rand() < Math.max(0, p - shock)) n++;
    items[`t${i + 1}`] = n;
  });
  return { value: Object.values(items).reduce((a, b) => a + b, 0), items };
}
const SPEC = (min: number) => `# Goal
x

# Metric
command: node m.js
direction: maximize
items: json:per_task
min improvement: ${min}

# Scope
editable: a

# Budget
experiments: 10
`;
const row = (id: number, commit: string, value: number, items: Record<string, number> | null) =>
  ({
    id,
    task: 't',
    at: id,
    kind: 'calibration',
    commit,
    experiment: null,
    value,
    ms: 1,
    error: null,
    items,
    notes: null,
  }) satisfies MeasureRow;

export interface PolicyCell {
  model: NoiseModel;
  calibration: number;
  /** The candidate's true gain, in standard deviations of one run. */
  effect: number;
  min: number;
  kept: number;
  runsPerChange: number;
}
/** Run `trials` first decisions and report how often the candidate was kept. */
export function simulatePolicy(
  model: NoiseModel,
  calibration: number,
  effect: number,
  trials: number,
  min = 0,
  seed = 1,
): PolicyCell {
  const rand = rng(seed * 7919 + calibration * 131 + Math.round(effect * 1000));
  const unit = model === 'normal' ? 1 : TASKS_SD;
  let kept = 0;
  let runs = 0;
  const parsed = parseSpec(SPEC(min), 'x.md');
  for (let t = 0; t < trials; t++) {
    const base = Array.from({ length: calibration }, () => draw(model, 0, rand));
    const values = base.map((b) => b.value);
    const spec = structuredClone(parsed);
    const cal = calibrate(values, spec.metric.minImprovement, 600_000, 'base');
    applyCalibration(spec, cal);
    const noise = noiseFrom(
      base.map((b, i) => row(i, 'base', b.value, b.items)),
      cal.sd,
      cal.df,
    );
    const candidate: number[] = [];
    const measureOnce = () => {
      candidate.push(draw(model, effect * unit, rand).value);
      runs++;
    };
    for (let r = 0; r < spec.metric.repeat; r++) measureOnce();
    for (;;) {
      const d = nextStep(evidenceFor(spec, noiseOf(noise), values, candidate));
      if (d.step === 'measure') measureOnce();
      else {
        if (d.step === 'keep') kept++;
        break;
      }
    }
  }
  return { model, calibration, effect, min, kept: kept / trials, runsPerChange: runs / trials };
}
