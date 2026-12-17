import type { DatabaseSync } from 'node:sqlite';
import type { NoiseView } from '@mypi/shared';
import type { MetricRun } from './metric.js';
import { itemNoise } from './per-item.js';
import { pooledNoise } from './rigor.js';

/** Why a metric run happened. `watch` (0.31): a watch measured it; `task` is the watch's id. */
export type MeasureKind =
  | 'calibration'
  | 'best'
  | 'canary'
  | 'experiment'
  | 'recheck'
  | 'confirm'
  | 'watch';
/** Which version was measured: a commit, or an experiment's uncommitted change. */
export interface MeasureWhere {
  commit?: string | null;
  experiment?: number | null;
}
export interface MeasureRow {
  id: number;
  task: string;
  at: number;
  kind: MeasureKind;
  commit: string | null;
  experiment: number | null;
  value: number | null;
  ms: number | null;
  error: string | null;
  items: Record<string, number> | null;
  notes: string | null;
}
type Row = Record<string, unknown>;
const toRow = (r: Row): MeasureRow => ({
  id: Number(r.id),
  task: String(r.task),
  at: Number(r.at),
  kind: r.kind as MeasureKind,
  commit: (r.commit_sha as string | null) ?? null,
  experiment: r.experiment === null ? null : Number(r.experiment),
  value: r.value === null ? null : Number(r.value),
  ms: r.ms === null ? null : Number(r.ms),
  error: (r.error as string | null) ?? null,
  items: r.items ? (JSON.parse(String(r.items)) as Record<string, number>) : null,
  notes: (r.notes as string | null) ?? null,
});

/** Every metric run of a research run, as it happened (failed runs included). */
export class Measurements {
  constructor(readonly db: DatabaseSync) {}
  record(
    task: string,
    kind: MeasureKind,
    where: MeasureWhere,
    run: MetricRun,
    extra: { items?: Record<string, number> | null; notes?: string | null } = {},
  ): number {
    const result = this.db
      .prepare(
        `INSERT INTO measurements(task, at, kind, commit_sha, experiment, value, ms, error, items, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task,
        Date.now(),
        kind,
        where.commit ?? null,
        where.experiment ?? null,
        run.value,
        Math.round(run.ms),
        run.error,
        extra.items ? JSON.stringify(extra.items) : null,
        extra.notes ?? null,
      );
    return Number(result.lastInsertRowid);
  }
  /** Forget a run's measurements (a run restarted from scratch after an early failure). */
  clear(task: string) {
    this.db.prepare('DELETE FROM measurements WHERE task = ?').run(task);
  }
  list(task: string): MeasureRow[] {
    return (
      this.db.prepare('SELECT * FROM measurements WHERE task = ? ORDER BY id').all(task) as Row[]
    ).map(toRow);
  }
  /** Successful runs of one kind on one commit (calibration runs to reuse on resume). */
  saved(task: string, kind: MeasureKind, commit: string): MeasureRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM measurements WHERE task = ? AND kind = ? AND commit_sha = ? AND value IS NOT NULL ORDER BY id`,
        )
        .all(task, kind, commit) as Row[]
    ).map(toRow);
  }
}

/**
 * Noise from every version measured more than once: runs are grouped by commit, or by experiment
 * for a change that was never committed. The keep rule never uses less than the calibration said.
 * Zero noise is trusted only after five identical observations (4 degrees of freedom), per-task
 * results included: three identical runs happen by chance on pass/fail benchmarks.
 */
export function noiseFrom(rows: MeasureRow[], calibrationSd: number, calibrationDf = 0): NoiseView {
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    if (r.value === null) continue;
    const key = r.commit ?? (r.experiment !== null ? `exp:${r.experiment}` : `run:${r.id}`);
    groups.set(key, [...(groups.get(key) ?? []), r.value]);
  }
  const pooled = pooledNoise([...groups.values()]);
  const fromRun = pooled.df > 0 && pooled.sd > calibrationSd;
  const total = fromRun ? pooled.sd : calibrationSd;
  const totalDf = Math.max(calibrationDf, pooled.df);
  // Task by task says more about the noise (more degrees of freedom), but only the larger of the
  // two estimates is safe when tasks can vary together.
  const tasks = itemNoise(rows);
  const byTasks = tasks !== null && tasks.sd > total;
  const used = byTasks ? tasks.sd : total;
  return {
    ...pooled,
    calibrationSd,
    used,
    usedDf: byTasks ? tasks.df : totalDf,
    source: byTasks ? 'tasks' : fromRun ? 'pooled' : 'baseline',
    exact: used === 0 && totalDf >= 4 && (tasks === null || tasks.sd === 0),
  };
}
