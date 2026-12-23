import type { DatabaseSync } from 'node:sqlite';
import { ACTIVE_STATES } from '@mypi/shared';
import type {
  Autonomy,
  CalibrationView,
  ConfirmationView,
  NoiseView,
  OpinionRound,
  ReviewItem,
  ExperimentDecision,
  ExperimentStatus,
  ExperimentView,
  Focus,
  ResearchKind,
  RunPull,
  TaskState,
  TaskView,
} from '@mypi/shared';
import { readsOf } from './reads.js';
import type { Spec } from './spec.js';
import { recordTried } from './tried.js';

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v ? (JSON.parse(String(v)) as T) : fallback;
  } catch {
    return fallback;
  }
};
export interface Lane {
  k: number;
  path: string;
}
export interface LeadState {
  wakes?: number[];
  lastWake?: number;
  nextCheck?: number;
  disabledUntil?: number;
  errors?: number;
  digestSeq?: number;
  /** Budget fractions already reported to the lead. */
  marks?: number[];
  /** The owner is talking with the lead until then: non-urgent wakes wait. */
  chatUntil?: number;
}
/** Runs that need the daemon: active ones, and paused ones it must resume on time. */
export const needsDaemon = (task: TaskRecord) =>
  ACTIVE_STATES.includes(task.state) || (task.state === 'paused' && task.resumeAt !== null);
export interface TaskRecord extends TaskView {
  specPath: string;
  specHash: string;
  spec: Spec | null;
  /** What it reads of your notes (0.35, reads.ts): `team:ID`, `all`, or null from before. */
  reads: string | null;
  worktree: string | null;
  lanes: Lane[];
  /** The commit it starts from (0.35) when that is not what is checked out. */
  base: string | null;
  baseCommit: string | null;
  bestCommit: string | null;
  bestRuns: number[];
  stopRequested: boolean;
  pauseRequested: boolean;
  resumeAt: number | null;
  heartbeat: number | null;
  pid: number | null;
  question: string | null;
  notebook: string | null;
  leadState: LeadState;
  budgetExtra: { experiments?: number; hours?: number };
  digestState: { n?: number; at?: number };
  /** "Check again" asked for this many more confirmation pairs; the state to return to after. */
  confirmRequest: { pairs: number; from: TaskState } | null;
}
/** Experiments that count toward budgets and plateaus (not running, cancelled or withdrawn). */
export const counted = (e: ExperimentView) =>
  e.status !== 'running' && e.status !== 'cancelled' && e.status !== 'withdrawn';
