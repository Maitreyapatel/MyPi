import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { counted, type Lane, type TaskRecord } from './store.js';
import type { CoordinatorDeps } from './coordinator.js';
import {
  errorMessage,
  readableNumbers,
  type ConfirmationView,
  type OpinionRound,
} from '@mypi/shared';
import { git, removeWorktree } from './git.js';
import { resetLane } from './lanes.js';
import { writeExploreReport, writeReport } from './journal.js';
import type { RunContext } from './lane.js';
import { measure } from './metric.js';
import { confirm, confirmationPairs, incomplete } from './rigor.js';
import { Measurements } from './measurements.js';
import { itemTable } from './per-item.js';
import { lacksTest } from './pull-request.js';
import { runTried, triedLessons, unsavedLessons } from './tried.js';
import { askOpinion, buildConfirmation } from './opinion.js';
import { endReason, nothingMeasured, unmeasured } from './ending.js';

/**
 * Before reporting, re-run the baseline and the best result alternately and test the difference,
 * so the report says whether the gain is real or within noise. Builds re-run the acceptance check.
 */
async function confirmResult(id: string, deps: CoordinatorDeps, ctx: RunContext, lane: Lane) {
  const { store } = deps;
  const task = store.get(id)!;
  const spec = task.spec!;
  const cal = task.calibration;
  if (!task.bestCommit || (spec.kind !== 'optimize' && spec.kind !== 'build')) return;
  if (spec.kind === 'optimize' && (!cal || cal.commit === task.bestCommit)) return;
  ctx.emit('research.focus', {});
  store.update(id, {
    focus: {
      headline: 'Confirming the result',
      narrative: 'Re-running the baseline and the best version alternately.',
      next: [],
      by: 'auto',
      at: Date.now(),
    },
  });
  const sandbox = ctx.sandbox(lane.path);
  const once = { ...spec, metric: { ...spec.metric, repeat: 1 } };
  const runMs = cal?.runMs ?? 60_000;
  const n = confirmationPairs(task.maxHours ?? spec.budget.hours, runMs);
  const run = async (commit: string) => {
    await resetLane(lane.path, commit, ctx.dir, spec.name);
    return measure(once, sandbox, ctx.signal, {
      ...ctx.retry,
      trusted: true,
      ...(ctx.record ? { onRun: ctx.record('confirm', { commit }) } : {}),
    });
  };
  if (spec.kind === 'build') {
    let passed = 0;
    let output = '';
    for (let i = 0; i < 3; i++) {
      const m = await run(task.bestCommit);
      if (m.passed) passed++;
      output = m.output;
    }
    // With a checker (0.31), its last word on the best commit counts too. It reads the best
    // commit now if no round has (acceptance passed at the start, or the run restarted), or if
    // the last round could not run: only a later round that agrees confirms the result.
    let round: OpinionRound | undefined;
    if (task.checker && passed === 3) {
      const last = store.get(id)!.opinion?.at(-1);
      round =
        last && last.commit === task.bestCommit && last.verdict !== 'error'
          ? last
          : await askOpinion(ctx, { experiment: null, commit: task.bestCommit, output });
    }
    // The commit the three runs measured (0.33): evidence names the code a check saw.
    const confirmation: ConfirmationView = {
      ...buildConfirmation(passed, round, !!task.request),
      commit: task.bestCommit,
      baseCommit: null,
    };
    store.update(id, { confirmation });
    ctx.emit('research.confirmed', { verdict: confirmation.verdict, line: confirmation.line });
    return;
  }
  const result = await runPairs(ctx, lane, task, n, []);
  store.update(id, { confirmation: result });
  ctx.emit('research.confirmed', { verdict: result.verdict, line: result.line });
}
/**
 * Measure baseline and best alternately for `n` more pairs, after `earlier` ones. A failed
 * measurement (after one retry) stops early: the pairs so far are kept with the error. The
 * result names the two commits it measured (0.33).
 */
