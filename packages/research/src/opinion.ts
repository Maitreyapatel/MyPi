// A second opinion (0.31): a run's checker, another agent or model, reads a Build run's change once
// it makes acceptance pass. It says whether the change does what the goal asks, not only what the
// test checks. Its rounds are kept with the run (`tasks.opinion`), so a restart keeps the count.
import {
  agentRefLabel,
  errorMessage,
  truncate,
  type ConfirmationView,
  type OpinionRound,
  type TaskView,
} from '@mypi/shared';
import { git } from './git.js';
import type { RunContext } from './lane.js';

/** What the checker reads of a Build run's change. */
export interface OpinionInput {
  goal: string;
  /** The acceptance command. */
  acceptance: string;
  /** The end of the acceptance command's output, at most OPINION_OUTPUT_MAX characters. */
  output: string;
  /** The diff from the run's base to the commit it reads, cut at OPINION_DIFF_MAX characters. */
  diff: string;
}
/** What it answers: whether the change does what the goal asks, and why not. */
export interface OpinionAnswer {
  verdict: 'pass' | 'fail';
  reasons: string[];
}
/** What one review call spent. */
export interface ReviewUsage {
  input: number;
  output: number;
  cost: number;
}
/**
 * How a review call (the per-change critic, or the checker) reports what it spent and on which
 * model. The run counts it in its cost, and the board shows it as a row of role `critic`.
 */
export type Spent = (usage: ReviewUsage, model: string | null) => void;

export const OPINION_OUTPUT_MAX = 4_000;
export const OPINION_DIFF_MAX = 20_000;
/** The note of a kept change that makes acceptance pass while the second opinion disagrees. */
export const OPINION_DISAGREES = 'acceptance passes; the second opinion disagrees';
/** A Build run ends after this many rounds that say its change misses the goal. */
export const OPINION_MAX_FAILS = 3;
/** The title of the idea a disagreement queues; the reasons follow it. */
export const OPINION_FIX = 'Fix what the second opinion found';

/** Cut a diff to what the checker reads, with a line that says it was cut. */
export function cutDiff(diff: string, max = OPINION_DIFF_MAX): string {
  if (diff.length <= max) return diff;
  return `${diff.slice(0, max)}\n[The diff is cut here: ${diff.length - max} more characters are not shown.]`;
}
/** A review call's row on the board (role `critic`), and its cost in the run's. */
export function spentOn(
  ctx: Pick<RunContext, 'id' | 'store' | 'board'>,
  id: string,
  experiment: number | null,
): Spent {
  return (usage, model) => {
    ctx.board.startAgent({ id, task: ctx.id, role: 'critic', experiment, model });
    ctx.store.addUsage(ctx.id, usage);
    ctx.board.finishAgent(id, 'done', usage);
  };
}
/** The rounds that said the change misses the goal. */
export const failedRounds = (task: Pick<TaskView, 'opinion'>) =>
  (task.opinion ?? []).filter((r) => r.verdict === 'fail');
/** A round's first reason, as the end of a sentence. */
export const firstReason = (round: Pick<OpinionRound, 'reasons'>) =>
  (round.reasons[0] ?? 'it gave no reason').trim().replace(/\.+$/, '');
/**
 * Ask the run's checker whether the change from the run's base to `commit` does what the goal
 * asks. The round is kept with the run. A call that fails is a round of its own, never agreement.
 */