export function toTask(row: Row, reportPath: string | null = null): TaskRecord {
  const raw = json<Record<string, unknown>>(row.spec, {});
  const kind = (row.kind as ResearchKind) ?? 'optimize';
  const spec = raw && 'metric' in raw ? (raw as unknown as Spec) : null;
  const extra = json<{ experiments?: number; hours?: number }>(row.budget_extra, {});
  const question = typeof raw.question === 'string' ? raw.question : null;
  return {
    id: String(row.id),
    name: String(row.name),
    kind,
    goal: spec?.goal ?? question ?? '',
    state: row.state as TaskState,
    repo: String(row.repo),
    project: (row.project as string | null) ?? null,
    isolation: row.isolation as 'bwrap' | 'worktree',
    host: String(row.host ?? 'local'),
    branch: (row.branch as string | null) ?? null,
    direction: (row.direction as 'minimize' | 'maximize' | null) ?? null,
    metricName: spec?.metric.name ?? null,
    baseline: num(row.baseline),
    best: num(row.best),
    experiments: Number(row.experiments),
    kept: Number(row.kept),
    maxExperiments: spec ? spec.budget.experiments + (extra.experiments ?? 0) : null,
    tokensIn: Number(row.tokens_in),
    tokensOut: Number(row.tokens_out),
    cost: Number(row.cost),
    autonomy: (row.autonomy as Autonomy) ?? 'auto',
    agentsTarget: Number(row.lanes_target ?? 1),
    agentsBusy: Number(row.lanes_busy ?? 0),
    activeMs: Number(row.active_ms ?? 0),
    maxHours: spec ? spec.budget.hours + (extra.hours ?? 0) : null,
    lead: Boolean(row.lead),
    private: Boolean(row.private),
    reads: (row.reads as string | null) ?? null,
    model: (row.model as string | null) ?? null,
    checker: (row.checker as string | null) ?? null,
    opinion: json<OpinionRound[]>(row.opinion, []),
    request: (row.request as string | null) ?? null,
    pull: json<RunPull | null>(row.pull, null),
    focus: json<Focus | null>(row.focus, null),
    openQuestions: 0,
    calibration: json<CalibrationView | null>(row.calibration, null),
    noise: json<NoiseView | null>(row.noise, null),
    confirmation: json<ConfirmationView | null>(row.confirmation, null),
    review: json<ReviewItem[]>(row.review, []),
    stopReason: (row.stop_reason as string | null) ?? null,
    error: (row.error as string | null) ?? null,
    created: Number(row.created),
    started: num(row.started),
    ended: num(row.ended),
    reportPath,
    specPath: String(row.spec_path),
    specHash: String(row.spec_hash),
    spec,
    worktree: (row.worktree as string | null) ?? null,
    lanes: json<Lane[]>(row.lanes, []),
    base: (row.base as string | null) ?? null,
    baseCommit: (row.base_commit as string | null) ?? null,
    bestCommit: (row.best_commit as string | null) ?? null,
    bestRuns: json<number[]>(row.best_runs, []),
    stopRequested: Boolean(row.stop_requested),
    pauseRequested: Boolean(row.pause_requested),
    resumeAt: num(row.resume_at),
    heartbeat: num(row.heartbeat),
    pid: num(row.pid),
    question,
    notebook: (row.notebook as string | null) ?? null,
    leadState: json<LeadState>(row.lead_state, {}),
    budgetExtra: extra,
    digestState: json<{ n?: number; at?: number }>(row.digest_state, {}),
    confirmRequest: json<{ pairs: number; from: TaskState } | null>(row.confirm_request, null),
  };
}
export function toExperiment(row: Row): ExperimentView {
  return {
    task: String(row.task),
    n: Number(row.n),
    status: row.status as ExperimentStatus,
    lane: Number(row.lane ?? 1),
    idea: num(row.node),
    agent: (row.agent as string | null) ?? null,
    hypothesis: (row.hypothesis as string | null) ?? null,
    summary: (row.summary as string | null) ?? null,
    metric: num(row.metric),
    runs: json<number[]>(row.runs, []),
    delta: num(row.delta),
    commit: (row.commit_sha as string | null) ?? null,
    patchPath: (row.patch_path as string | null) ?? null,
    tokensIn: num(row.tokens_in),
    tokensOut: num(row.tokens_out),
    cost: num(row.cost),
    started: Number(row.started),
    durationMs: num(row.duration_ms),
    note: (row.note as string | null) ?? null,
    cause: (row.cause as string | null) ?? null,
    expected: num(row.expected),
    decision: json<ExperimentDecision | null>(row.decision, null),
  };
}
const COLUMNS: Record<string, string> = {
  state: 'state',
  worktree: 'worktree',
  lanes: 'lanes',
  branch: 'branch',
  baseCommit: 'base_commit',
  bestCommit: 'best_commit',
  baseline: 'baseline',
  best: 'best',
  bestRuns: 'best_runs',
  experiments: 'experiments',
  kept: 'kept',
  tokensIn: 'tokens_in',
  tokensOut: 'tokens_out',
  cost: 'cost',
  stopRequested: 'stop_requested',
  pauseRequested: 'pause_requested',
  resumeAt: 'resume_at',
  stopReason: 'stop_reason',
  error: 'error',
  started: 'started',
  ended: 'ended',
  pid: 'pid',
  heartbeat: 'heartbeat',
  isolation: 'isolation',
  autonomy: 'autonomy',
  agentsTarget: 'lanes_target',
  agentsBusy: 'lanes_busy',
  activeMs: 'active_ms',
  focus: 'focus',
  notebook: 'notebook',
  lead: 'lead',
  private: 'private',
  model: 'model',
  checker: 'checker',
  opinion: 'opinion',
  leadState: 'lead_state',
  budgetExtra: 'budget_extra',
  calibration: 'calibration',
  noise: 'noise',
  confirmation: 'confirmation',
  review: 'review',
  spec: 'spec',
  specHash: 'spec_hash',
  digestState: 'digest_state',
  confirmRequest: 'confirm_request',
  pull: 'pull',
  host: 'host',
};
const encode = (value: unknown) =>
  value !== null && typeof value === 'object'
    ? JSON.stringify(value)
    : typeof value === 'boolean'
      ? Number(value)
      : (value as string | number | null);
