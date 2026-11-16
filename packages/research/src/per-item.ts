import type { ExperimentView, ItemRow } from '@mypi/shared';
import type { MeasureRow } from './measurements.js';
import { mean } from './rigor.js';
import type { TaskRecord } from './store.js';

/**
 * Per-item results across the run: each item's baseline (calibration runs), its value on the
 * current best version, its range, and whether it ever changed.
 */
export function itemTable(
  rows: MeasureRow[],
  task: Pick<TaskRecord, 'bestCommit' | 'calibration'>,
  experiments: ExperimentView[],
): ItemRow[] {
  const measured = rows.filter((r) => r.items);
  if (!measured.length) return [];
  const calibration = task.calibration?.commit ?? null;
  // A kept change was measured before it was committed: its runs carry the experiment number.
  const keptN = experiments.find((e) => e.commit && e.commit === task.bestCommit)?.n ?? null;
  const isBase = (r: MeasureRow) =>
    r.kind === 'calibration' || (calibration !== null && r.commit === calibration);
  const isBest = (r: MeasureRow) =>
    task.bestCommit === calibration
      ? isBase(r)
      : r.commit === task.bestCommit || (keptN !== null && r.experiment === keptN);
  const names = new Set(measured.flatMap((r) => Object.keys(r.items!)));
  return [...names]
    .map((name) => {
      const values = (keep: (r: MeasureRow) => boolean) =>
        measured.filter((r) => keep(r) && name in r.items!).map((r) => r.items![name]!);
      const all = values(() => true);
      const base = values(isBase);
      const best = values(isBest);
      return {
        name,
        baseline: base.length ? mean(base) : null,
        best: best.length ? mean(best) : null,
        latest: all.at(-1) ?? null,
        min: Math.min(...all),
        max: Math.max(...all),
        runs: all.length,
        constant: all.every((v) => v === all[0]),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
/** The latest notes the metric wrote, newest last, one per measurement. */
export function metricNotes(rows: MeasureRow[], limit = 5) {
  return rows
    .filter((r) => r.notes)
    .slice(-limit)
    .map((r) => ({ at: r.at, experiment: r.experiment, text: r.notes! }));
}
/** One short line for reports and prompts: the items that never changed. */
export function constantItems(items: ItemRow[]): string | null {
  const constant = items.filter((i) => i.constant && i.runs > 1);
  if (!constant.length) return null;
  const names = constant.map((i) => i.name);
  return `${constant.length} of ${items.length} items never changed: ${names.slice(0, 12).join(', ')}${names.length > 12 ? ', …' : ''}.`;
}
