import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  errorMessage,
  truncate,
  type ExperimentStatus,
  type ExperimentView,
  type IdeaView,
  type OpinionRound,
  type PlaybookSection,
  promptFile,
} from '@mypi/shared';
import {
  agentCannotRun,
  type AgentHandle,
  type AgentOptions,
  type AgentResult,
  type CannotRun,
  type ModelChoice,
  type ProviderLimit,
} from './agent.js';
import type { Board } from './board.js';
import type { OwnDirections } from './directions.js';
import { changedFiles, checksums, diff, runFiles, sameChecksums } from './git.js';
import { checkIn, resetLane, runInputs, withoutOwnTest } from './lanes.js';
import { appendResult } from './journal.js';
import { runExploration, type Findings } from './explore.js';
import type { Measurement, MeasureOptions, MetricRun } from './metric.js';
import type { MeasureKind, MeasureWhere } from './measurements.js';
import { requestFolder } from './request.js';
import type { SandboxConfig } from './sandbox.js';
import { globMatcher, type Spec } from './spec.js';
import type { Lane, TaskStore } from './store.js';
import { experimentTools, type ExperimentToolsOptions, type Submission } from './tools.js';
import { incumbentOf, integrate, measureCandidate } from './integrate.js';
import type { Noise } from './policy.js';
import { pastExperimentsTool } from './history.js';
import { Measurements } from './measurements.js';
import { itemChanges, itemTable, metricNotes } from './per-item.js';
import { Ideas } from './ideas.js';
import { experimentPrompt } from './prompt.js';
import { triedSection, TRIED_SHARE } from './tried.js';
import {
  askOpinion,
  OPINION_DISAGREES,
  spentOn,
  type OpinionAnswer,
  type OpinionInput,
  type Spent,
} from './opinion.js';

export { experimentPrompt, fmt } from './prompt.js';

const systemPrompt = () => promptFile(import.meta.url, 'experiment');

/** What a coordinator shares with its lanes. */
export interface RunContext {
  id: string;
  name: string;
  spec: Spec;
  dir: string;
  branch: string;
  store: TaskStore;
  board: Board;
  agentDir: string;
  model: ModelChoice;
  signal: AbortSignal;
  emit: (type: string, data?: Record<string, unknown>) => void;
  live: Map<string, AgentHandle>;
  /** Agents the owner stopped from the UI. */
  stopped: Set<string>;
  integrate: <T>(fn: () => Promise<T>) => Promise<T>;
  measureSlot: <T>(fn: () => Promise<T>) => Promise<T>;
  sandbox: (lanePath: string) => SandboxConfig;
  agent: (options: AgentOptions) => Promise<AgentResult>;
  memorySearch?: ((query: string) => Promise<string>) | undefined;
  /**
   * The team rules for the files the run may change (0.34): one a line, or nothing. Asked with
   * the spec's editable patterns.
   */
  teamRules?: ((editable: string[]) => Promise<string>) | undefined;
  /** What teammates' runs in this project learned (failures first). */
  teamPlaybook?:
    | ((
        goal: string,
        metric: string | null,
      ) => Promise<{ section: PlaybookSection; text: string }[]>)
    | undefined;
  /** What the other agents are working on right now. */
  others: (lane: number) => string[];
  /** Extra prompt sections (owner answers) and tools (ask_owner) for one agent. */
  extraPrompt?: (agent: string, idea: IdeaView | null) => string;
  extraTools?: (agent: string, idea: IdeaView | null) => ToolDefinition[];
  /** Explore runs record cited findings here. */
  findings: Findings;
  /** Run the metric once on the best version (the supervisor's environment check). */
  canary?: () => Promise<{ ok: boolean; error: string | null }>;
  /** Run-to-run noise of the metric, when known; it can rise during a run. */
  noise?: Noise | undefined;
  /** Records each metric run (for noise and per-item results) and updates `noise`. */
  record?: (kind: MeasureKind, where: MeasureWhere) => (run: MetricRun) => void;
  /** Waits for retries (tests shorten them). */
  retry?: Pick<MeasureOptions, 'waits' | 'retryMs'>;
  /**
   * Reviews a winning diff; returns a reason when it looks like gaming the metric. It reports what
   * it spent through `spent` (0.31).
   */
  critic?: ((input: CriticInput, spent: Spent) => Promise<string | null>) | undefined;
  /** A change held back in Ask mode because the reviewer flagged it. */
  onFlag?: (n: number, hypothesis: string, reason: string, patch: string) => void;
  /**
   * The run's checker (0.31): reads a Build run's change once it makes acceptance pass. Called
   * only for a run with `checker` set; a throw is a round that could not run.
   */
  secondOpinion?:
    | ((input: OpinionInput, spent: Spent, signal?: AbortSignal) => Promise<OpinionAnswer>)
    | undefined;
  /** What the person told this run's agents and nobody else (0.35), for a teammate's request. */
  own?: OwnDirections | undefined;
  /** The second opinion disagreed with a kept change that makes acceptance pass (0.31). */
  onOpinion?: (n: number, hypothesis: string, round: OpinionRound) => void;
}
export interface CriticInput {
  goal: string;
  metric: string;
  hypothesis: string;
  before: number | null;
  after: number | null;
  diff: string;
}
async function runCheck(ctx: RunContext, sandbox: SandboxConfig): Promise<string | null> {
  const request = !!ctx.store.get(ctx.id)!.request;
  const result = await checkIn(sandbox, ctx.spec, { dir: ctx.dir, request, signal: ctx.signal });
  return result.code === 0
    ? null
    : `broke the check (\`${truncate(ctx.spec.check!, 60)}\` exited ${result.timedOut ? 'on timeout' : result.code})`;
}
async function reviewChange(
  ctx: RunContext,
  base: string,
  lane: Lane,
  n: number,
  hypothesis: string,
  m: Measurement,
) {
  const patch = await diff(lane.path, base).catch(() => '');
  const task = ctx.store.get(ctx.id)!;
  return ctx.critic!(
    {
      goal: ctx.spec.goal,
      metric: `${ctx.spec.metric.name} (${ctx.spec.metric.direction}) by \`${ctx.spec.metric.command}\``,
      hypothesis,
      before: task.best,
      after: m.mean,
      diff: truncate(patch, 12_000),
    },
    // Its cost counts in the run's, on a board row of its own (0.31).
    spentOn(ctx, `${ctx.id.slice(0, 8)}-critic-${n}`, n),
  ).catch(() => null);
}
export interface Work {
  idea: IdeaView | null;
}
export interface Outcome {
  n: number;
  status: ExperimentStatus;
  limit: ProviderLimit | null;
  softLimits: number;
  nextIdeas: string[];
  infraError: boolean;
  /** The agent could not run at all (0.32): its sign-in or its model. The run ends at once. */
  cannotRun?: CannotRun | null;
}

