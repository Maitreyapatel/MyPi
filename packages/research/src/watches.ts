import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { sha256, UserError, type WatchState, type WatchView } from '@mypi/shared';
import { git, readRef, removeWorktree } from './git.js';
import { removeFolder } from './inside.js';
import { copySupport, freshWorktree, runSetup, SetupFailure } from './lanes.js';
import { Measurements } from './measurements.js';
import { measure, type MeasureOptions, type MetricRun } from './metric.js';
import { classifyFailure, describeProblem } from './preflight.js';
import { calibrate, calibrationRuns, confirm, mean } from './rigor.js';
import { runIsolated, type SandboxConfig } from './sandbox.js';
import { globMatcher, parseSpec, type Spec } from './spec.js';

/**
 * Watches (0.31, ADR 0010): a run spec's result measured again on a schedule, in a clean copy of
 * a branch, with no model. It speaks up only when the value gets worse beyond the noise, the
 * acceptance command fails twice, or the spec's check fails.
 */
export interface WatchRecord extends WatchView {
  specHash: string | null;
  pid: number | null;
  heartbeat: number | null;
}
/** A worker that has not beaten for this long has stopped: another may take the watch over. */
export const WATCH_STALE_MS = 180_000;
/** At most this many watches on a computer. */
export const MAX_WATCHES = 10;
/**
 * A watch runs at most once an hour. `MYPI_WATCH_FLOOR_MS` lowers the floor, for tests and evals
 * only, as `MYPI_WATCHDOG_MS` makes the watchdog quicker.
 */
export const watchFloorMs = () => Number(process.env.MYPI_WATCH_FLOOR_MS ?? 3_600_000);
/** Pairs measured when the branch head looks worse than the good commit. */
export const WATCH_PAIRS = 3;

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
const COLUMNS: Record<string, string> = {
  name: 'name',
  repo: 'repo',
  project: 'project',
  branch: 'branch',
  kind: 'kind',
  metric: 'metric',
  direction: 'direction',
  specHash: 'spec_hash',
  everyMs: 'every_ms',
  atMinute: 'at_minute',
  nextAt: 'next_at',
  state: 'state',
  goodCommit: 'good_commit',
  goodValue: 'good_value',
  noiseSd: 'noise_sd',
  noiseDf: 'noise_df',
  threshold: 'threshold',
  repeat: 'repeat',
  lastCommit: 'last_commit',
  lastValue: 'last_value',
  lastAt: 'last_at',
  lastError: 'last_error',
  trippedCommit: 'tripped_commit',
  trippedValue: 'tripped_value',
  trippedAt: 'tripped_at',
  reason: 'reason',
  alerted: 'alerted',
  investigation: 'investigation',
  pid: 'pid',
  heartbeat: 'heartbeat',
};
/** The fields a tick or a route may change. */
export type WatchPatch = Partial<Omit<WatchRecord, 'id' | 'created' | 'measuring' | 'projectName'>>;
function toWatch(r: Row, now = Date.now()): WatchRecord {
  const heartbeat = num(r.heartbeat);
  const pid = num(r.pid);
  return {
    id: String(r.id),
    name: String(r.name),
    repo: String(r.repo),
    project: text(r.project),
    branch: String(r.branch),
    kind: r.kind === 'build' ? 'build' : 'optimize',
    metric: text(r.metric),
    direction: (text(r.direction) as WatchRecord['direction']) ?? null,
    specHash: text(r.spec_hash),
    everyMs: num(r.every_ms),
    atMinute: num(r.at_minute),
    nextAt: Number(r.next_at),
    state: String(r.state) as WatchState,
    goodCommit: text(r.good_commit),
    goodValue: num(r.good_value),
    noiseSd: num(r.noise_sd),
    noiseDf: num(r.noise_df),
    threshold: num(r.threshold),
    repeat: num(r.repeat),
    lastCommit: text(r.last_commit),
    lastValue: num(r.last_value),
    lastAt: num(r.last_at),
    lastError: text(r.last_error),
    trippedCommit: text(r.tripped_commit),
    trippedValue: num(r.tripped_value),
    trippedAt: num(r.tripped_at),
    reason: text(r.reason),
    alerted: Boolean(r.alerted),
    investigation: text(r.investigation),
    pid,
    heartbeat,
    measuring: pid !== null && heartbeat !== null && now - heartbeat < WATCH_STALE_MS,
    created: Number(r.created),
  };
}
const encode = (v: unknown) =>
  v === undefined || v === null
    ? null
    : typeof v === 'boolean'
      ? Number(v)
      : (v as string | number);
