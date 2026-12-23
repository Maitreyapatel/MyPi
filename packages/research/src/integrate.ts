import { truncate, type ExperimentDecision, type ExperimentStatus } from '@mypi/shared';
import { commitAll, commitOnto, diff, moveRef } from './git.js';
import { resetLane } from './lanes.js';
import type { RunContext } from './lane.js';
import { measure, type Measurement } from './metric.js';
import { Measurements, type MeasureWhere } from './measurements.js';
import { evidenceFor, incumbentRuns, nextStep, type Decision, type Evidence } from './policy.js';
import { fmt } from './prompt.js';
import { requestCommit } from './request-words.js';
import { mean } from './rigor.js';
import type { SandboxConfig } from './sandbox.js';
import type { Lane } from './store.js';

/** What the keep rule needs to know about one candidate (policy.ts decides). */
export const evidence = (ctx: RunContext, incumbent: number[], runs: number[]): Evidence => ({
  ...evidenceFor(ctx.spec, ctx.noise, incumbent, runs),
  ...(rereads(ctx) ? { reread: true } : {}),
});
/**
 * A Build run whose checker's last word on its best commit was a disagreement (0.31). Its fix
 * passes acceptance just as the best does, so the keep rule takes a change that is no worse.
 */
function rereads(ctx: RunContext): boolean {
  if (ctx.spec.kind !== 'build') return false;
  const task = ctx.store.get(ctx.id);
  const last = task?.opinion?.at(-1);
  return Boolean(task?.checker && last?.verdict === 'fail' && last.commit === task.bestCommit);
}
/**
 * The runs of version `commit` that a candidate built on it is compared against: its standing
 * runs (firming, canary, confirmation, baseline), else the runs that chose it.
 */