export async function askOpinion(
  ctx: RunContext,
  at: { experiment: number | null; commit: string; output: string },
): Promise<OpinionRound> {
  const task = ctx.store.get(ctx.id)!;
  const spent = spentOn(
    ctx,
    `${ctx.id.slice(0, 8)}-opinion-${at.experiment ?? 'end'}-${Date.now().toString(36)}`,
    at.experiment,
  );
  let model: string | null = null;
  let answer: Pick<OpinionRound, 'verdict' | 'reasons'>;
  try {
    if (!ctx.secondOpinion) throw new Error('this run has no way to ask its checker');
    const diff = task.baseCommit
      ? await git(task.repo, 'diff', task.baseCommit, at.commit).catch(
          (error: unknown) => `(The diff could not be read: ${errorMessage(error)})`,
        )
      : '';
    const input: OpinionInput = {
      goal: ctx.spec.goal,
      acceptance: ctx.spec.metric.command,
      output: at.output.slice(-OPINION_OUTPUT_MAX),
      diff: cutDiff(diff),
    };
    const said = await ctx.secondOpinion(
      input,
      (usage, used) => {
        model = used;
        spent(usage, used);
      },
      ctx.signal,
    );
    answer = { verdict: said.verdict, reasons: said.reasons };
  } catch (error) {
    answer = { verdict: 'error', reasons: [truncate(errorMessage(error), 300)] };
  }
  const round: OpinionRound = {
    at: Date.now(),
    experiment: at.experiment,
    commit: at.commit,
    ...answer,
    model,
  };
  ctx.store.addOpinion(ctx.id, round);
  ctx.emit('research.opinion', {
    n: round.experiment,
    verdict: round.verdict,
    reasons: round.reasons,
    model: round.model,
  });
  return round;
}
/**
 * Why a Build run with a checker ends now, or null: the person kept the change over its
 * objection, or three rounds said it misses the goal.
 */
export function opinionStop(task: Pick<TaskView, 'checker' | 'opinion'>): string | null {
  if (!task.checker) return null;
  if (task.opinion?.some((r) => r.verdict === 'kept')) return 'the acceptance command passes';
  const fails = failedRounds(task);
  return fails.length >= OPINION_MAX_FAILS
    ? `acceptance passes, but the second opinion says it misses the goal: ${firstReason(fails.at(-1)!)}`
    : null;
}
/**
 * A Build run's end check: the acceptance command 3 times on the best commit. With a checker
 * (`round` given), "confirmed" also needs its last word on that commit to agree, or the person to
 * have kept the change; a call that failed is said plainly, never taken as agreement.
 *
 * `unasked`: nobody asked for that checker (0.35). MyPi takes one by itself for a teammate's request, so
 * that it could not answer says nothing of the result. The evidence names the missing opinion.
 */
export function buildConfirmation(
  passed: number,
  round?: OpinionRound | null,
  unasked = false,
): ConfirmationView {
  const confirmation = (verdict: ConfirmationView['verdict'], line: string): ConfirmationView => ({
    pairs: [],
    effect: passed,
    relative: null,
    ci: [passed, passed],
    verdict,
    note: null,
    line,
  });
  if (passed !== 3)
    return confirmation(
      'not confirmed',
      `The acceptance command passed ${passed} of 3 times: flaky.`,
    );
  const silent = unasked && (!round || round.verdict === 'error');
  if (silent || round === undefined || round?.verdict === 'pass' || round?.verdict === 'kept')
    return confirmation('confirmed', 'The acceptance command passed 3 of 3 times: confirmed.');
  if (round?.verdict === 'fail')
    return confirmation(
      'not confirmed',
      `Acceptance passes, but the second opinion says it misses the goal: ${firstReason(round)}.`,
    );
  return confirmation(
    'not confirmed',
    round
      ? `The acceptance command passed 3 of 3 times, but the second opinion could not run: ${firstReason(round)}.`
      : 'The acceptance command passed 3 of 3 times, but the second opinion did not read it.',
  );
}
/** The report's word on the second opinion, after the check line; null without one. */
export function opinionSentence(task: Pick<TaskView, 'checker' | 'opinion'>): string | null {
  const last = task.opinion?.at(-1);
  if (!task.checker || !last) return null;
  const said =
    last.verdict === 'pass'
      ? 'agrees'
      : last.verdict === 'kept'
        ? 'kept by you over its objection'
        : last.verdict === 'fail'
          ? `disagrees: ${firstReason(last)}`
          : 'could not run';
  return `Second opinion (${agentRefLabel(last.model ?? task.checker)}): ${said}.`;
}
