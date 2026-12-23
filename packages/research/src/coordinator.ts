import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  AGENT_LABEL,
  errorMessage,
  type ExperimentView,
  type FindingView,
  type IdeaView,
  type OpinionRound,
  type ReviewItem,
} from '@mypi/shared';
import {
  agentOfModel,
  cannotRunError,
  runAgent,
  type AgentHandle,
  type AgentOptions,
  type AgentResult,
  type ModelChoice,
} from './agent.js';
import type { Board } from './board.js';
import { ownDirections } from './directions.js';
import { changedFiles, commitAll, git, holdForeign, moveRef, readRef, runFiles } from './git.js';
import {
  checkIn,
  copySupport,
  freshWorktree,
  resetLane,
  runInputs,
  runSetup,
  SetupFailure,
  takeInputs,
} from './lanes.js';
import { classifyFailure, noEditable, staticChecks, unmatchedEditable } from './preflight.js';
import { Findings } from './explore.js';
import {
  runExperiment,
  type CriticInput,
  type Outcome,
  type RunContext,
  type Work,
} from './lane.js';
import { measure, type MeasureOptions, type MetricRun } from './metric.js';
import { Measurements, noiseFrom, type MeasureKind, type MeasureWhere } from './measurements.js';
import { confirmAgain, finish } from './finish.js';
import { endReason, unmeasured } from './ending.js';
import { writeFailedReport } from './journal.js';
import { requestFolder } from './request.js';
import { lintSpec } from './review.js';
import { runBaseline } from './baseline.js';
import type { OpinionAnswer, OpinionInput, Spent } from './opinion.js';
import { noiseOf } from './policy.js';
import { globMatcher, type Spec } from './spec.js';
import { listHosts } from './hosts.js';
import { autoFocus, budgetReason, Mutex, Semaphore } from './schedule.js';
import {
  allowance,
  hardLimit,
  maybeRaise,
  paceFull,
  paceKey,
  readPace,
  softLimit,
} from './pace.js';
import type { Isolation, SandboxConfig } from './sandbox.js';
import { counted, type Lane, type TaskRecord, type TaskStore } from './store.js';

export interface CoordinatorDeps {
  store: TaskStore;
  board: Board;
  artifacts: string;
  worktrees: string;
  agentDir: string;
  model: ModelChoice;
  protect: string[];
  /** Hard stop (SIGTERM): abort agents now, still write the report. */
  signal?: AbortSignal;
  memorySearch?: (query: string) => Promise<string>;
  teamPlaybook?: RunContext['teamPlaybook'];
  teamRules?: RunContext['teamRules'];
  summarize?: (
    task: TaskRecord,
    experiments: ExperimentView[],
    signal: AbortSignal,
    findings: FindingView[],
  ) => Promise<{ lessons: string[]; next: string[]; synthesis?: string }>;
  /**
   * Keep a run's notes for recall. `measured`: built by code from what the run measured (0.30),
   * not written by a model.
   */
  saveLessons?: (task: TaskRecord, lessons: string[], measured?: boolean) => Promise<void>;
  agent?: (options: AgentOptions) => Promise<AgentResult>;
  /** Reviews the spec for loopholes before agents start (one model call). */
  reviewSpec?: (spec: Spec) => Promise<ReviewItem[]>;
  /**
   * Reviews winning diffs for metric gaming (one model call per kept change). It reports what it
   * spent through `spent`: the run counts it, and the board shows a row of role critic (0.31).
   */
  critic?: (input: CriticInput, spent: Spent) => Promise<string | null>;
  /**
   * The run's checker (0.31), for a run with `checker` set: reads a Build run's change once it
   * makes acceptance pass, and its best commit at the end.
   */
  secondOpinion?: (
    input: OpinionInput,
    spent: Spent,
    signal?: AbortSignal,
  ) => Promise<OpinionAnswer>;
  /** What the person told this run's agents and nobody else (0.35, directions.ts). */
  directions?: readonly string[];
  /** Hooks for the planning layer (ideas, lead, questions); absent means one free-choice lane. */
  plan?: Planner;
  /** Most agents this run may use, whatever the owner asks for. */
  maxAgents?: number;
  tickMs?: number;
  graceMs?: number;
  /** Waits for metric retries (tests make them short). */
  retry?: Pick<MeasureOptions, 'waits' | 'retryMs'>;
  /** The CLI's name, for "resume with …" hints (default mypi). */
  command?: string;
  /** Plan runs as if each metric run took this long (the research bench simulates slow metrics). */
  assumeRunMs?: number;
}
/** Chooses work for idle lanes and reacts to results (ideas, lead, questions plug in here). */
export interface Planner {
  /** Work for one idle lane, or null when there is nothing to start right now. */
  next(run: RunContext, busy: Map<number, Work>): Work | null;
  done?(run: RunContext, work: Work, outcome: Outcome): void;
  tick?(run: RunContext, busy: Map<number, Work>): Promise<void>;
  prompt?(run: RunContext, agent: string, idea: IdeaView | null): string;
  tools?(run: RunContext, agent: string, idea: IdeaView | null): ToolDefinition[];
  /** A winning change the reviewer flagged was held back (Ask mode). */
  flagged?(run: RunContext, n: number, hypothesis: string, reason: string, patch: string): void;
  /** The second opinion says a kept change that makes acceptance pass misses the goal (0.31). */
  disagreed?(run: RunContext, n: number, hypothesis: string, round: OpinionRound): void;
  finish?(run: RunContext): Promise<void>;
}
const STOP_NOTE =
  '[Owner] Please stop now: submit your current change with submit_experiment, or stop if you have none.';

