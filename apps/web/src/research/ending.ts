// How a finished Improve or Build run ended (0.32, STEP6 R6), for the "What next" on its Overview.
import type { TaskView } from '@mypi/shared';

/**
 * - `gain`: it kept a change, and its check again did not say otherwise: merge it, watch it.
 * - `none`: nothing kept, or what it kept was not confirmed: the honest line, another goal.
 * - `objected`: a Build whose acceptance passed every time, but its second opinion did not agree.
 */
export type Ending = 'gain' | 'none' | 'objected';
export function endingOf(
  task: Pick<TaskView, 'state' | 'kind' | 'kept' | 'confirmation' | 'checker'>,
): Ending | null {
  if (task.state !== 'done' && task.state !== 'stopped') return null;
  if (task.kind !== 'optimize' && task.kind !== 'build') return null;
  const c = task.confirmation;
  // A Build's check again counts its passes in `effect` (buildConfirmation): three of three passed,
  // so the second opinion is what did not confirm it.
  if (task.kind === 'build' && task.checker && c?.verdict === 'not confirmed' && c.effect === 3)
    return 'objected';
  if (task.kept > 0 && c?.verdict !== 'not confirmed' && c?.verdict !== 'worse') return 'gain';
  return 'none';
}
/** The report's first line under "What worked": "Nothing beat the baseline.", or null. */
export function whatWorked(report: string | null): string | null {
  const section = report?.split(/^## What worked\s*$/m)[1];
  const line = section?.split('\n').find((l) => l.startsWith('- '));
  return line ? line.slice(2).trim() : null;
}
/**
 * The command that opens a pull request with the run's evidence card first (0.33, STEP1 E9), for
 * "What next" beside the merge line: only where there is a line to merge, a kept change on its
 * branch, as `mypi research pr` needs. The run goes by its name, or by its id where a newer run
 * has that name: the command takes the newest of a name.
 */
export function pullRequestCommand(
  task: Pick<TaskView, 'id' | 'name' | 'created' | 'branch' | 'state' | 'kind' | 'kept'> &
    Pick<TaskView, 'confirmation' | 'checker'>,
  tasks: readonly Pick<TaskView, 'id' | 'name' | 'created'>[] = [],
): string | null {
  if (endingOf(task) !== 'gain' || !task.branch) return null;
  const newer = tasks.some(
    (t) => t.id !== task.id && t.name === task.name && t.created > task.created,
  );
  const ref = newer ? task.id.slice(0, 8) : task.name;
  return `mypi research pr ${/^[\w.-]+$/.test(ref) ? ref : `'${ref.replace(/'/g, `'\\''`)}'`}`;
}
