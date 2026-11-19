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

/** Which version a run measured: a commit, or an experiment's uncommitted change. */
const versionOf = (r: MeasureRow) =>
  r.commit ?? (r.experiment !== null ? `exp:${r.experiment}` : `run:${r.id}`);
/**
 * How the score relates to its per-task results on every run that has them: their sum, their
 * mean, or neither (then per-task noise says nothing about the score's noise).
 */
export function additive(rows: MeasureRow[]): 'sum' | 'mean' | null {
  const measured = rows.filter((r) => r.items && r.value !== null);
  if (!measured.length) return null;
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  const values = (r: MeasureRow) => Object.values(r.items!);
  if (
    measured.every((r) =>
      close(
        values(r).reduce((a, b) => a + b, 0),
        r.value!,
      ),
    )
  )
    return 'sum';
  if (measured.every((r) => close(mean(values(r)), r.value!))) return 'mean';
  return null;
}
/**
 * The score's noise estimated task by task: each task's spread between repeated runs of one
 * version, pooled, added up (Satterthwaite degrees of freedom). It uses far more of what the runs
 * say than the totals do, but it assumes tasks vary independently: a slow machine that slows every
 * task at once shows in the totals, not here. So the keep rule takes the larger of the two.
 */
export function itemNoise(rows: MeasureRow[]): { sd: number; df: number } | null {
  const kind = additive(rows);
  if (!kind) return null;
  const groups = new Map<string, Record<string, number>[]>();
  for (const r of rows)
    if (r.items && r.value !== null)
      groups.set(versionOf(r), [...(groups.get(versionOf(r)) ?? []), r.items]);
  const squares = new Map<string, number>();
  const dfs = new Map<string, number>();
  let tasks = 0;
  for (const runs of groups.values()) {
    if (runs.length < 2) continue;
    const names = new Set(runs.flatMap((r) => Object.keys(r)));
    tasks = Math.max(tasks, names.size);
    for (const name of names) {
      const v = runs.map((r) => r[name]).filter((x): x is number => x !== undefined);
      if (v.length < 2) continue;
      const m = mean(v);
      squares.set(name, (squares.get(name) ?? 0) + v.reduce((a, b) => a + (b - m) ** 2, 0));
      dfs.set(name, (dfs.get(name) ?? 0) + v.length - 1);
    }
  }
  if (!dfs.size) return null;
  const variances = [...dfs.keys()].map((n) => ({
    v: squares.get(n)! / dfs.get(n)!,
    df: dfs.get(n)!,
  }));
  const total = variances.reduce((a, x) => a + x.v, 0);
  const scale = kind === 'mean' ? 1 / Math.max(1, tasks) : 1;
  if (total === 0) return { sd: 0, df: Math.min(...variances.map((x) => x.df)) };
  const df = total ** 2 / variances.reduce((a, x) => a + x.v ** 2 / x.df, 0);
  return { sd: Math.sqrt(total) * scale, df: Math.floor(df) };
}
/**
 * What a candidate changed task by task against the version it was built on: "+2 on task #10
 * (no earlier version reached it), −1 on task #6". Names stay hidden unless `show` is set.
 */
export function itemChanges(
  rows: MeasureRow[],
  experiment: number,
  base: string,
  direction: 'minimize' | 'maximize',
  show: boolean,
  /** The experiment that made `base`, when base has no runs of its own (a noiseless metric). */
  chose: number | null = null,
): string | null {
  const standing = new Set(['calibration', 'best', 'canary', 'confirm']);
  const mine = rows.filter((r) => r.experiment === experiment && r.commit === null && r.items);
  const own = rows.filter((r) => r.commit === base && r.items && standing.has(r.kind));
  const before = own.length
    ? own
    : rows.filter((r) => chose !== null && r.experiment === chose && r.items);
  if (!mine.length || !before.length) return null;
  const sign = direction === 'minimize' ? -1 : 1;
  const names = [...new Set([...mine, ...before].flatMap((r) => Object.keys(r.items!)))].sort();
  const label = (name: string) => (show ? name : `task #${names.indexOf(name) + 1}`);
  const at = (set: MeasureRow[], name: string) =>
    set.map((r) => r.items![name]).filter((v): v is number => v !== undefined);
  const others = rows.filter((r) => r.items && r.experiment !== experiment);
  const changes = names
    .map((name) => {
      const c = at(mine, name);
      const b = at(before, name);
      if (!c.length || !b.length) return null;
      const d = sign * (mean(c) - mean(b));
      const seen = at(others, name).map((v) => sign * v);
      const beyond = seen.length > 0 && sign * mean(c) > Math.max(...seen);
      return { name, d, beyond };
    })
    .filter((x): x is { name: string; d: number; beyond: boolean } => x !== null && x.d !== 0)
    .sort((a, b) => Number(b.beyond) - Number(a.beyond) || Math.abs(b.d) - Math.abs(a.d))
    .slice(0, 4);
  if (!changes.length) return null;
  const f = (v: number) => `${v > 0 ? '+' : '−'}${Number(Math.abs(v).toPrecision(3))}`;
  return `per task: ${changes
    .map(
      (c) => `${f(c.d)} on ${label(c.name)}${c.beyond ? ' (no earlier version reached it)' : ''}`,
    )
    .join(', ')}`;
}
