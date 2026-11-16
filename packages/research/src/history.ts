import { existsSync, readFileSync } from 'node:fs';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { truncate, type ExperimentView } from '@mypi/shared';
import { git } from './git.js';
import { fmt } from './prompt.js';
import { counted, type TaskStore } from './store.js';

/** An experiment's change: the saved patch of a discarded one, or the commit of a kept one. */
export async function experimentDiff(
  repo: string,
  e: ExperimentView,
  format = '',
): Promise<string> {
  if (e.patchPath && existsSync(e.patchPath)) return readFileSync(e.patchPath, 'utf8');
  if (e.commit) return git(repo, 'show', `--format=${format}`, e.commit).catch(() => '');
  return '';
}
const runs = (e: ExperimentView) =>
  e.runs && e.runs.length > 1 ? ` (runs ${e.runs.map((r) => fmt(r)).join(', ')})` : '';
/** One finished experiment as text: result, note, hypothesis, summary and its diff. */
export async function experimentDetail(repo: string, e: ExperimentView, max = 6000) {
  const diff = await experimentDiff(repo, e);
  return truncate(
    `#${e.n} ${e.status} ${fmt(e.metric)}${runs(e)}${e.note ? ` (${e.note})` : ''}\nHypothesis: ${e.hypothesis ?? '—'}\nSummary: ${e.summary ?? '—'}\n${diff || '(no change was saved)'}`,
    max,
  );
}
/** One line per finished experiment, newest last. */
export function experimentList(experiments: ExperimentView[], limit = 40): string {
  const done = experiments.filter(counted).slice(-limit);
  if (!done.length) return 'No finished experiments yet.';
  return done
    .map(
      (e) =>
        `#${e.n} ${e.status}${e.metric !== null ? ` ${fmt(e.metric)}` : ''}${e.idea !== null ? ` [idea ${e.idea}]` : ''}: ${truncate(e.hypothesis ?? e.note ?? '', 160)}`,
    )
    .join('\n');
}
/** Read-only tool for experiment agents: list finished experiments, or read one with its diff. */
export function pastExperimentsTool(store: TaskStore, task: string, repo: string): ToolDefinition {
  return defineTool({
    name: 'past_experiments',
    label: 'Past experiments',
    description:
      'List the finished experiments of this run, or read one (its result, summary and diff) by number. Use it to build on earlier attempts instead of repeating them.',
    parameters: Type.Object({
      n: Type.Optional(Type.Number({ description: 'Experiment number to read in full.' })),
    }),
    async execute(_id, params) {
      const all = store.experiments(task);
      const text =
        params.n === undefined
          ? experimentList(all)
          : await (async () => {
              const e = all.find((x) => x.n === params.n && counted(x));
              return e ? experimentDetail(repo, e) : `No finished experiment #${params.n}.`;
            })();
      return { content: [{ type: 'text', text }], details: undefined };
    },
  }) as unknown as ToolDefinition;
}