/** What a page or `--json` shows: the record without the worker's claim. */
export function watchView(w: WatchRecord): WatchView {
  const { specHash: _hash, pid: _pid, heartbeat: _beat, ...view } = w;
  return view;
}

/** The watches of this computer, in `mypi.sqlite`. */
export class WatchStore {
  constructor(readonly db: DatabaseSync) {}
  create(input: {
    id: string;
    name: string;
    repo: string;
    project: string | null;
    branch: string;
    kind: 'optimize' | 'build';
    everyMs: number | null;
    atMinute: number | null;
    nextAt: number;
  }): WatchRecord {
    this.db
      .prepare(
        `INSERT INTO watches(id, name, repo, project, branch, kind, every_ms, at_minute, next_at, created)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.repo,
        input.project,
        input.branch,
        input.kind,
        input.everyMs,
        input.atMinute,
        input.nextAt,
        Date.now(),
      );
    return this.get(input.id)!;
  }
  get(id: string): WatchRecord | undefined {
    const row = this.db.prepare('SELECT * FROM watches WHERE id = ?').get(id) as Row | undefined;
    return row ? toWatch(row) : undefined;
  }
  /** By id, or the start of one (as `research status` shows run ids). */
  find(ref: string): WatchRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM watches WHERE id = ? OR id LIKE ? ORDER BY created DESC LIMIT 1')
      .get(ref, `${ref.replace(/[%_]/g, '')}%`) as Row | undefined;
    return row ? toWatch(row) : undefined;
  }
  /** One spec's watch on one branch of one repository. */
  of(repo: string, name: string, branch: string): WatchRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM watches WHERE repo = ? AND name = ? AND branch = ?')
      .get(repo, name, branch) as Row | undefined;
    return row ? toWatch(row) : undefined;
  }
  list(filter: { repo?: string | undefined; project?: string | undefined } = {}): WatchRecord[] {
    const now = Date.now();
    return (this.db.prepare('SELECT * FROM watches ORDER BY created').all() as Row[])
      .map((r) => toWatch(r, now))
      .filter(
        (w) =>
          (!filter.repo || w.repo === filter.repo) &&
          (!filter.project || w.project === filter.project),
      );
  }
  count(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM watches').get() as Row).n);
  }
  update(id: string, patch: WatchPatch) {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = COLUMNS[key];
      if (!column || value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(encode(value));
    }
    if (sets.length)
      this.db.prepare(`UPDATE watches SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }
  /** What a tick decided. A watch paused while it measured stays paused. */
  apply(id: string, patch: WatchPatch) {
    const paused = this.get(id)?.state === 'paused';
    this.update(id, paused ? { ...patch, state: 'paused' } : patch);
  }
  /** Take the watch for this process unless a live worker holds it (the rule `store.claim` uses). */
  claim(id: string, pid: number, staleMs = WATCH_STALE_MS): boolean {
    const now = Date.now();
    const result = this.db
      .prepare(
        `UPDATE watches SET pid = ?, heartbeat = ? WHERE id = ? AND (pid IS NULL OR pid = ? OR heartbeat IS NULL OR heartbeat < ?)`,
      )
      .run(pid, now, id, pid, now - staleMs);
    return Number(result.changes) === 1;
  }
  beat(id: string, pid: number) {
    this.db
      .prepare('UPDATE watches SET heartbeat = ? WHERE id = ? AND pid = ?')
      .run(Date.now(), id, pid);
  }
  release(id: string, pid: number) {
    this.db.prepare('UPDATE watches SET pid = NULL WHERE id = ? AND pid = ?').run(id, pid);
  }
  /** Forget a watch and its measurements. */
  remove(id: string) {
    this.db.prepare(`DELETE FROM measurements WHERE task = ? AND kind = 'watch'`).run(id);
    this.db.prepare('DELETE FROM watches WHERE id = ?').run(id);
  }
}

/** "24h", "6h", "90m" or "1d" as milliseconds; a number is taken as milliseconds. */
export function parseEvery(raw: unknown): number {
  const match =
    typeof raw === 'string' ? /^(\d+(?:\.\d+)?)\s*(m|min|h|d)$/i.exec(raw.trim()) : null;
  const ms =
    typeof raw === 'number'
      ? raw
      : match
        ? Number(match[1]) *
          { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]!.toLowerCase()]!
        : NaN;
  if (!Number.isFinite(ms) || ms <= 0)
    throw new UserError('Say how often, like 24h, 6h or 1d.', undefined, 'BAD_REQUEST');
  if (ms < watchFloorMs())
    throw new UserError('A watch can run at most once an hour.', undefined, 'BAD_REQUEST');
  return Math.round(ms);
}
/** "02:00" as a minute of the local day; a number is taken as that minute. */
export function parseAt(raw: unknown): number {
  const match = typeof raw === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(raw.trim()) : null;
  const minute =
    typeof raw === 'number' ? raw : match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  if (!Number.isInteger(minute) || minute < 0 || minute >= 1440 || (match && +match[2]! > 59))
    throw new UserError('Give a time of day like 02:00.', undefined, 'BAD_REQUEST');
  return minute;
}
/**
 * When a watch measures next: an interval from now (a missed tick is not replayed), or the next
 * time that time of day comes in local time.
 */