/** Said to the agents of a request whose check is a test of its own (0.35): that one is not kept. */
const OWN_TEST =
  'The test under .mypi/ only checks this run and is not kept. The project’s own tests run without it. Add a test of the same to them, in a file you may edit.';
/** Said in place of what an agent wrote, when that told something only the agents may know (0.35). */
const UNSAID = 'A change for the goal.';
/**
 * A request's own test in its lane, for the agent's commands: there for the check, and for a command that
 * names its folder. The project's tests run without it, as MyPi runs them. Undefined: it has none.
 */
function ownTestOf(ctx: RunContext, lane: Lane): ExperimentToolsOptions['ownTest'] {
  const { spec, dir } = ctx;
  const { name } = spec;
  if (!ctx.store.get(ctx.id)!.request || !existsSync(join(runInputs(dir), requestFolder(name))))
    return undefined;
  return {
    finds: (command) => command.includes('.mypi') || command.includes(spec.metric.command),
    without: (work) => withoutOwnTest({ path: lane.path, dir, name }, work),
  };
}
/** What an agent handed in, as it goes into the commit, the report and the project's notes. */
async function told(own: OwnDirections, s: Submission): Promise<Submission> {
  const said = async (text: string) => (await own.forOthers(text)) ?? UNSAID;
  const ideas = await Promise.all(s.nextIdeas.map((idea) => own.forOthers(idea)));
  return {
    ...s,
    hypothesis: await said(s.hypothesis),
    summary: await said(s.summary),
    nextIdeas: ideas.filter((idea) => idea !== null),
    cause: s.cause && (await own.forOthers(s.cause)),
  };
}
/** One experiment in one lane: agent → verify → measure → integrate onto the best branch. */
export async function runExperiment(ctx: RunContext, lane: Lane, work: Work): Promise<Outcome> {
  if (ctx.spec.kind === 'explore') return runExploration(ctx, lane, work);
  const { store, board, spec } = ctx;
  const task = store.get(ctx.id)!;
  const base = task.bestCommit!;
  const idea = work.idea;
  const n = store.startExperiment(ctx.id, { lane: lane.k, idea: idea?.id ?? null, base });
  const agentId = `${ctx.id.slice(0, 8)}-${n}`;
  store.setExperimentAgent(ctx.id, n, agentId);
  board.startAgent({
    id: agentId,
    task: ctx.id,
    role: 'experiment',
    lane: lane.k,
    idea: idea?.id ?? null,
    experiment: n,
    model: `${ctx.model.provider}/${ctx.model.model}`,
  });
  ctx.emit('research.experiment', {
    n,
    lane: lane.k,
    idea: idea?.id ?? null,
    agent: agentId,
    state: 'started',
  });
  const started = Date.now();
  const outcome: Outcome = {
    n,
    status: 'crashed',
    limit: null,
    softLimits: 0,
    nextIdeas: [],
    infraError: false,
  };
  const result: Partial<ExperimentView> & { runs?: number[]; logPath?: string } = {};
  const sandbox = ctx.sandbox(lane.path);
  let usage = { input: 0, output: 0, cost: 0 };
  /** The agent is being called: a throw now is the agent's, not MyPi's. */
  let asking = false;
  const discard = async (status: ExperimentStatus, note: string | null) => {
    const patch = await diff(lane.path, base).catch(() => '');
    if (patch.trim()) {
      result.patchPath = join(ctx.dir, `exp-${n}.patch`);
      await writeFile(result.patchPath, patch, { mode: 0o600 });
    }
    await resetLane(lane.path, base, ctx.dir, spec.name).catch(() => {});
    Object.assign(result, { status, note });
  };
  try {
    await resetLane(lane.path, base, ctx.dir, spec.name);
    const readOnly = globMatcher(spec.scope.readOnly);
    const editable = globMatcher(spec.scope.editable);
    // The spec's helper files too, though never committed (0.32).
    const files = await runFiles(lane.path);
    sandbox.readOnly = files.filter((f) => readOnly(f)).map((f) => join(lane.path, f));
    const sums = await checksums(lane.path, spec.scope.readOnly);
    const history = store.experiments(ctx.id).filter((e) => e.n !== n);
    const lessons = ctx.memorySearch
      ? await ctx
          .memorySearch(`${spec.goal} ${idea?.title ?? ''} ${spec.ideas}`.slice(0, 500))
          .catch(() => '')
      : '';
    // The team rules for the files the run may change (0.34), less those its notes show already.
    const rules = (ctx.teamRules ? await ctx.teamRules(spec.scope.editable).catch(() => '') : '')
      .split('\n')
      .filter((line) => {
        const ref = /^- (\[m:\d+\])/.exec(line)?.[1];
        return line && !(ref && lessons.includes(`${ref} `));
      })
      .join('\n');
    let submission: Submission | null = null;
    let withdrawal: string | null = null;
    let lastWrite = 0;
    const log: string[] = [];
    asking = true;
    const agent = await ctx.agent({
      agentDir: ctx.agentDir,
      scratch: join(ctx.dir, 'agent', `l${lane.k}`),
      sessionDir: join(ctx.dir, 'sessions'),
      model: ctx.model,
      cwd: lane.path,
      system: systemPrompt(),
      prompt: experimentPrompt(store.get(ctx.id)!, spec, n, history, {
        lessons,
        rules,
        directions: [
          ...(ctx.own?.lines() ?? board.directions(ctx.id)),
          ...(spec.metric.command.includes(requestFolder(spec.name)) ? [OWN_TEST] : []),
        ],
        idea,
        others: ctx.others(lane.k),
        answers: ctx.extraPrompt?.(agentId, idea) ?? '',
        // For a teammate (0.35) only what the team has: a run of yours may be private.
        tried: task.request ? '' : triedSection(store.db, task, TRIED_SHARE.agent),
        paused: new Ideas(store.db)
          .list(ctx.id)
          .filter((i) => i.status === 'paused')
          .map((i) => ({ title: i.title, summary: i.summary })),
        ...metricExtras(ctx, history),
      }),
      nudge:
        'You have not called submit_experiment. If your change is ready, call it now; otherwise make your best change and submit it.',
      done: () => submission !== null || withdrawal !== null,
      tools: [
        ...experimentTools({
          sandbox,
          readOnly: spec.scope.readOnly,
          onSubmit: (s) => (submission = s),
          onWithdraw: (reason) => (withdrawal = reason),
          memorySearch: ctx.memorySearch,
          extraRead: spec.scope.data,
          ownTest: ownTestOf(ctx, lane),
        }),
        pastExperimentsTool(store, ctx.id, task.repo),
        ...(ctx.extraTools?.(agentId, idea) ?? []),
      ],
      timeoutMs: spec.budget.experimentTimeoutMs,
      quietMs: Math.min(10 * 60_000, Math.max(60_000, spec.budget.experimentTimeoutMs / 2)),
      signal: ctx.signal,
      onStart: (handle) => {
        ctx.live.set(agentId, handle);
        if (handle.sessionFile) board.setSession(agentId, handle.sessionFile);
      },
      onLog: (line) => log.push(line),
      onActivity: (a) => {
        if (a.kind !== 'tool' && Date.now() - lastWrite < 1000) return;
        lastWrite = Date.now();
        board.activity(agentId, a.text, a.kind === 'tool' ? 'running' : 'thinking');
      },
    });
    asking = false;
    ctx.live.delete(agentId);
    board.setSession(agentId, agent.sessionFile);
    usage = agent.usage;
    store.addUsage(ctx.id, agent.usage);
    outcome.softLimits = agent.softLimits;
    result.logPath = join(ctx.dir, `exp-${n}.log`);
    await writeFile(result.logPath, log.join('\n'), { mode: 0o600 });
    const handedIn = submission as Submission | null;
    const sub = handedIn && ctx.own ? await told(ctx.own, handedIn) : handedIn;
    if (withdrawal !== null && ctx.own)
      withdrawal = (await ctx.own.forOthers(withdrawal)) ?? 'it gave no reason that can be shown';
    Object.assign(result, {
      hypothesis: sub?.hypothesis ?? null,
      summary: sub?.summary ?? null,
      // Said before MyPi measured; stored for the person, not shown to other agents.
      cause: sub?.cause ?? null,
      expected: sub?.expected ?? null,
      tokensIn: agent.usage.input,
      tokensOut: agent.usage.output,
      cost: agent.usage.cost,
    });
    outcome.nextIdeas = sub?.nextIdeas ?? [];
    board.activity(agentId, 'checking the change', 'checking');
    const changed = await changedFiles(lane.path, base);
    // A name that ends in a slash is a repository made in the project: git would keep only its commit's id.
    const outside = changed.filter((f) => !editable(f) || readOnly(f) || f.endsWith('/'));
    if (agent.rateLimited) {
      outcome.limit = agent.limit;
      await discard('cancelled', `provider limit: ${truncate(agent.limit?.message ?? '', 120)}`);
    } else if (ctx.stopped.has(agentId)) await discard('cancelled', 'stopped by you');
    else if (ctx.signal.aborted) await discard('cancelled', 'stopped');
    else if (!sub && withdrawal !== null) {
      // Withdrawals don't count, up to a cap, so an agent can't loop on them forever.
      const cap = Math.max(2, Math.ceil(spec.budget.experiments / 5));
      const before = store.experiments(ctx.id).filter((e) => e.status === 'withdrawn').length;
      const reason = truncate(withdrawal as string, 300);
      if (before < cap) await discard('withdrawn', `withdrawn: ${reason}`);
      else await discard('discarded', `withdrawn (counted: too many withdrawals): ${reason}`);
    } else if (!sub) {
      // Its sign-in or its model failed (0.32): no other attempt would get further.
      if (!agent.timedOut && agent.error) outcome.cannotRun = agentCannotRun(agent.error);
      await discard(
        agent.timedOut ? 'timeout' : 'crashed',
        agent.error ??
          (agent.stuck
            ? 'agent stopped responding'
            : agent.timedOut
              ? 'agent ran out of time'
              : 'agent did not submit'),
      );
    } else if (outside.length)
      await discard(
        'rejected',
        `changed files outside the editable scope: ${outside.slice(0, 5).join(', ')}`,
      );
    else if (!sameChecksums(sums, await checksums(lane.path, spec.scope.readOnly)))
      await discard('rejected', 'read-only files changed');
    else if (!changed.length) await discard('discarded', 'no changes');
    else if (ctx.own?.copiedIn(await diff(lane.path, base)))
      await discard('rejected', 'the change held text that is not for the project');
    else {
      board.activity(agentId, 'measuring', 'measuring');
      const {
        m,
        verdict,
        note: recheckNote,
        decision,
      } = await measureCandidate(ctx, sandbox, { experiment: n }, () => incumbentOf(ctx, base));
      await writeFile(join(ctx.dir, `exp-${n}.metric.log`), m.output, { mode: 0o600 });
      // What changed task by task (names only for the owner unless the spec shares them).
      const perTask =
        spec.metric.items && m.ok
          ? itemChanges(
              new Measurements(ctx.board.db).list(ctx.id),
              n,
              base,
              spec.metric.direction,
              spec.metric.showItems === 'agents',
              history.find((e) => e.status === 'kept' && e.commit === base)?.n ?? null,
            )
          : null;
      const withTasks = (note: string | null) => [note, perTask].filter(Boolean).join('; ') || null;
      if (m.unavailable) {
        outcome.infraError = true;
        await discard('cancelled', m.error);
      } else if (!m.ok) await discard(m.timedOut ? 'timeout' : 'crashed', m.error);
      else {
        Object.assign(result, { metric: m.mean, runs: m.runs, delta: verdict.delta, decision });
        const check = verdict.keep && spec.check ? await runCheck(ctx, sandbox) : null;
        const review =
          verdict.keep && !check && ctx.critic
            ? await reviewChange(ctx, base, lane, n, sub.hypothesis, m)
            : null;
        const hold = review && store.get(ctx.id)!.autonomy === 'ask';
        if (review) ctx.emit('research.flag', { n, reason: review, held: Boolean(hold) });
        if (!verdict.keep) await discard('discarded', withTasks(recheckNote));
        else if (check) await discard('discarded', check);
        else if (hold) {
          const patch = await diff(lane.path, base).catch(() => '');
          await discard('discarded', `held for your review: ${review}`);
          ctx.onFlag?.(n, sub.hypothesis, review!, patch);
        } else {
          board.activity(agentId, 'merging into the best result', 'merging');
          const merged = await integrate(ctx, lane, n, base, sub.hypothesis, m, sandbox);
          // Measured again on top of a newer best: that decision settled it.
          if (merged.decision) result.decision = merged.decision;
          if (merged.ok) {
            const passes = spec.kind === 'build' && merged.passed;
            // A Build run's checker reads the change once it makes acceptance pass (0.31).
            let round: OpinionRound | null = null;
            if (passes && store.get(ctx.id)!.checker) {
              board.activity(agentId, 'a second opinion reads the change', 'checking');
              round = await askOpinion(ctx, {
                experiment: n,
                commit: merged.commit!,
                output: merged.output ?? '',
              });
            }
            Object.assign(result, {
              status: 'kept',
              commit: merged.commit,
              metric: merged.metric,
              runs: merged.runs,
              delta: merged.delta,
              // Not the exact "acceptance passes" a Build stops on when the checker disagrees.
              note: withTasks(
                passes
                  ? round?.verdict === 'fail'
                    ? OPINION_DISAGREES
                    : 'acceptance passes'
                  : review
                    ? `flagged by the reviewer: ${review}`
                    : null,
              ),
            });
            ctx.emit('research.kept', {
              n,
              lane: lane.k,
              value: merged.metric,
              previous: merged.previous,
              hypothesis: sub.hypothesis,
            });
            if (round?.verdict === 'fail') ctx.onOpinion?.(n, sub.hypothesis, round);
          } else {
            if (merged.metric !== undefined) result.metric = merged.metric;
            await discard(merged.status ?? 'discarded', merged.note);
          }
        }
      }
    }
  } catch (error) {
    // An agent that could not even start (0.32), as when Pi has no sign-in: not MyPi failing.
    if (asking && !ctx.signal.aborted) outcome.cannotRun = agentCannotRun(errorMessage(error));
    outcome.infraError = !ctx.signal.aborted && !outcome.cannotRun;
    await discard(ctx.signal.aborted ? 'cancelled' : 'crashed', errorMessage(error)).catch(
      () => {},
    );
  } finally {
    ctx.live.delete(agentId);
  }
  outcome.status = (result.status as ExperimentStatus) ?? 'crashed';
  store.finishExperiment(ctx.id, n, {
    ...result,
    status: outcome.status,
    durationMs: Date.now() - started,
  });
  board.finishAgent(agentId, outcome.status, usage);
  const finished = store.experiments(ctx.id).find((e) => e.n === n)!;
  await appendResult(ctx.dir, finished).catch(() => {});
  ctx.emit('research.experiment', {
    n,
    lane: lane.k,
    idea: idea?.id ?? null,
    agent: agentId,
    state: finished.status,
    metric: finished.metric,
    // 0.32: so a line for people can say worse or no real gain, as the attempt's page does.
    delta: finished.delta,
    decision: finished.decision,
    hypothesis: finished.hypothesis,
    note: finished.note,
  });
  return outcome;
}
/** What the metric reported beyond its number: recent notes, and per-item results if the spec allows. */
function metricExtras(ctx: RunContext, history: ExperimentView[]) {
  const { metric } = ctx.spec;
  if (!metric.items && !metric.notes) return {};
  const rows = new Measurements(ctx.board.db).list(ctx.id);
  return {
    metricNotes: metricNotes(rows, 3).map((n) => truncate(n.text, 300)),
    ...(metric.items && metric.showItems === 'agents'
      ? { items: itemTable(rows, ctx.store.get(ctx.id)!, history) }
      : {}),
  };
}