/** Run (or resume) one research run until it finishes, pauses, or is stopped. */
export async function runCoordinator(taskId: string, deps: CoordinatorDeps): Promise<TaskRecord> {
  const { store, board } = deps;
  let task = store.get(taskId)!;
  const spec = task.spec!;
  const dir = join(deps.artifacts, task.id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const hard = deps.signal ?? new AbortController().signal;
  const emit = (type: string, data: Record<string, unknown> = {}) =>
    board.event(task.id, type, { name: task.name, ...data });
  const setState = (state: TaskRecord['state'], extra: Record<string, unknown> = {}) => {
    store.update(task.id, { state, ...extra });
    emit('research.state', { state, ...extra });
  };
  /** End the run as failed. It keeps its state, so `research resume` can continue it later. */
  const fail = async (error: string, printed?: string) => {
    const command = deps.command ?? 'mypi';
    store.update(task.id, { state: 'failed', error, ended: Date.now(), agentsBusy: 0 });
    emit('research.failed', { error, resume: `${command} research resume ${task.id.slice(0, 8)}` });
    const failed = store.get(task.id)!;
    await writeFailedReport(dir, failed, store.experiments(task.id), command, printed).catch(
      () => {},
    );
    return failed;
  };
  const measurements = new Measurements(board.db);
  let ctxRef: RunContext | null = null;
  /** Pool every repeated run into the noise the keep rule uses; say so when it rises. */
  const refreshNoise = () => {
    const cal = store.get(task.id)!.calibration;
    if (!cal) return;
    const noise = noiseFrom(measurements.list(task.id), cal.sd, cal.df ?? cal.runs.length - 1);
    const before = store.get(task.id)!.noise?.used ?? cal.sd;
    store.update(task.id, { noise });
    if (ctxRef) ctxRef.noise = noiseOf(noise);
    if (noise.used > before * 1.2)
      emit('research.noise', {
        before,
        after: noise.used,
        runs: noise.runs,
        versions: noise.versions,
      });
  };
  const record =
    (kind: MeasureKind, where: MeasureWhere) =>
    (run: MetricRun): void => {
      const id = measurements.record(task.id, kind, where, run, {
        items: run.items ?? null,
        notes: run.notes ?? null,
      });
      if (run.value !== null) refreshNoise();
      // A failed run's output is the clue to what went wrong: keep it.
      else
        void mkdir(join(dir, 'runs'), { recursive: true, mode: 0o700 })
          .then(() => writeFile(join(dir, 'runs', `${id}.log`), run.output, { mode: 0o600 }))
          .catch(() => {});
    };
  const sandboxBase = {
    isolation: task.isolation as Isolation,
    data: spec.scope.data,
    path: spec.scope.path,
    network: spec.scope.network,
    cache: join(dir, 'cache'),
    protect: deps.protect,
    // A teammate's request (0.35) works on what they may have committed.
    ...(task.request ? { foreign: true } : { linksOf: task.repo }),
  };
  let common: string | undefined;
  // Commands may run on another machine over ssh; agents and their edits stay here.
  const host =
    task.host !== 'local' ? listHosts(board.db).find((h) => h.id === task.host) : undefined;
  if (task.host !== 'local' && !host)
    return fail(`The machine "${task.host}" is not set up any more.`);
  const gpus =
    host?.gpus
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean) ?? [];
  const sandbox = (worktree: string): SandboxConfig => {
    const k = Number(/l(\d+)$/.exec(worktree)?.[1] ?? 1);
    return {
      ...sandboxBase,
      worktree,
      readOnly: [],
      gitCommonDir: common,
      ...(host ? { host, ...(gpus.length ? { gpu: gpus[(k - 1) % gpus.length] } : {}) } : {}),
    };
  };
  // Heartbeat (the daemon restarts a silent coordinator) and active time for the hours budget.
  let lastBeat = Date.now();
  const beat = () => {
    const now = Date.now();
    const t = store.get(task.id);
    const active =
      t?.state === 'running' &&
      readPace(board.db, now, paceKey(deps.model.provider)).cooldownUntil <= now;
    store.beat(task.id, active ? now - lastBeat : 0);
    lastBeat = now;
  };
  const heartbeat = setInterval(beat, 15_000);
  try {
    return await coordinate();
  } finally {
    clearInterval(heartbeat);
    beat();
  }
  async function coordinate(): Promise<TaskRecord> {
    // Recovery from an interrupted coordinator.
    store.cancelRunning(task.id);
    board.closeOrphans(task.id);
    store.update(task.id, { agentsBusy: 0 });

    // Prepare: a result branch at HEAD, or at the commit it was given (0.35), and a first lane.
    if (!task.branch || !task.bestCommit) {
      setState('preparing', { started: task.started ?? Date.now() });
      const branch = `mypi/research/${task.name}-${task.id.slice(0, 6)}`;
      const head = task.base ?? (await git(task.repo, 'rev-parse', 'HEAD'));
      // -f: a run restarted after an early failure begins again at the current commit.
      await git(task.repo, 'branch', '-f', branch, head).catch(() => {});
      const base = await readRef(task.repo, branch);
      store.update(task.id, { branch, baseCommit: base, bestCommit: base });
      task = store.get(task.id)!;
      // A start, or a start again: the spec's helper files as they are now (0.32). A run for a
      // teammate's request (0.35) was given its own, and nothing of it is in the repository.
      if (!task.request) await takeInputs(task.repo, dir, spec.name);
    }
    // A run from before 0.32, resumed, takes them now.
    if (!task.request && !existsSync(runInputs(dir))) await takeInputs(task.repo, dir, spec.name);
    const branch = task.branch!;
    // The branch ref is the truth: adopt a commit that landed just before a crash.
    const ref = await readRef(task.repo, branch);
    if (ref !== task.bestCommit) store.update(task.id, { bestCommit: ref, bestRuns: [] });
    common = resolve(task.repo, await git(task.repo, 'rev-parse', '--git-common-dir'));
    const lanes = new Map<number, Lane>(task.lanes.map((l) => [l.k, l]));
    const saveLanes = () =>
      store.update(task.id, { lanes: [...lanes.values()], worktree: lanes.get(1)?.path ?? null });
    const ensureLane = async (k: number, commitSetup: boolean): Promise<Lane> => {
      const known = lanes.get(k);
      const best = store.get(task.id)!.bestCommit!;
      if (known && existsSync(known.path)) {
        if (task.request) await holdForeign(task.repo, known.path);
        await resetLane(known.path, best, dir, spec.name);
        return known;
      }
      const lane = { k, path: join(deps.worktrees, task.id, `l${k}`) };
      await mkdir(join(deps.worktrees, task.id), { recursive: true, mode: 0o700 });
      await freshWorktree(task.repo, lane.path, best, { foreign: !!task.request });
      // Files kept with the spec (e.g. a metric script): the run's copy, never committed (0.32),
      // so merging the result branch brings none and never meets the person's own copy.
      await copySupport(runInputs(dir), lane.path, spec.name);
      if (spec.setup) {
        await runSetup(spec, sandbox(lane.path), join(dir, `setup-l${k}.log`), hard, `lane ${k}`);
        const current = store.get(task.id)!.bestCommit!;
        if (commitSetup && (await changedFiles(lane.path, current)).length) {
          const commit = await commitAll(lane.path, 'mypi: setup');
          if (await moveRef(lane.path, branch, commit, current))
            store.update(task.id, { bestCommit: commit });
        }
        await resetLane(lane.path, store.get(task.id)!.bestCommit!, dir, spec.name);
      }
      lanes.set(k, lane);
      saveLanes();
      return lane;
    };
    // Before anything is spent: files the commands need, then setup in a real copy.
    const first = store.get(task.id)!.baseline === null && spec.kind !== 'explore';
    const notes = first
      ? await staticChecks(task.repo, spec, {
          sandboxed: task.isolation === 'bwrap',
          commit: task.base,
          inputs: runInputs(dir),
          foreign: !!task.request,
        }).catch(() => [])
      : [];
    if (first) {
      store.update(task.id, {
        focus: {
          headline: 'Checking the setup',
          narrative: 'Making a copy of the repository and running setup, the check and the metric.',
          next: [],
          by: 'auto',
          at: Date.now(),
        },
      });
      emit('research.focus', {});
    }
    // Nothing the agents may edit: every change would be rejected, so stop before spending.
    const editable = spec.scope.editable;
    if (
      first &&
      editable.length &&
      (await unmatchedEditable(task.repo, spec, task.base)).length === editable.length
    ) {
      const p = noEditable(spec);
      return fail(`${p.message} ${p.fix}`);
    }
    const also = notes
      .filter((n) => n.severity !== 'low')
      .map((n) => ` Also: ${n.text}`)
      .join('');
    try {
      await ensureLane(1, store.get(task.id)!.baseline === null);
    } catch (error) {
      if (!(error instanceof SetupFailure)) return fail(errorMessage(error));
      const p = classifyFailure(
        'setup',
        {
          code: error.result.code,
          output: `${error.result.stdout}\n${error.result.stderr}`,
          timedOut: error.result.timedOut,
        },
        spec,
        task.repo,
      );
      return fail(
        `Setup failed in the run's copy of the repository. ${p.message} ${p.fix} See setup-l1.log.${also}`,
        p.tail,
      );
    }
    task = store.get(task.id)!;
    if (task.confirmRequest)
      return confirmAgain(
        task.id,
        deps,
        {
          sandbox,
          record,
          signal: hard,
          emit,
          dir,
          ...(deps.retry ? { retry: deps.retry } : {}),
        },
        lanes.get(1)!,
      );
    if (!task.review.length && spec.kind !== 'explore') {
      const review = [
        ...notes,
        ...lintSpec(spec, {
          ownTest: !!task.request && spec.metric.command.includes(requestFolder(spec.name)),
        }),
        // The check of a teammate's request (0.35) was read by its person, and tried: no model reads it again.
        ...((task.request ? null : await deps.reviewSpec?.(spec).catch(() => [])) ?? []),
      ];
      if (review.length) {
        store.update(task.id, { review });
        emit('research.review', {
          items: review.length,
          high: review.filter((r) => r.severity === 'high').length,
        });
      }
    }
    // A check that fails on the unchanged code would discard every change: stop now.
    if (first && spec.check) {
      const lane = lanes.get(1)!;
      const sb = sandbox(lane.path);
      const ro = globMatcher(spec.scope.readOnly);
      const files = await runFiles(lane.path);
      sb.readOnly = files.filter((f) => ro(f)).map((f) => join(lane.path, f));
      const check = await checkIn(sb, spec, { dir, request: !!task.request, signal: hard });
      await writeFile(join(dir, 'check.log'), `${check.stdout}\n${check.stderr}`, { mode: 0o600 });
      if (check.code !== 0 && !hard.aborted) {
        const output = `${check.stdout}\n${check.stderr}`;
        const p = classifyFailure(
          'check',
          { code: check.code, output, timedOut: check.timedOut },
          spec,
          lane.path,
        );
        return fail(
          `The check fails on the unchanged code, so no change could be kept. ${p.message} ${p.fix} See check.log.${also}`,
          p.tail,
        );
      }
    }
    if (spec.kind !== 'explore' && (task.baseline === null || !task.bestRuns.length)) {
      setState('baseline');
      const lane = lanes.get(1)!;
      const error = await runBaseline({
        task,
        spec,
        dir,
        store,
        lanePath: lane.path,
        sandbox: sandbox(lane.path),
        signal: hard,
        emit,
        record,
        saved: (commit) => measurements.saved(task.id, 'calibration', commit),
        retry: deps.retry,
        assumeRunMs: deps.assumeRunMs,
      });
      if (error) return fail(error.error, error.printed);
    }
    setState('running', { resumeAt: null, error: null });

    const live = new Map<string, AgentHandle>();
    const stopped = new Set<string>();
    // The agent cannot run here (0.32): every lane stops at once, and the run fails with why.
    const halt = new AbortController();
    let cannotRun: string | null = null;
    const integrateLock = new Mutex();
    const metricSlots = new Semaphore(Math.max(1, spec.budget.metricSlots ?? 1));
    const busy = new Map<number, Work>();
    const running = new Map<number, Promise<void>>();
    const ctx: RunContext = {
      id: task.id,
      name: task.name,
      spec,
      dir,
      branch,
      store,
      board,
      agentDir: deps.agentDir,
      model: deps.model,
      signal: AbortSignal.any([hard, halt.signal]),
      emit,
      live,
      stopped,
      integrate: (fn) => integrateLock.run(fn),
      measureSlot: (fn) => metricSlots.run(fn),
      sandbox,
      agent: deps.agent ?? runAgent,
      memorySearch: deps.memorySearch,
      teamPlaybook: deps.teamPlaybook,
      teamRules: deps.teamRules,
      // What you say on the run's page counts as well: the work is for someone else.
      ...(deps.directions
        ? {
            own: ownDirections(() => [...deps.directions!, ...board.directions(task.id)], {
              repo: task.repo,
              commit: task.baseCommit!,
              known: [spec.goal, spec.metric.command, spec.check, ...spec.scope.editable].join(
                '\n',
              ),
            }),
          }
        : {}),
      findings: new Findings(board.db),
      canary: async () => {
        const lane = await ensureLane(99, false);
        const commit = store.get(task.id)!.bestCommit;
        const m = await measure(
          { ...spec, metric: { ...spec.metric, repeat: 1 } },
          sandbox(lane.path),
          hard,
          { ...deps.retry, trusted: true, onRun: record('canary', { commit }) },
        );
        return {
          ok: m.ok,
          error: m.error
            ? `${m.error}: ${m.output.trim().split('\n').slice(-2).join(' ').slice(0, 160)}`
            : null,
        };
      },
      noise: (() => {
        const t = store.get(task.id)!;
        return t.noise
          ? noiseOf(t.noise)
          : t.calibration
            ? noiseOf({
                used: t.calibration.sd,
                usedDf: t.calibration.df ?? t.calibration.runs.length - 1,
              })
            : undefined;
      })(),
      record,
      ...(deps.retry ? { retry: deps.retry } : {}),
      critic: deps.critic,
      secondOpinion: deps.secondOpinion,
      others: (k) =>
        [...busy.entries()]
          .filter(([lane]) => lane !== k)
          .map(
            ([lane, work]) =>
              `agent ${lane}: ${work.idea ? `idea “${work.idea.title}”` : 'free choice'}`,
          ),
    };
    ctxRef = ctx;
    refreshNoise();
    const plan = deps.plan;
    if (plan?.flagged)
      ctx.onFlag = (n, h, reason, patch) => plan.flagged!(ctx, n, h, reason, patch);
    if (plan?.disagreed) ctx.onOpinion = (n, h, round) => plan.disagreed!(ctx, n, h, round);
    if (plan?.prompt) ctx.extraPrompt = (agent, idea) => plan.prompt!(ctx, agent, idea);
    if (plan?.tools) ctx.extraTools = (agent, idea) => plan.tools!(ctx, agent, idea);
    const tick = deps.tickMs ?? 2000;
    const grace = deps.graceMs ?? 120_000;
    let drain: {
      reason: string;
      kind: 'stop' | 'pause' | 'budget' | 'cooldown';
      deadline: number;
    } | null = null;
    let infraErrors = 0;
    let lastFocus = '';
    const refreshFocus = (note?: string) => {
      const t = store.get(task.id)!;
      if (t.focus?.by === 'lead' && Date.now() - t.focus.at < 30 * 60_000 && !note) return;
      const focus = autoFocus(t, store.experiments(task.id), busy.size, note);
      const key = `${focus.headline}|${focus.narrative}`;
      if (key === lastFocus) return;
      lastFocus = key;
      store.update(task.id, { focus });
      emit('research.focus', { focus });
    };
    const from = (note: { author: string }) =>
      note.author === 'lead' ? '[Lead note]' : '[Owner note]';
    const deliverNotes = () => {
      for (const note of board.undelivered(task.id)) {
        if (note.target.startsWith('agent:')) {
          const handle = live.get(note.target.slice(6));
          if (handle) handle.steer(`${from(note)} ${note.text}`);
          board.delivered(note.id);
        } else if (note.target === 'task' || note.target === 'all') {
          for (const [agent, handle] of live)
            if (!agent.includes('-lead-')) handle.steer(`${from(note)} ${note.text}`);
          board.delivered(note.id);
        } else if (note.target.startsWith('idea:')) {
          const idea = Number(note.target.slice(5));
          for (const a of board.agents(task.id))
            if (a.ended === null && a.idea === idea)
              live.get(a.id)?.steer(`${from(note)} ${note.text}`);
          board.delivered(note.id);
        } else if (!task.lead) board.delivered(note.id);
      }
      for (const id of board.stopRequests(task.id)) {
        if (stopped.has(id)) continue;
        stopped.add(id);
        live.get(id)?.abort();
      }
    };
    const startLane = (k: number, work: Work) => {
      busy.set(k, work);
      store.update(task.id, { agentsBusy: busy.size });
      const promise = (async () => {
        try {
          const lane = await ensureLane(k, false);
          const outcome = await runExperiment(ctx, lane, work);
          if (outcome.cannotRun && !cannotRun) {
            cannotRun = cannotRunError(deps.model.provider, outcome.cannotRun, deps.command);
            halt.abort();
            for (const handle of live.values()) handle.abort();
          }
          if (outcome.limit) {
            const pace = hardLimit(
              board.db,
              outcome.limit,
              Date.now(),
              paceKey(deps.model.provider),
            );
            emit('research.limit', {
              limit: pace.limit,
              cooldownUntil: pace.cooldownUntil,
              message: outcome.limit.message,
            });
          } else if (outcome.softLimits) {
            const pace = softLimit(board.db, Date.now(), paceKey(deps.model.provider));
            emit('research.limit', { limit: pace.limit, cooldownUntil: pace.cooldownUntil });
          }
          infraErrors = outcome.infraError ? infraErrors + 1 : 0;
          deps.plan?.done?.(ctx, work, outcome);
        } catch (error) {
          infraErrors++;
          emit('research.error', { lane: k, error: errorMessage(error) });
        } finally {
          busy.delete(k);
          running.delete(k);
          store.update(task.id, { agentsBusy: busy.size });
          refreshFocus();
        }
      })();
      running.set(k, promise);
    };
    const cap = () => Math.max(1, Math.min(deps.maxAgents ?? 16, spec.budget.maxAgents ?? 16));
    for (;;) {
      if (cannotRun) {
        // No attempt can get past it, so none more starts: the run fails now with what to do.
        await Promise.allSettled(running.values());
        const focus = {
          headline: `${AGENT_LABEL[agentOfModel(deps.model.provider)]} could not run`,
          narrative: '',
          next: [],
          by: 'auto' as const,
          at: Date.now(),
        };
        store.update(task.id, { focus });
        emit('research.focus', { focus });
        return fail(cannotRun);
      }
      const now = Date.now();
      const cooling = readPace(board.db, now, paceKey(deps.model.provider)).cooldownUntil;
      deliverNotes();
      await deps.plan?.tick?.(ctx, busy);
      const t = store.get(task.id)!;
      if (hard.aborted && !drain) drain = { reason: 'stopped by you', kind: 'stop', deadline: now };
      if (!drain) {
        const reason = t.stopRequested
          ? 'stopped by you'
          : t.pauseRequested
            ? 'paused by you'
            : budgetReason(t, store.experiments(task.id), busy.size);
        if (reason) {
          const kind = t.stopRequested ? 'stop' : t.pauseRequested ? 'pause' : 'budget';
          drain = { reason, kind, deadline: kind === 'budget' ? Infinity : now + grace };
          if (kind !== 'budget') for (const handle of live.values()) handle.steer(STOP_NOTE);
          // Said in words that fit a run that measured nothing (0.32); the stored reason stays.
          const said = endReason(reason, unmeasured(t, store.experiments(task.id)));
          refreshFocus(kind === 'budget' ? `Finishing: ${said}` : `Stopping: ${said}`);
        } else if (cooling - now > 20 * 60_000 && !busy.size) {
          drain = { reason: 'waiting for the model provider', kind: 'cooldown', deadline: now };
        }
      }
      if (infraErrors >= 3 && !drain) {
        for (const handle of live.values()) handle.abort();
        await Promise.allSettled(running.values());
        return fail('Three experiments in a row failed inside MyPi. See coordinator.log.');
      }
      if (drain) {
        if (now >= drain.deadline)
          for (const [id, handle] of live) {
            stopped.add(id);
            handle.abort();
          }
        if (!running.size) break;
      } else if (cooling > now) {
        refreshFocus(
          `Waiting for the model provider until ${new Date(cooling).toLocaleTimeString()}`,
        );
      } else {
        const target = Math.min(t.agentsTarget, cap());
        let free = allowance(board.db, now, paceKey(deps.model.provider));
        const max = t.maxExperiments ?? spec.budget.experiments;
        let left = max - store.experiments(task.id).filter(counted).length - busy.size;
        for (let k = 1; k <= target && free > 0 && left > 0 && !cannotRun; k++) {
          if (busy.has(k)) continue;
          const work = deps.plan ? deps.plan.next(ctx, busy) : { idea: null };
          if (!work) break;
          startLane(k, work);
          free--;
          left--;
        }
        maybeRaise(
          board.db,
          cap(),
          paceFull(busy.size, target, free),
          Date.now(),
          paceKey(deps.model.provider),
        );
        refreshFocus();
      }
      await Promise.race([sleep(tick), ...running.values()]);
    }
    await Promise.allSettled(running.values());
    const final = store.get(task.id)!;
    if (drain?.kind === 'pause' || drain?.kind === 'cooldown') {
      const resumeAt =
        drain.kind === 'cooldown'
          ? readPace(board.db, Date.now(), paceKey(deps.model.provider)).cooldownUntil
          : null;
      store.update(task.id, { pauseRequested: false, resumeAt });
      setState('paused', { resumeAt });
      refreshFocus(
        drain.kind === 'cooldown'
          ? `Paused until ${new Date(resumeAt!).toLocaleTimeString()} (provider limit)`
          : 'Paused by you',
      );
      emit('research.paused', { resumeAt, reason: drain.reason });
      return store.get(task.id)!;
    }
    store.update(task.id, { stopReason: drain?.reason ?? final.stopReason });
    return finish(task.id, deps, ctx, [...lanes.values()], drain?.kind === 'stop');
  }
}
