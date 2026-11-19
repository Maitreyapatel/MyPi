import { truncate, type ExperimentStatus } from '@mypi/shared';
import { commitAll, commitOnto, diff, moveRef, resetTo } from './git.js';
import type { RunContext } from './lane.js';
import { measure, type Measurement } from './metric.js';
import { evidenceFor, nextStep, type Evidence } from './policy.js';
import { mean } from './rigor.js';
import type { MeasureWhere } from './measurements.js';
import { fmt } from './prompt.js';
import type { SandboxConfig } from './sandbox.js';
import type { Lane } from './store.js';

/** What the keep rule needs to know about one candidate (policy.ts decides). */
export const evidence = (ctx: RunContext, incumbent: number[], runs: number[]): Evidence =>
  evidenceFor(ctx.spec, ctx.noise, incumbent, runs);
/**
 * Measure a candidate, then ask the keep rule after each measurement: keep, discard, or measure
 * once more (a keep on one lucky run of a noisy metric is the most common false win).
 */
export async function measureCandidate(
  ctx: RunContext,
  sandbox: SandboxConfig,
  where: MeasureWhere,
  baseRuns: number[],
): Promise<{ m: Measurement; verdict: { keep: boolean; delta: number }; note: string | null }> {
  const options = (kind: 'experiment' | 'recheck') => ({
    ...ctx.retry,
    ...(ctx.record ? { onRun: ctx.record(kind, where) } : {}),
  });
  const m = await ctx.measureSlot(() =>
    measure(ctx.spec, sandbox, ctx.signal, options('experiment')),
  );
  if (!m.ok) return { m, verdict: { keep: false, delta: 0 }, note: null };
  let runs = m.runs;
  let passed = Boolean(m.passed);
  let output = m.output;
  const extra: number[] = [];
  let decision = nextStep(evidence(ctx, baseRuns, runs));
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
      };
    runs = [...runs, ...again.runs];
    extra.push(...again.runs);
    passed = Boolean(passed && again.passed);
    output = again.output;
    decision = nextStep(evidence(ctx, baseRuns, runs));
    ctx.emit('research.recheck', {
      n: where.experiment ?? null,
      first: m.mean,
      second: again.mean,
      keep: decision.step === 'keep',
    });
  }
  const keep = decision.step === 'keep';
  const measured: Measurement = extra.length ? { ...m, runs, mean: mean(runs), passed, output } : m;
  return {
    m: measured,
    verdict: { keep, delta: decision.delta },
    note:
      keep || !extra.length
        ? null
        : `looked better (${fmt(m.mean)}) but measured ${extra.map((v) => fmt(v)).join(', ')} on ${extra.length === 1 ? 'a second run' : 'more runs'}`,
  };
}
interface Merge {
  ok: boolean;
  passed?: boolean | undefined;
  commit?: string;
  metric?: number;
  runs?: number[];
  delta?: number;
  previous?: number | null;
  status?: ExperimentStatus;
  note: string | null;
}
/**
 * Put a winning change on the result branch. If another lane moved the branch meanwhile, the
 * change is re-applied on the new best and measured again (it must still help there).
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
    const message = `exp ${n}: ${truncate(hypothesis, 72)} (${fmt(cur.best)} → ${fmt(m.mean)})`;
    let runs = m.runs;
    let mean = m.mean!;
    let passed = m.passed;
    let commit: string | null;
    if (parent === base) commit = await commitAll(lane.path, message);
    else {
      const newer = ctx.store
        .experiments(ctx.id)
        .filter((e) => e.status === 'kept')
        .at(-1);
      const label = newer ? `#${newer.n}` : 'the newer best';
      const patch = await diff(lane.path, base);
      // Its own number was measured on the older best; the re-measure on top is in the report.
      const onTop = `exp ${n}: ${truncate(hypothesis, 72)} (on top of ${label})`;
      commit = await commitOnto(lane.path, parent, patch, onTop);
      if (!commit) return { ok: false, note: `did not apply on top of ${label}` };
      await resetTo(lane.path, commit);
      const { m: again, verdict } = await measureCandidate(
        ctx,
        sandbox,
        { commit, experiment: n },
        cur.bestRuns.length ? cur.bestRuns : [cur.best!],
      );
      if (!again.ok)
        return {
          ok: false,
          status: again.unavailable ? 'cancelled' : again.timedOut ? 'timeout' : 'crashed',
          note: `failed on top of ${label}: ${again.error}`,
        };
      if (!verdict.keep)
        return {
          ok: false,
          metric: again.mean!,
          note: `helped alone (${fmt(m.mean)}) but not on top of ${label} (${fmt(again.mean)})`,
        };
      runs = again.runs;
      mean = again.mean!;
      passed = again.passed;
    }
    if (!(await moveRef(lane.path, ctx.branch, commit, parent)))
      return { ok: false, note: 'the result branch changed outside MyPi' };
    ctx.store.update(ctx.id, {
      best: mean,
      bestRuns: runs,
      bestCommit: commit,
      kept: cur.kept + 1,
    });
    const previous = cur.best;
    return {
      ok: true,
      passed,
      commit,
      metric: mean,
      runs,
      previous,
      delta: previous === null ? 0 : mean - previous,
      note: null,
    };
  });
}
