// What a teammate's request (0.35, STEP3 A9) says where its project's people read it: the title, the commit
// and the report under the evidence card. They know nothing of attempts, metrics or noise, and need not.
import {
  agentLine,
  agentRefLabel,
  redact,
  workTitle,
  type EvidenceGap,
  type ExperimentView,
} from '@mypi/shared';
import { firstReason } from './opinion.js';
import { requestFolder } from './request.js';
import type { TaskRecord } from './store.js';

/** Said in place of what an agent wrote, when that told something only the agents may know. */
export const UNSAID = 'A change for the goal.';
/** The title for work a teammate asked for: as its plan had it when its person pressed Start. */
export const requestTitle = (task: Pick<TaskRecord, 'goal' | 'pull'>) =>
  task.pull?.title || workTitle(agentLine(task.goal));

/** Lines of at most so many characters, broken between words only. */
function wrapped(text: string, most: number): string {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= most)
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.join('\n');
}
/**
 * The commit of a kept change: the title, then what the agent said of it, whole. A code host reads a commit
 * too: `#12` in one closes that issue once it is merged, and `@name` calls somebody.
 */
export function requestCommit(task: Pick<TaskRecord, 'goal' | 'pull'>, said: string): string {
  const body = redact(agentLine(said))
    .replace(/#(?=\d)/g, 'no. ')
    .replace(/@(?=\w)/g, '');
  const title = requestTitle(task);
  return body && body !== UNSAID ? `${title}\n\n${wrapped(body, 72)}` : title;
}

/** One line of what somebody wrote, which opens and closes nothing of the page around it. */
const plain = (text: string) =>
  agentLine(text).replace(/<(?=\/?(?:details|summary)\b|!--)/gi, '&lt;');
const tried = (e: Pick<ExperimentView, 'hypothesis'>) =>
  plain(e.hypothesis ?? '').replace(/[.\s]+$/, '');
/** Why an attempt was not kept, in words that need nothing of the run. */
function whyNot({ status, note }: Pick<ExperimentView, 'status' | 'note'>): string {
  if (status === 'timeout') return 'it ran out of time';
  if (status === 'crashed') return 'it broke off';
  if (status === 'rejected') return 'it changed what it may not';
  if (note?.startsWith('broke the check')) return 'the project’s own tests failed with it';
  if (note === 'no changes') return 'it changed nothing';
  return 'it did not pass the check';
}
/** What another agent or model said of the result, for people who do not know the run. Null: nothing. */
function opinionOf({ checker, opinion }: Pick<TaskRecord, 'checker' | 'opinion'>): string | null {
  const last = opinion?.at(-1);
  if (!last || last.verdict === 'error') return null;
  const who = `A second opinion (${agentRefLabel(last.model ?? checker ?? 'pi')})`;
  if (last.verdict === 'pass') return `${who} agrees.`;
  return last.verdict === 'kept'
    ? `${who} did not agree, and the change was kept all the same.`
    : `${who} says it misses the goal: ${firstReason(last)}.`;
}
/** What nobody checked, as the evidence card names it. */
function notChecked(gap: EvidenceGap): string {
  if (gap.kind === 'check-not-run') return `\`${gap.command}\` did not run on this code.`;
  if (gap.kind === 'result-hidden') return `The result of \`${gap.command}\` is unknown.`;
  if (gap.kind === 'no-opinion') return 'Nobody gave a second opinion.';
  if (gap.kind === 'not-repeated') return 'It was not repeated on a second computer.';
  return 'No test was added or changed.';
}
/**
 * The report in the pull request of a teammate's request: what was asked, what changed, how it was checked,
 * what was tried and did not work, and what was not checked. A run's own report is about measuring.
 */
export function requestReport(
  task: Pick<
    TaskRecord,
    'name' | 'goal' | 'spec' | 'baseline' | 'confirmation' | 'opinion' | 'checker'
  >,
  experiments: readonly Pick<ExperimentView, 'status' | 'note' | 'hypothesis'>[],
  about: { diffStat: string; gaps: readonly EvidenceGap[] },
): string {
  const { spec } = task;
  const check = spec?.metric.command ?? '';
  const list = (lines: string[]) => lines.map((line) => `- ${line}`);
  const kept = experiments.filter((e) => e.status === 'kept');
  const said = kept.map((e) => plain(e.hypothesis ?? '')).filter((line) => line && line !== UNSAID);
  const failed = experiments.filter((e) =>
    ['discarded', 'rejected', 'timeout', 'crashed'].includes(e.status),
  );
  const before = task.baseline === 0 ? 'failed before the change, and ' : '';
  const passed = `${before}passed ${task.confirmation?.effect ?? 0} of 3 times at the end.`;
  const opinion = opinionOf(task);
  const part = (title: string, lines: string[]) => [`## ${title}`, '', ...lines, ''];
  return [
    ...part('What was asked', [plain(task.goal)]),
    ...part('What changed', [
      ...list(said),
      ...(about.diffStat ? [...(said.length ? [''] : []), '```', about.diffStat, '```'] : []),
    ]),
    ...part(
      'How it was checked',
      list([
        check.includes(requestFolder(task.name))
          ? `A small test written for this work ${passed} It is not part of the change.`
          : `\`${check}\` ${passed}`,
        ...(spec?.check ? [`\`${spec.check}\`, the project’s own tests, passed with it.`] : []),
        ...(opinion ? [plain(opinion)] : []),
      ]),
    ),
    ...part(
      'What was tried and did not work',
      failed.length
        ? list(failed.map((e) => `${tried(e) || 'An attempt'}: ${whyNot(e)}.`))
        : ['Nothing else was tried.'],
    ),
    ...(about.gaps.length ? part('What was not checked', list(about.gaps.map(notChecked))) : []),
  ]
    .join('\n')
    .trim();
}