export async function runPairs(
  ctx: Pick<RunContext, 'sandbox' | 'record' | 'retry' | 'signal' | 'dir'>,
  lane: Lane,
  task: TaskRecord,
  n: number,
  earlier: [number, number][],
): Promise<ConfirmationView> {
  const spec = task.spec!;
  const cal = task.calibration!;
  const best = task.bestCommit!;
  const sandbox = ctx.sandbox(lane.path);
  const once = { ...spec, metric: { ...spec.metric, repeat: 1 } };
  const pairs = [...earlier];
  const planned = earlier.length + n;
  const measured = { commit: best, baseCommit: cal.commit };
  const margin = spec.metric.minImprovement.percent
    ? (spec.metric.minImprovement.value / 100) * Math.abs(cal.mean)
    : spec.metric.minImprovement.value;
  for (let i = 0; i < n; i++) {
    const order = (earlier.length + i) % 2 ? [best, cal.commit] : [cal.commit, best];
    const results: Record<string, number> = {};
    for (const commit of order) {
      await resetLane(lane.path, commit, ctx.dir, spec.name);
      const m = await measure(once, sandbox, ctx.signal, {
        ...ctx.retry,
        trusted: true,
        ...(ctx.record ? { onRun: ctx.record('confirm', { commit }) } : {}),
      });
      if (!m.ok || m.mean === null)
        return {
          ...incomplete(
            pairs,
            planned,
            `the metric failed: ${m.error ?? 'no value'}`,
            spec.metric.direction,
            margin,
          ),
          ...measured,
        };
      results[commit] = m.mean;
    }
    pairs.push([results[cal.commit]!, results[best]!]);
  }
  return { ...confirm(pairs, spec.metric.direction, margin), ...measured };
}
/**
 * What you told the run's agents, as its report shows it. Nothing of it for a teammate's request (0.35):
 * its report goes into a pull request for them.
 */
const toldInReport = (deps: CoordinatorDeps, task: TaskRecord): string[] =>
  task.request
    ? []
    : deps.board
        .notes(task.id)
        .filter((n) => n.author === 'owner')
        .map((n) => n.text);
/** Lessons, report and cleanup. Uses its own time budget, so it also runs after a stop. */
export async function finish(
  id: string,
  deps: CoordinatorDeps,
  ctx: RunContext,
  lanes: Lane[],
  stopped: boolean,
): Promise<TaskRecord> {
  const { store } = deps;
  store.update(id, { state: 'finishing', agentsBusy: 0 });
  ctx.emit('research.state', { state: 'finishing' });
  if (!stopped && lanes[0])
    await confirmResult(id, deps, ctx, lanes[0]).catch((error: unknown) => {
      // Never lose the confirmation: keep what was measured and say what stopped it.
      const task = store.get(id)!;
      const spec = task.spec!;
      if (spec.kind !== 'optimize' || !task.calibration) return;
      const confirmation: ConfirmationView = {
        ...incomplete(
          task.confirmation?.pairs ?? [],
          confirmationPairs(task.maxHours ?? spec.budget.hours, task.calibration.runMs),
          `MyPi hit an error: ${errorMessage(error)}`,
          spec.metric.direction,
          0,
        ),
        commit: task.bestCommit,
        baseCommit: task.calibration.commit,
      };
      store.update(id, { confirmation });
      ctx.emit('research.confirmed', { verdict: confirmation.verdict, line: confirmation.line });
    });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3 * 60_000);
  let task = store.get(id)!;
  const experiments = store.experiments(id);
  await deps.plan?.finish?.(ctx).catch(() => {});
  // Of work for a teammate (0.35) nobody reads lessons of measuring or next ideas: no model is asked for them.
  const summary =
    deps.summarize && !task.request && experiments.some(counted)
      ? await deps
          .summarize(task, experiments, controller.signal, ctx.findings.list(id))
          .catch(() => ({ lessons: [] as string[], next: [] as string[], synthesis: '' }))
      : { lessons: [] as string[], next: [] as string[], synthesis: '' };
  clearTimeout(timer);
  // Kept so "Check again" can rewrite the report later without asking the model again.
  await writeFile(
    join(ctx.dir, 'summary.json'),
    JSON.stringify({ lessons: summary.lessons, next: summary.next }),
    { mode: 0o600 },
  ).catch(() => {});
  // Notes for recall (ADR 0009). An investigation's come from the model's summary, as before. An
  // Improve or Build run's are built by code from what it measured, and say so; the model's
  // lessons stay in the report only. A run that ends again saves each note once.
  if (deps.saveLessons) {
    const measured = task.kind !== 'explore';
    const lessons = unsavedLessons(
      store.db,
      id,
      measured ? triedLessons(runTried(store.db, id)) : summary.lessons,
    );
    if (lessons.length) await deps.saveLessons(task, lessons, measured).catch(() => {});
  }
  task = store.get(id)!;
  // Work for a teammate whose own test is not kept (0.35): its person reads whether the project got one.
  if (task.request && (await lacksTest(task).catch(() => false)))
    store.patchPull(id, { noTest: true });
  const diffStat =
    task.baseCommit && task.bestCommit && task.baseCommit !== task.bestCommit
      ? await git(task.repo, 'diff', '--stat', task.baseCommit, task.bestCommit).catch(() => '')
      : '';
  const report =
    task.spec?.kind === 'explore'
      ? await writeExploreReport(
          ctx.dir,
          task,
          experiments,
          ctx.findings.list(id),
          summary.synthesis ?? '',
        )
      : await writeReport(ctx.dir, task, experiments, {
          diffStat,
          items: task.spec?.metric.items
            ? itemTable(new Measurements(deps.board.db).list(id), task, experiments)
            : [],
          lessons: summary.lessons,
          nextIdeas: summary.next,
          notes: toldInReport(deps, task),
        });
  for (const lane of lanes) await removeWorktree(task.repo, lane.path);
  await git(task.repo, 'worktree', 'prune').catch(() => {});
  const final = store.get(id)!;
  const state = stopped || final.stopRequested ? 'stopped' : 'done';
  const change =
    final.baseline !== null && final.best !== null && final.baseline !== 0
      ? ` (${(((final.best - final.baseline) / Math.abs(final.baseline)) * 100).toFixed(1)}%)`
      : '';
  // The headline is for people (0.32): "62,907 → 52,820", not "62906.6 → 52820.1", and a best
  // never reads as a different start.
  const [from, to] = readableNumbers([final.baseline, final.best]).map((text) => text ?? '—');
  // No attempt measured (0.32): say why, not "X → X (0.0%)" after "no improvement".
  const why = unmeasured(final, experiments);
  const tried = experiments.filter(counted).length;
  store.update(id, {
    focus: {
      headline: why
        ? nothingMeasured(why)
        : `${state === 'done' ? 'Done' : 'Stopped'}: ${final.metricName ?? 'metric'} ${from} → ${to}${change}`,
      narrative: why
        ? `${tried === 1 ? 'The attempt' : `All ${tried} attempts`} ended before MyPi could measure a change (${endReason(final.stopReason ?? state, why)}).`
        : `${final.kept} of ${tried} experiments kept (${final.stopReason ?? state}). The result is on branch ${final.branch}.`,
      next: summary.next.slice(0, 3),
      by: 'auto',
      at: Date.now(),
    },
  });
  store.update(id, {
    state,
    ended: Date.now(),
    lanes: [],
    worktree: null,
    agentsBusy: 0,
    stopRequested: false,
  });
  ctx.emit('research.done', {
    state,
    report,
    best: final.best,
    baseline: final.baseline,
    kept: final.kept,
    experiments: experiments.filter(counted).length,
  });
  return store.get(id)!;
}
/**
 * "Check again" on a finished run: measure more baseline/best pairs, add them to the earlier ones,
 * rewrite the report, and put the run back in its finished state.
 */
