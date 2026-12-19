import { startToBest, truncate, type ExperimentView, type Focus } from '@mypi/shared';
import { fmt } from './lane.js';
import { opinionStop } from './opinion.js';
import { counted, type TaskRecord } from './store.js';

/** Why a run should stop now (budget, plateau, cost, a passing build), or null. */
export function budgetReason(
  task: TaskRecord,
  history: ExperimentView[],
  running: number,
): string | null {
  const spec = task.spec!;
  if (spec.kind === 'build') {
    if (task.stopReason === 'the acceptance command already passes') return task.stopReason;
    if (history.some((e) => e.status === 'kept' && e.note === 'acceptance passes'))
      return 'the acceptance command passes';
    // With a second opinion (0.31): you kept a change over its objection, or it disagreed 3 times.
    const opinion = opinionStop(task);
    if (opinion) return opinion;
  }
  // A met goal ends like a spent budget: running experiments finish, then the end-of-run check.
  if (task.stopReason?.startsWith('the lead finished')) return task.stopReason;
  const target = spec.metric.target;
  const best = task.best;
  if (target !== undefined && best !== null)
    if (spec.metric.direction === 'minimize' ? best <= target : best >= target)
      return `reached the target ${fmt(target)}`;
  const done = history.filter(counted);
  const max = task.maxExperiments ?? spec.budget.experiments;
  if (done.length >= max) return `finished ${max} experiments`;
  const hours = task.maxHours ?? spec.budget.hours;
  if (task.activeMs >= hours * 3_600_000) return `reached the ${hours}h time limit`;
  let streak = 0;
  for (const e of [...done].reverse()) {
    if (e.status === 'kept') break;
    streak++;
  }
  // Pending final experiments may break a plateau, but must not hide time or cost limits.
  if (done.length + running < max && streak >= spec.budget.plateau)
    return `no improvement in ${spec.budget.plateau} experiments`;
  if (spec.budget.costUsd && task.cost >= spec.budget.costUsd)
    return `reached the $${spec.budget.costUsd} cost limit`;
  return null;
}
export function autoFocus(
  task: TaskRecord,
  history: ExperimentView[],
  busy: number,
  note?: string,
): Focus {
  const kept = history.filter((e) => e.status === 'kept');
  const last = history.filter(counted).at(-1);
  const change =
    task.baseline !== null && task.best !== null && task.baseline !== 0
      ? ` (${(((task.best - task.baseline) / Math.abs(task.baseline)) * 100).toFixed(1)}%)`
      : '';
  const working = busy ? `${busy} agent${busy === 1 ? '' : 's'} working` : 'Waiting';
  // The headline is for people (0.32), as the Done one is: 14,215,300, not 14215300.
  const headline =
    note ??
    (task.kind === 'explore'
      ? `${working} · ${history.reduce((n, e) => n + (e.status === 'kept' ? (e.metric ?? 0) : 0), 0)} findings so far`
      : `${working} · ${task.metricName ?? 'metric'} ${startToBest(task.baseline, task.best)}${change}`);
  const narrative = [
    kept.length
      ? `Last improvement: #${kept.at(-1)!.n} “${truncate(kept.at(-1)!.hypothesis ?? '', 120)}” (${fmt(kept.at(-1)!.metric)}).`
      : 'No improvement yet.',
    last
      ? `Latest result: #${last.n} ${last.status}${last.hypothesis ? `, “${truncate(last.hypothesis, 100)}”` : ''}.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { headline, narrative, next: [], by: 'auto', at: Date.now() };
}
export class Mutex {
  private chain: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }
}
export class Semaphore {
  private queue: (() => void)[] = [];
  constructor(private free: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((resolve) => this.queue.push(resolve));
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }
}