export function nextAt(w: Pick<WatchView, 'everyMs' | 'atMinute'>, now: number): number {
  if (w.atMinute === null) return now + (w.everyMs ?? 86_400_000);
  const at = new Date(now);
  const set = () => at.setHours(Math.floor(w.atMinute! / 60), w.atMinute! % 60, 0, 0);
  set();
  if (at.getTime() <= now) {
    at.setDate(at.getDate() + 1);
    set();
  }
  return at.getTime();
}
/** A schedule in words: "every 24 h", "daily at 02:00". */
export function scheduleText(w: Pick<WatchView, 'everyMs' | 'atMinute'>): string {
  if (w.atMinute !== null)
    return `daily at ${String(Math.floor(w.atMinute / 60)).padStart(2, '0')}:${String(w.atMinute % 60).padStart(2, '0')}`;
  const ms = w.everyMs ?? 86_400_000;
  if (ms % 86_400_000 === 0) return `every ${ms / 86_400_000} d`;
  if (ms % 3_600_000 === 0) return `every ${ms / 3_600_000} h`;
  return `every ${Math.round(ms / 60_000)} min`;
}

export const shortSha = (commit: string | null | undefined) => (commit ?? '').slice(0, 7);
const fmt = (x: number) => Number(x.toPrecision(4)).toString();
/** A unit read from a metric's name ("latency_ms" → "ms"), when it ends with one. */
export function unitOf(metric: string | null | undefined): string {
  const unit = /(?:^|[_\s.-])(ms|s|sec|seconds|us|ns|kb|mb|gb|bytes|pct|percent)$/i.exec(
    metric ?? '',
  )?.[1];
  if (!unit) return '';
  const lower = unit.toLowerCase();
  return lower === 'pct' || lower === 'percent'
    ? '%'
    : lower === 'sec' || lower === 'seconds'
      ? 's'
      : ['kb', 'mb', 'gb'].includes(lower)
        ? lower.toUpperCase()
        : lower;
}
/** A value with its unit: "640 ms", "12%". */
const valued = (x: number, metric: string | null) => {
  const unit = unitOf(metric);
  return `${fmt(x)}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
};

/** What the decision reads from a watch. */
export type WatchFacts = Pick<
  WatchRecord,
  | 'state'
  | 'kind'
  | 'specHash'
  | 'goodCommit'
  | 'goodValue'
  | 'noiseSd'
  | 'threshold'
  | 'repeat'
  | 'lastCommit'
>;
/** One measurement of the branch head, and what came after it when the decision asked. */
export interface WatchObservation {
  commit: string;
  /** The spec as read at that commit, and its hash. */
  hash: string;
  kind: 'optimize' | 'build';
  metric: Pick<Spec['metric'], 'name' | 'direction' | 'minImprovement'>;
  maxRuns?: number | undefined;
  runs: number[];
  runMs: number;
  /** Build: every acceptance run exited 0. */
  passed: boolean;
  /** The spec's check passed, failed, or there is none (null). */
  check: boolean | null;
  /** Setup, the metric or git failed (a sentence). */
  error: string | null;
  at: number;
  /** Good commit and head measured alternately: [good, head]. */
  pairs?: [number, number][] | undefined;
  /** Build: acceptance passed when it ran once more. */
  again?: boolean | undefined;
}
export type WatchStep =
  /** Run acceptance once more, then decide with `again`. */
  | { next: 'again' }
  /** Measure the good commit and the head in pairs, then decide with `pairs`. */
  | { next: 'pairs'; margin: number }
  | { next: 'save'; patch: WatchPatch; tripped: boolean };
/** Whether the watch must start from calibration: nothing measured yet, or the spec changed. */
export const calibrating = (w: WatchFacts, hash: string, kind: 'optimize' | 'build') =>
  w.goodValue === null || w.specHash !== hash || w.kind !== kind;
/** The branch has not moved since the last measurement: nothing to measure. */
export const unmoved = (w: WatchFacts, head: string) =>
  w.goodValue !== null && w.state !== 'failing' && w.lastCommit === head;
/** How far worse than the good value counts: the spec's minimum, else twice the noise. */
export const watchMargin = (w: Pick<WatchFacts, 'threshold' | 'noiseSd'>) =>
  (w.threshold ?? 0) > 0 ? w.threshold! : 2 * (w.noiseSd ?? 0);

/**
 * What a watch does with a measurement of its branch head (W3), and its new fields. Pure: the
 * tick measures, and calls this again with `again` or `pairs` when it asks for them.
 */
export function judgeWatch(w: WatchFacts, o: WatchObservation): WatchStep {
  const sha = shortSha(o.commit);
  const value = o.runs.length ? mean(o.runs) : null;
  const measured: WatchPatch = {
    lastCommit: o.commit,
    lastAt: o.at,
    lastValue: value,
  };
  const save = (patch: WatchPatch, tripped = false): WatchStep => ({
    next: 'save',
    tripped,
    patch: { ...measured, lastError: null, ...patch },
  });
  // One alert per spell of "could not measure": a watch that already fails keeps its flag.
  const failing = (error: string, reason = `Could not measure at ${sha}`): WatchStep =>
    save({
      state: 'failing',
      lastError: error,
      reason,
      ...(w.state === 'failing' ? {} : { alerted: false }),
    });
  if (o.error) return failing(o.error);
  const known: WatchPatch = {
    kind: o.kind,
    metric: o.kind === 'build' ? null : o.metric.name,
    direction: o.kind === 'build' ? null : o.metric.direction,
  };
  // One alert per trip: while the head stays worse, the first bad commit, its alert and its
  // Investigate run stay.
  const trip = (reason: string, bad: number | null) =>
    save(
      w.state === 'tripped'
        ? { ...known, state: 'tripped' }
        : {
            ...known,
            state: 'tripped',
            trippedCommit: o.commit,
            trippedValue: bad,
            trippedAt: o.at,
            reason,
            alerted: false,
            investigation: null,
          },
      true,
    );
  if (calibrating(w, o.hash, o.kind)) {
    const changed = w.goodValue !== null;
    const start: WatchPatch = { ...known, specHash: o.hash, goodCommit: o.commit };
    if (o.check === false) return failing(`The check already fails at ${sha}.`);
    if (o.kind === 'build') {
      if (!o.passed) return failing(`Acceptance already fails at ${sha}.`);
      return save({
        ...start,
        state: 'watching',
        goodValue: value,
        noiseSd: 0,
        noiseDf: null,
        threshold: 0,
        repeat: 1,
        reason: `${changed ? 'The spec changed; a' : 'A'}cceptance passes at ${sha}`,
      });
    }
    const cal = calibrate(o.runs, o.metric.minImprovement, o.runMs, o.commit, o.maxRuns);
    return save({
      ...start,
      state: 'watching',
      goodValue: cal.mean,
      noiseSd: cal.sd,
      noiseDf: cal.df ?? null,
      threshold: cal.threshold,
      repeat: cal.repeat,
      reason: `${changed ? 'The spec changed, so it was calibrated again' : 'Calibrated'} at ${sha}: ${valued(cal.mean, o.metric.name)} ± ${fmt(cal.sd)} over ${o.runs.length} runs`,
    });
  }
  if (o.check === false) return trip(`The check fails at ${sha}`, value);
  if (o.kind === 'build') {
    if (o.passed)
      return save({
        ...known,
        state: 'watching',
        goodCommit: o.commit,
        goodValue: value,
        reason: `Acceptance passes at ${sha}`,
      });
    if (o.again === undefined) return { next: 'again' };
    if (!o.again) return trip(`Acceptance fails at ${sha}`, 0);
    return save({
      ...known,
      state: 'watching',
      reason: `Acceptance failed once at ${sha}, then passed: it may be flaky`,
    });
  }
  const good = w.goodValue!;
  const margin = watchMargin(w);
  const sign = o.metric.direction === 'minimize' ? 1 : -1;
  const worse = sign * (value! - good);
  if (!o.pairs) {
    if (worse > margin) return { next: 'pairs', margin };
    if (-worse > margin)
      return save({
        ...known,
        state: 'watching',
        goodCommit: o.commit,
        goodValue: value,
        reason: `Better at ${sha}: ${valued(good, o.metric.name)} → ${valued(value!, o.metric.name)}, the new good value`,
      });
    return save({
      ...known,
      state: 'watching',
      reason: `Within the noise at ${sha}: ${valued(value!, o.metric.name)} against ${valued(good, o.metric.name)}`,
    });
  }
  const verdict = confirm(o.pairs, o.metric.direction, margin);
  const before = mean(o.pairs.map((p) => p[0]));
  const after = mean(o.pairs.map((p) => p[1]));
  if (verdict.verdict === 'worse')
    return trip(
      `${o.metric.name} got worse: ${fmt(before)} → ${valued(after, o.metric.name)} at ${sha}`,
      after,
    );
  return save({
    ...known,
    state: 'watching',
    reason: `Looked worse at ${sha}, but ${o.pairs.length} pairs with ${shortSha(w.goodCommit)} did not confirm it`,
  });
}

/** A clean copy of one commit with setup done, the spec as it is at that commit. */
export interface WatchCopy {
  path: string;
  commit: string;
  spec: Spec;
  hash: string;
  sandbox: SandboxConfig;
}
export interface CopyOptions {
  repo: string;
  /** The spec's name: `.mypi/research/<name>.md`. */
  name: string;
  commit: string;
  path: string;
  sandbox: (copy: string, spec: Spec) => SandboxConfig;
  /** Where setup's output goes. */
  logDir: string;
  signal: AbortSignal;
  /**
   * A spec given whole, in place of the one at that commit (0.33, a repeat of a card's check):
   * no file of the copy or the repository is read for it, and no support file is copied.
   */
  spec?: Spec;
  /**
   * The commit is someone else's, from a pull request (0.33): nothing is copied in through its
   * links, and the sandbox follows none of them. It mounts no whole folder of the home either.
   */
  foreign?: boolean;
}
/**
 * A fresh worktree of `commit` with the spec's support files, and setup run in it. The spec is
 * read in the copy, so a change committed to it is used; one that is not committed is read from
 * the repository. Throws a sentence that says what failed.
 */
export async function openCopy(o: CopyOptions): Promise<WatchCopy> {
  await freshWorktree(o.repo, o.path, o.commit, { foreign: o.foreign });
  const { spec, text } = o.spec ? { spec: o.spec, text: JSON.stringify(o.spec) } : await specAt(o);
  if (spec.kind === 'explore')
    throw new UserError('The spec has no metric or acceptance command now: nothing to measure.');
  const sandbox = o.sandbox(o.path, spec);
  if (o.foreign) Object.assign(sandbox, { linksOf: undefined, foreign: true });
  const readOnly = globMatcher(spec.scope.readOnly);
  sandbox.readOnly = (await git(o.path, 'ls-files'))
    .split('\n')
    .filter((f) => f && readOnly(f))
    .map((f) => join(o.path, f));
  if (spec.setup) {
    await mkdir(o.logDir, { recursive: true });
    const log = join(o.logDir, `setup-${o.path.split('/').pop()}.log`);
    try {
      await runSetup(spec, sandbox, log, o.signal, 'a copy');
    } catch (error) {
      if (!(error instanceof SetupFailure)) throw error;
      const { code, stdout, stderr, timedOut } = error.result;
      throw new UserError(
        describeProblem(
          classifyFailure(
            'setup',
            { code, output: `${stdout}\n${stderr}`, timedOut },
            spec,
            o.path,
          ),
        ),
      );
    }
  }
  return { path: o.path, commit: o.commit, spec, hash: sha256(text), sandbox };
}
/** The spec as it is at the copy's commit, with its support files copied in. */
async function specAt(o: CopyOptions): Promise<{ spec: Spec; text: string }> {
  await copySupport(o.repo, o.path, o.name);
  const file = join('.mypi', 'research', `${o.name}.md`);
  const where = [join(o.path, file), join(o.repo, file)].find((p) => existsSync(p));
  if (!where) throw new UserError(`The spec ${file} is gone from the repository.`);
  const text = await readFile(where, 'utf8');
  return { spec: parseSpec(text, where), text };
}
/** Remove a copy (git's record of it, then the folder). */
export async function closeCopy(repo: string, path: string) {
  await removeWorktree(repo, path);
  await removeFolder(path);
}
/** One measurement in a copy: the runs, or a sentence that says why there are none. */
interface CopyRuns {
  runs: number[];
  runMs: number;
  passed: boolean;
  error: string | null;
}
async function runsIn(
  copy: WatchCopy,
  repeat: number,
  signal: AbortSignal,
  options: MeasureOptions,
): Promise<CopyRuns> {
  const times: number[] = [];
  const m = await measure(
    { ...copy.spec, metric: { ...copy.spec.metric, repeat } },
    copy.sandbox,
    signal,
    {
      ...options,
      onRun: (run) => {
        if (run.value !== null) times.push(run.ms);
        options.onRun?.(run);
      },
    },
  );
  const runMs = times.length ? mean(times) : 0;
  if (m.ok) return { runs: m.runs, runMs, passed: m.passed ?? false, error: null };
  const problem = classifyFailure(
    'metric',
    { output: m.output, timedOut: m.timedOut, error: m.error },
    copy.spec,
    copy.path,
  );
  return { runs: m.runs, runMs, passed: false, error: describeProblem(problem) };
}
/** A measurement of one commit (`measureCommit`). */
export interface CommitMeasure {
  commit: string;
  spec: Spec | null;
  hash: string | null;
  runs: number[];
  mean: number | null;
  runMs: number;
  /** Every acceptance run exited 0 (a Build's spec). */
  passed: boolean;
  /** The spec's check: passed, failed, or none (null). */
  check: boolean | null;
  /** What failed (setup, the metric, git), as a sentence; the runs may be partial. */
  error: string | null;
  /** The copy, when `keep` asked to measure more in it; the caller closes it. */
  copy: WatchCopy | null;
}
/**
 * Measure a commit the way `checkCopy` checks one: a fresh worktree, its support files, setup,
 * the metric `repeat` times, then the spec's check, and cleanup. `repeat` may depend on the spec
 * read at that commit; 'calibrate' runs once, then up to the calibration's count. Never throws.
 */
export async function measureCommit(
  o: CopyOptions & {
    repeat: (copy: WatchCopy) => number | 'calibrate';
    onRun?: (run: MetricRun) => void;
    retry?: Pick<MeasureOptions, 'waits' | 'retryMs'> | undefined;
    /** Leave the copy for more runs (pairs, a second acceptance run). */
    keep?: boolean;
  },
): Promise<CommitMeasure> {
  const result: CommitMeasure = {
    commit: o.commit,
    spec: null,
    hash: null,
    runs: [],
    mean: null,
    runMs: 0,
    passed: false,
    check: null,
    error: null,
    copy: null,
  };
  let copy: WatchCopy | null = null;
  try {
    copy = await openCopy(o);
    result.spec = copy.spec;
    result.hash = copy.hash;
    const options: MeasureOptions = {
      ...o.retry,
      trusted: true,
      ...(o.onRun && { onRun: o.onRun }),
    };
    const repeat = o.repeat(copy);
    let m = await runsIn(copy, repeat === 'calibrate' ? 1 : repeat, o.signal, options);
    if (repeat === 'calibrate' && !m.error && copy.spec.kind === 'optimize') {
      const k = calibrationRuns(copy.spec.budget.hours, m.runMs);
      const more = await runsIn(copy, k - m.runs.length, o.signal, options);
      m = {
        runs: [...m.runs, ...more.runs],
        runMs: more.runMs || m.runMs,
        passed: m.passed && more.passed,
        error: more.error,
      };
    }
    Object.assign(result, {
      runs: m.runs,
      runMs: m.runMs,
      passed: m.passed,
      error: m.error,
      mean: m.runs.length ? mean(m.runs) : null,
    });
    if (!m.error && copy.spec.check) {
      const check = await runIsolated(copy.sandbox, copy.spec.check, {
        timeout: copy.spec.budget.metricTimeoutMs,
        signal: o.signal,
      });
      result.check = check.code === 0;
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (copy && o.keep && !result.error) result.copy = copy;
    else await closeCopy(o.repo, o.path);
  }
  return result;
}

export interface WatchTickEnv {
  db: DatabaseSync;
  id: string;
  /** This watch's folder: its copies and setup logs. */
  dir: string;
  sandbox: (copy: string, spec: Spec) => SandboxConfig;
  signal: AbortSignal;
  retry?: Pick<MeasureOptions, 'waits' | 'retryMs'> | undefined;
  now?: () => number;
}
export interface WatchTick {
  watch: WatchRecord;
  /** Skipped: the branch had not moved. */
  skipped: boolean;
  tripped: boolean;
}
/**
 * One tick of a watch: measure its branch head in a clean copy and decide (`judgeWatch`). Every
 * run is recorded in `measurements` (kind `watch`, the watch's id, the commit).
 */
export async function tickWatch(env: WatchTickEnv): Promise<WatchTick> {
  const store = new WatchStore(env.db);
  const measurements = new Measurements(env.db);
  const now = env.now ?? Date.now;
  const w = store.get(env.id);
  if (!w) throw new UserError(`No watch ${env.id}.`);
  const record = (commit: string) => (run: MetricRun) =>
    measurements.record(w.id, 'watch', { commit }, run, {
      items: run.items ?? null,
      notes: run.notes ?? null,
    });
  const done = (patch: WatchPatch, tripped: boolean): WatchTick => {
    store.apply(w.id, patch);
    return { watch: store.get(w.id)!, skipped: false, tripped };
  };
  let head: string;
  try {
    head = await readRef(w.repo, w.branch);
  } catch (error) {
    const message = `The branch ${w.branch} could not be read: ${(error as Error).message}`;
    return done(failingPatch(w, null, now(), message), false);
  }
  if (unmoved(w, head)) return { watch: w, skipped: true, tripped: false };
  const copies: string[] = [];
  const copy = (label: string) => {
    const path = join(env.dir, label);
    copies.push(path);
    return path;
  };
  const common = { repo: w.repo, name: w.name, sandbox: env.sandbox, signal: env.signal };
  try {
    const measured = await measureCommit({
      ...common,
      commit: head,
      path: copy('head'),
      logDir: env.dir,
      retry: env.retry,
      onRun: record(head),
      keep: true,
      repeat: (c) =>
        c.spec.kind === 'build'
          ? 1
          : calibrating(w, c.hash, c.spec.kind as 'optimize')
            ? 'calibrate'
            : (w.repeat ?? c.spec.metric.repeat),
    });
    const spec = measured.spec;
    const observation: WatchObservation = {
      commit: head,
      hash: measured.hash ?? '',
      kind: (spec?.kind ?? w.kind) === 'build' ? 'build' : 'optimize',
      metric: spec?.metric ?? {
        name: w.metric ?? 'metric',
        direction: w.direction ?? 'minimize',
        minImprovement: { value: 0, percent: false },
      },
      maxRuns: spec?.budget.maxRuns,
      at: now(),
      runs: measured.runs,
      runMs: measured.runMs,
      passed: measured.passed,
      check: measured.check,
      error: measured.error,
    };
    let step = judgeWatch(w, observation);
    const options: MeasureOptions = { ...env.retry, trusted: true };
    if (step.next === 'again' && measured.copy) {
      const again = await runsIn(measured.copy, 1, env.signal, { ...options, onRun: record(head) });
      step = judgeWatch(w, {
        ...observation,
        runs: [...observation.runs, ...again.runs],
        error: again.error,
        again: again.passed,
      });
    }
    if (step.next === 'pairs' && measured.copy) {
      const pairs: [number, number][] = [];
      let error: string | null = null;
      try {
        const good = await openCopy({
          ...common,
          commit: w.goodCommit!,
          path: copy('good'),
          logDir: env.dir,
        });
        for (let i = 0; i < WATCH_PAIRS && !error; i++) {
          const a = await runsIn(good, 1, env.signal, { ...options, onRun: record(good.commit) });
          const b = a.error
            ? a
            : await runsIn(measured.copy, 1, env.signal, { ...options, onRun: record(head) });
          error = b.error;
          if (!error) pairs.push([a.runs[0]!, b.runs[0]!]);
        }
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      step = judgeWatch(w, { ...observation, error, pairs });
    }
    // The decision asked for more and could not have it: never leave the watch as it was.
    if (step.next !== 'save')
      return done(failingPatch(w, head, now(), 'The copy was gone.'), false);
    return done(step.patch, step.tripped);
  } finally {
    for (const path of copies) await closeCopy(w.repo, path);
  }
}
/** A tick that failed in a way the decision does not cover (the worker crashed in it). */
export function failingPatch(
  w: WatchFacts,
  commit: string | null,
  at: number,
  error: string,
): WatchPatch {
  return {
    state: 'failing',
    lastError: error,
    lastAt: at,
    ...(commit ? { lastCommit: commit } : {}),
    reason: `Could not measure${commit ? ` at ${shortSha(commit)}` : ''}`,
    ...(w.state === 'failing' ? {} : { alerted: false }),
  };
}

/** The first line of a long message. */
export const firstLine = (message: string | null | undefined) =>
  (message ?? '').trim().split('\n')[0]!.trim();
/** A tripped or failing watch in a line, for Today and alerts. */
export function watchHeadline(w: Pick<WatchView, 'state' | 'reason' | 'lastError' | 'name'>) {
  if (w.state === 'failing') return `Could not measure: ${firstLine(w.lastError) || 'unknown'}`;
  return w.reason ?? `${w.name} got worse`;
}

/**
 * The spec of the Investigate run that "Investigate it" starts (W6): which change moved the result
 * from the good commit to the bad one, and why. `log` is `git log --oneline good..bad`.
 */
export function investigateSpec(
  w: Pick<
    WatchRecord,
    | 'name'
    | 'branch'
    | 'kind'
    | 'metric'
    | 'goodCommit'
    | 'goodValue'
    | 'trippedCommit'
    | 'trippedValue'
    | 'reason'
  >,
  log: string[],
  command: string,
): string {
  const good = shortSha(w.goodCommit);
  const bad = shortSha(w.trippedCommit);
  const what =
    w.kind === 'build'
      ? `the acceptance command \`${command}\` passed at ${good} and fails at ${bad}`
      : w.reason?.startsWith('The check')
        ? `the spec's check passed at ${good} and fails at ${bad}`
        : `${w.metric ?? 'the metric'} was ${fmt(w.goodValue ?? 0)} at ${good} and ${fmt(w.trippedValue ?? 0)} at ${bad}`;
  const commits = log.slice(0, 30);
  return `# Goal
Find which change made the result of "${w.name}" worse on the branch ${w.branch}, and why: ${what}.
Name the commit, and the part of the change that did it.

# Questions
- Which commit between ${good} and ${bad} moved the result?
- What in that change causes it, and what would undo it without losing the change's purpose?

# Ideas
- The commits after ${good} up to ${bad}, newest first${log.length > commits.length ? ` (the newest ${commits.length} of ${log.length})` : ''}:
${commits.map((line) => `  - ${line}`).join('\n')}
- The command that measures it: \`${command}\`. Check out a commit in a scratch worktree and run it there to bisect.

# Budget
experiments: 3   hours: 1
`;
}