export function incumbentOf(ctx: RunContext, commit: string): number[] {
  const runs = ctx.record ? incumbentRuns(new Measurements(ctx.board.db).list(ctx.id), commit) : [];
  if (runs.length) return runs;
  const task = ctx.store.get(ctx.id)!;
  const chosen =
    commit === task.bestCommit
      ? task.bestRuns
      : (ctx.store.experiments(ctx.id).find((e) => e.status === 'kept' && e.commit === commit)
          ?.runs ?? (task.calibration?.commit === commit ? task.calibration.runs : []));
  return chosen.length ? chosen : [task.best!];
}
/** "15, 16 vs 13.5 (3 runs): +2, needed +2.4 (±1, 6 df)": what a decision was based on. */
export function decisionLine(ctx: RunContext, runs: number[], base: number[], d: Decision): string {
  const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))}`;
  const noise = ctx.noise
    ? ` (±${fmt(ctx.noise.sd)}, ${Number.isFinite(ctx.noise.df) ? `${ctx.noise.df} df` : 'known'})`
    : '';
  const bar = Number.isFinite(d.bar) ? `, needed ${signed(d.bar)}${noise}` : '';
  const counted = `${base.length} run${base.length === 1 ? '' : 's'}`;
  return `${runs.map((v) => fmt(v)).join(', ')} vs ${fmt(mean(base))} (${counted}): ${signed(d.gain)}${bar}`;
}
const finite = (value: number) => (Number.isFinite(value) ? value : null);
/** A final decision as it is stored with its attempt (numbers that are not finite become null). */
const stored = (d: Decision, runs: number[], base: number[]): ExperimentDecision => ({
  step: d.step === 'keep' ? 'keep' : 'discard',
  gain: finite(d.gain) ?? 0,
  bar: finite(d.bar),
  delta: finite(d.delta),
  runs: runs.length,
  baseRuns: base.length,
});
/**
 * Measure a candidate, then ask the keep rule after each measurement: keep, discard, or measure
 * once more (a keep on one lucky run of a noisy metric is the most common false win). `decision`
 * is the rule's last word, to store with the attempt; null when a measurement failed.
 */
export async function measureCandidate(
  ctx: RunContext,
  sandbox: SandboxConfig,
  where: MeasureWhere,
  /** The best version's runs, looked up at each decision (firming may add runs meanwhile). */
  incumbent: () => number[],
): Promise<{
  m: Measurement;
  verdict: { keep: boolean; delta: number };
  note: string | null;
  decision: ExperimentDecision | null;
}> {
  const options = (kind: 'experiment' | 'recheck') => ({
    ...ctx.retry,
    ...(ctx.record ? { onRun: ctx.record(kind, where) } : {}),
  });
  const m = await ctx.measureSlot(() =>
    measure(ctx.spec, sandbox, ctx.signal, options('experiment')),
  );
  if (!m.ok) return { m, verdict: { keep: false, delta: 0 }, note: null, decision: null };
  let runs = m.runs;
  let passed = Boolean(m.passed);
  let output = m.output;
  const extra: number[] = [];
  let decision = nextStep(evidence(ctx, incumbent(), runs));
  const once = { ...ctx.spec, metric: { ...ctx.spec.metric, repeat: 1 } };
  while (decision.step === 'measure') {
    const again = await ctx.measureSlot(() =>
      measure(once, sandbox, ctx.signal, options('recheck')),
    );
    if (!again.ok)
      return {
        m: {
          ...again,
          error: `${extra.length ? 'a repeat run' : 'the second run'} failed: ${again.error}`,
        },
        verdict: { keep: false, delta: 0 },
        note: null,
        decision: null,
      };
    runs = [...runs, ...again.runs];
    extra.push(...again.runs);
    passed = Boolean(passed && again.passed);
    output = again.output;
    decision = nextStep(evidence(ctx, incumbent(), runs));
    ctx.emit('research.recheck', {
      n: where.experiment ?? null,
      first: m.mean,
      second: again.mean,
      keep: decision.step === 'keep',
    });
  }
  const keep = decision.step === 'keep';
  const measured: Measurement = extra.length ? { ...m, runs, mean: mean(runs), passed, output } : m;
  const base = incumbent();
  const why = decisionLine(ctx, runs, base, decision);
  return {
    m: measured,
    verdict: { keep, delta: decision.delta },
    note: keep
      ? null
      : extra.length
        ? `looked better (${fmt(m.mean)}) but measured ${extra.map((v) => fmt(v)).join(', ')} on ${extra.length === 1 ? 'a second run' : 'more runs'}: ${why}`
        : why,
    decision: stored(decision, runs, base),
  };
}
interface Merge {
  ok: boolean;
  passed?: boolean | undefined;
  /** What the metric printed on its last run of the kept version (0.31: the checker reads it). */
  output?: string;
  commit?: string;
  metric?: number;
  runs?: number[];
  delta?: number;
  previous?: number | null;
  status?: ExperimentStatus;
  note: string | null;
  /** The decision of the measurement on top of a newer best, when there was one. */
  decision?: ExperimentDecision | undefined;
}
/**
 * Put a winning change on the result branch. If another lane moved the branch meanwhile, the
 * change is re-applied on the new best and measured again (it must still help there). Then the
 * new best is measured again (firmed up): the runs that chose it favour a lucky one.
 */
export function integrate(
  ctx: RunContext,
  lane: Lane,
  n: number,
  base: string,
  hypothesis: string,
  m: Measurement,
  sandbox: SandboxConfig,
): Promise<Merge> {
  return ctx.integrate(async () => {
    const cur = ctx.store.get(ctx.id)!;
    const parent = cur.bestCommit!;
    // The project's people read it: of a teammate's request (0.35) it says the work, and nothing of a run.
    const asked = cur.request ? requestCommit(cur, hypothesis) : null;
    const message =
      asked ?? `exp ${n}: ${truncate(hypothesis, 72)} (${fmt(cur.best)} → ${fmt(m.mean)})`;
    let runs = m.runs;
    let value = m.mean!;
    let passed = m.passed;
    let output = m.output;
    let commit: string | null;
    let decision: ExperimentDecision | undefined;
    if (parent === base) commit = await commitAll(lane.path, message);
    else {
      const newer = ctx.store
        .experiments(ctx.id)
        .filter((e) => e.status === 'kept')
        .at(-1);
      const label = newer ? `#${newer.n}` : 'the newer best';
      const patch = await diff(lane.path, base);
      // Its own number was measured on the older best; the re-measure on top is in the report.
      const onTop = asked ?? `exp ${n}: ${truncate(hypothesis, 72)} (on top of ${label})`;
      commit = await commitOnto(lane.path, parent, patch, onTop);
      if (!commit) return { ok: false, note: `did not apply on top of ${label}` };
      await resetLane(lane.path, commit, ctx.dir, ctx.spec.name);
      const {
        m: again,
        verdict,
        decision: decided,
      } = await measureCandidate(ctx, sandbox, { commit, experiment: n }, () =>
        incumbentOf(ctx, parent),
      );
      if (!again.ok)
        return {
          ok: false,
          status: again.unavailable ? 'cancelled' : again.timedOut ? 'timeout' : 'crashed',
          note: `failed on top of ${label}: ${again.error}`,
        };
      // From here the attempt is judged by this measurement, so its decision is the one stored.
      decision = decided ?? undefined;
      if (!verdict.keep)
        return {
          ok: false,
          metric: again.mean!,
          note: `helped alone (${fmt(m.mean)}) but not on top of ${label} (${fmt(again.mean)})`,
          decision,
        };
      runs = again.runs;
      value = again.mean!;
      passed = again.passed;
      output = again.output;
    }
    if (!(await moveRef(lane.path, ctx.branch, commit, parent)))
      return { ok: false, note: 'the result branch changed outside MyPi', decision };
    ctx.store.update(ctx.id, {
      best: value,
      bestRuns: runs,
      bestCommit: commit,
      kept: cur.kept + 1,
    });
    // Later changes are compared against these fresh runs, and "best" is their mean.
    const firm = await firmUp(ctx, sandbox, commit, n, value);
    if (firm.length) ctx.store.update(ctx.id, { best: mean(firm), bestRuns: firm });
    const previous = cur.best;
    return {
      ok: true,
      passed,
      output,
      commit,
      metric: value,
      runs,
      previous,
      delta: previous === null ? 0 : value - previous,
      note: null,
      decision,
    };
  });
}
/**
 * Measure a newly kept version max(2, repeat) times, unless the metric has no noise at all. With
 * a failed run the runs that chose it stand.
 */
async function firmUp(
  ctx: RunContext,
  sandbox: SandboxConfig,
  commit: string,
  n: number,
  selected: number,
): Promise<number[]> {
  if (ctx.spec.kind !== 'optimize' || !ctx.noise || (ctx.noise.sd === 0 && ctx.noise.exact))
    return [];
  const times = Math.max(2, ctx.spec.metric.repeat);
  const spec = { ...ctx.spec, metric: { ...ctx.spec.metric, repeat: times } };
  const m = await ctx.measureSlot(() =>
    measure(spec, sandbox, ctx.signal, {
      ...ctx.retry,
      trusted: true,
      ...(ctx.record ? { onRun: ctx.record('best', { commit }) } : {}),
    }),
  );
  if (!m.ok) return [];
  ctx.emit('research.firmed', { n, selected, again: m.mean, runs: m.runs.length });
  return m.runs;
}