/** The fields of a run's record that its agents write in their own words: the lead's. */
const WRITTEN = ['notebook', 'focus', 'stopReason'];
/** Research tasks and experiments, stored in the context's mypi.sqlite. */
export class TaskStore {
  constructor(
    readonly db: DatabaseSync,
    readonly reportPath: (task: string) => string | null = () => null,
  ) {}
  /**
   * Hears what a run's agents wrote into its record (0.33): an attempt's hypothesis, summary and
   * cause as it ends, and the lead's notebook, focus and reason to finish. The run's worker
   * listens, to credit the notes that text cites ([m:ID]). Nobody else does, and it changes
   * nothing that is stored.
   */
  onText: ((task: string, text: string) => void) | undefined;
  private wrote(task: string, parts: unknown[]) {
    if (!this.onText) return;
    const text = parts
      .filter((part) => part !== null && part !== undefined && part !== '')
      .map((part) => (typeof part === 'string' ? part : JSON.stringify(part)))
      .join('\n');
    if (text) this.onText(task, text);
  }
  create(input: {
    id: string;
    name: string;
    project: string | null;
    repo: string;
    specPath: string;
    specHash: string;
    spec: unknown;
    kind: ResearchKind;
    isolation: string;
    direction: string | null;
    autonomy?: Autonomy;
    agents?: number;
    lead?: boolean;
    host?: string;
    model?: string | null;
    /** Its second opinion (0.31): an agent or a model; null or absent: none. */
    checker?: string | null;
    /** The thread it is started for, and the commit it starts from (0.35). */
    request?: string | null;
    base?: string | null;
    /** The team gets nothing of it, and it reads everything. */
    private?: boolean;
    pull?: RunPull | null;
  }) {
    this.db
      .prepare(
        `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, kind, state, isolation,
           direction, autonomy, lanes_target, lead, host, created, model, checker, request, base,
           private, reads, pull)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.project,
        input.repo,
        input.specPath,
        input.specHash,
        JSON.stringify(input.spec),
        input.kind === 'explore' ? 'investigate' : 'loop',
        input.kind,
        input.isolation,
        input.direction,
        input.autonomy ?? 'auto',
        Math.max(1, Math.min(16, input.agents ?? 1)),
        Number(input.lead ?? false),
        input.host ?? 'local',
        Date.now(),
        input.model ?? null,
        input.checker ?? null,
        input.request ?? null,
        input.base ?? null,
        Number(input.private ?? false),
        readsOf(this.db, input.project, input.private ?? false),
        input.pull ? JSON.stringify(input.pull) : null,
      );
    return this.get(input.id)!;
  }
  /** The newest run started for a thread (0.35). */
  forRequest(thread: string): TaskRecord | undefined {
    const row = this.db
      .prepare('SELECT id FROM tasks WHERE request = ? ORDER BY created DESC, rowid DESC LIMIT 1')
      .get(thread) as Row | undefined;
    return row && this.get(String(row.id));
  }
  /** Merge into `pull` in one statement: the worker and the daemon both write it. Null takes a part out. */
  patchPull(id: string, patch: { [K in keyof RunPull]?: RunPull[K] | null }) {
    this.db
      .prepare(`UPDATE tasks SET pull = json_patch(coalesce(pull, '{}'), ?) WHERE id = ?`)
      .run(JSON.stringify(patch), id);
  }
  /** Merge into lead_state in one statement (the daemon and the worker both write it). */
  patchLeadState(id: string, patch: LeadState) {
    this.db
      .prepare(
        `UPDATE tasks SET lead_state = json_patch(coalesce(lead_state, '{}'), ?) WHERE id = ?`,
      )
      .run(JSON.stringify(patch), id);
  }
  get(id: string): TaskRecord | undefined {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
    return row ? this.withCounts(toTask(row, this.reportPath(String(row.id)))) : undefined;
  }
  find(nameOrId: string): TaskRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM tasks WHERE id = ? OR id LIKE ? OR name = ? ORDER BY created DESC LIMIT 1',
      )
      .get(nameOrId, `${nameOrId}%`, nameOrId) as Row | undefined;
    return row ? this.withCounts(toTask(row, this.reportPath(String(row.id)))) : undefined;
  }
  list(limit = 50): TaskRecord[] {
    return (
      this.db.prepare('SELECT * FROM tasks ORDER BY created DESC LIMIT ?').all(limit) as Row[]
    ).map((r) => this.withCounts(toTask(r, this.reportPath(String(r.id)))));
  }
  private withCounts(task: TaskRecord): TaskRecord {
    const row = this.db
      .prepare(`SELECT count(*) AS n FROM questions WHERE task = ? AND status = 'open'`)
      .get(task.id) as Row;
    task.openQuestions = Number(row.n);
    return task;
  }
  update(id: string, patch: Partial<Record<keyof typeof COLUMNS, unknown>>) {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = COLUMNS[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      values.push(encode(value));
    }
    if (sets.length)
      this.db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    this.wrote(
      id,
      WRITTEN.map((key) => (patch as Record<string, unknown>)[key]),
    );
  }
  /** Take ownership of a run for this process unless another live coordinator holds it. */
  claim(id: string, pid: number, staleMs = 180_000): boolean {
    const now = Date.now();
    const result = this.db
      .prepare(
        `UPDATE tasks SET pid = ?, heartbeat = ? WHERE id = ? AND (pid IS NULL OR pid = ? OR heartbeat IS NULL OR heartbeat < ?)`,
      )
      .run(pid, now, id, pid, now - staleMs);
    return Number(result.changes) === 1;
  }
  /** Heartbeat; also adds active time while the run is working. */
  beat(id: string, activeDelta: number) {
    this.db
      .prepare('UPDATE tasks SET heartbeat = ?, active_ms = active_ms + ? WHERE id = ?')
      .run(Date.now(), Math.max(0, Math.round(activeDelta)), id);
  }
  release(id: string, pid: number) {
    this.db
      .prepare('UPDATE tasks SET pid = NULL, lanes_busy = 0 WHERE id = ? AND pid = ?')
      .run(id, pid);
  }
  /** Add one reading of the second opinion to a run's rounds (0.31), in one statement. */
  addOpinion(id: string, round: OpinionRound) {
    this.db
      .prepare(
        `UPDATE tasks SET opinion = json_insert(coalesce(opinion, '[]'), '$[#]', json(?)) WHERE id = ?`,
      )
      .run(JSON.stringify(round), id);
  }
  addUsage(id: string, usage: { input: number; output: number; cost: number }) {
    this.db
      .prepare(
        'UPDATE tasks SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cost = cost + ? WHERE id = ?',
      )
      .run(usage.input, usage.output, usage.cost, id);
  }
  experiments(task: string): ExperimentView[] {
    return (
      this.db.prepare('SELECT * FROM experiments WHERE task = ? ORDER BY n').all(task) as Row[]
    ).map(toExperiment);
  }
  /** Allocate the next experiment number atomically (safe across lanes and processes). */
  startExperiment(
    task: string,
    info: { lane?: number; idea?: number | null; agent?: string | null; base?: string | null } = {},
  ): number {
    const row = this.db
      .prepare(
        `INSERT INTO experiments(task, n, status, started, lane, node, agent, base_commit)
         SELECT ?, coalesce(max(n), 0) + 1, 'running', ?, ?, ?, ?, ? FROM experiments WHERE task = ?
         RETURNING n`,
      )
      .get(
        task,
        Date.now(),
        info.lane ?? 1,
        info.idea ?? null,
        info.agent ?? null,
        info.base ?? null,
        task,
      ) as Row;
    return Number(row.n);
  }
  setExperimentAgent(task: string, n: number, agent: string) {
    this.db
      .prepare('UPDATE experiments SET agent = ? WHERE task = ? AND n = ?')
      .run(agent, task, n);
  }
  finishExperiment(
    task: string,
    n: number,
    patch: Partial<ExperimentView> & { runs?: number[]; logPath?: string },
  ) {
    this.db
      .prepare(
        `UPDATE experiments SET status = ?, hypothesis = ?, summary = ?, metric = ?, runs = ?, delta = ?, commit_sha = ?,
         patch_path = ?, log_path = ?, tokens_in = ?, tokens_out = ?, cost = ?, duration_ms = ?, note = ?,
         cause = ?, expected = ?, decision = ? WHERE task = ? AND n = ?`,
      )
      .run(
        patch.status ?? 'crashed',
        patch.hypothesis ?? null,
        patch.summary ?? null,
        patch.metric ?? null,
        JSON.stringify(patch.runs ?? []),
        patch.delta ?? null,
        patch.commit ?? null,
        patch.patchPath ?? null,
        patch.logPath ?? null,
        patch.tokensIn ?? null,
        patch.tokensOut ?? null,
        patch.cost ?? null,
        patch.durationMs ?? null,
        patch.note ?? null,
        patch.cause ?? null,
        patch.expected ?? null,
        patch.decision ? JSON.stringify(patch.decision) : null,
        task,
        n,
      );
    this.db
      .prepare(
        `UPDATE tasks SET experiments = (SELECT count(*) FROM experiments WHERE task = ? AND status NOT IN ('running','cancelled','withdrawn')) WHERE id = ?`,
      )
      .run(task, task);
    // A measured attempt joins its project's record of what was tried, which outlives the run.
    const record = this.get(task);
    const done = this.db
      .prepare('SELECT * FROM experiments WHERE task = ? AND n = ?')
      .get(task, n) as Row | undefined;
    if (record?.project && done) recordTried(this.db, record, toExperiment(done));
    this.wrote(task, [patch.hypothesis, patch.summary, patch.cause]);
  }
  /** Experiments left "running" by a crash become cancelled (they never count). */
  cancelRunning(task: string, note = 'interrupted') {
    this.db
      .prepare(
        `UPDATE experiments SET status = 'cancelled', note = ? WHERE task = ? AND status = 'running'`,
      )
      .run(note, task);
  }
  /** Delete a run's records. Its project's record of what was tried stays (ADR 0009). */
  remove(id: string) {
    for (const table of [
      'experiments',
      'agents',
      'notes',
      'questions',
      'nodes',
      'findings',
      'measurements',
    ])
      this.db.prepare(`DELETE FROM ${table} WHERE task = ?`).run(id);
    this.db.prepare('DELETE FROM events WHERE task = ?').run(id);
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }
}