export async function confirmAgain(
  id: string,
  deps: CoordinatorDeps,
  ctx: Pick<RunContext, 'sandbox' | 'record' | 'retry' | 'signal' | 'emit' | 'dir'>,
  lane: Lane,
): Promise<TaskRecord> {
  const { store } = deps;
  const task = store.get(id)!;
  const request = task.confirmRequest!;
  try {
    const earlier = task.confirmation?.pairs ?? [];
    const result = await runPairs(ctx, lane, task, request.pairs, earlier);
    store.update(id, { confirmation: result });
    ctx.emit('research.confirmed', { verdict: result.verdict, line: result.line, again: true });
    const after = store.get(id)!;
    const experiments = store.experiments(id);
    const summary = JSON.parse(
      await readFile(join(ctx.dir, 'summary.json'), 'utf8').catch(() => '{}'),
    ) as { lessons?: string[]; next?: string[] };
    const diffStat =
      after.baseCommit && after.bestCommit && after.baseCommit !== after.bestCommit
        ? await git(after.repo, 'diff', '--stat', after.baseCommit, after.bestCommit).catch(
            () => '',
          )
        : '';
    await writeReport(ctx.dir, after, experiments, {
      diffStat,
      lessons: summary.lessons ?? [],
      nextIdeas: summary.next ?? [],
      items: after.spec?.metric.items
        ? itemTable(new Measurements(deps.board.db).list(id), after, experiments)
        : [],
      notes: toldInReport(deps, after),
    });
  } finally {
    await removeWorktree(task.repo, lane.path).catch(() => {});
    await git(task.repo, 'worktree', 'prune').catch(() => {});
    store.update(id, {
      state: request.from,
      confirmRequest: null,
      lanes: [],
      worktree: null,
      agentsBusy: 0,
    });
    ctx.emit('research.state', { state: request.from });
  }
  return store.get(id)!;
}
