import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { completeJson, memoryProblem, openDb, type Llm, type LlmUsage } from '@mypi/memory';
import {
  Board,
  createLead,
  createPlanner,
  Ideas,
  Inbox,
  readDirections,
  runAgent,
  runCoordinator,
  TaskStore,
  trackProcessGroups,
  writeFailedReport,
  type AgentOptions,
  type CriticInput,
  type ModelChoice,
  type OpinionAnswer,
  type OpinionInput,
  type Spent,
  type TaskRecord,
} from '@mypi/research';
import { runCliAgent } from '@mypi/harness';
import {
  agentHomes,
  errorMessage,
  ipc,
  isOtherAgent,
  truncate,
  type ExperimentView,
  type FindingView,
} from '@mypi/shared';
import { launcher } from './agents/config.js';
import type { ResolvedContext } from './context.js';
import { wakeDaemon } from './daemon/client.js';
import { hearSession, noteModel, type HeardModel } from './model-health.js';
import { contextDefaultModel, contextLlm, parseModelRef, readSettings } from './models.js';
import { runMemory } from './research-memory.js';
import { COMMAND, VERSION } from './version.js';

const CRITIC_PROMPT = `You review a code change that improved a benchmark in an automated experiment.
Decide whether the improvement is real, or whether it likely games the measurement: special-casing
the benchmark's inputs, caching results between runs, skipping work the metric does not check,
weakening correctness, or changing what is measured. Be fair: most changes are real. Return only JSON:
{"suspicious": true|false, "reason": "one short sentence"}`;
const OPINION_PROMPT = `You give a second opinion on a code change made by other agents. Its acceptance command passes.
Decide whether the change does what the goal asks, not only what the test checks. Look for code that
special-cases the test's inputs or expected outputs, fakes or hard-codes results, skips work the test does
not check, or leaves part of the goal undone. Be fair: a plain change that meets the goal passes. Return only JSON:
{"verdict": "pass"|"fail", "reasons": ["one short sentence each: what is wrong or missing; empty for a pass"]}`;
const REVIEW_PROMPT = `You review the setup of an automated experiment before agents start changing code to
improve a metric. Look for loopholes: ways to raise the number without a real improvement (editable files
that affect measurement, cacheable or input-specific benchmarks, missing correctness checks, leaking test
data, noisy single runs). Be brief and concrete; say nothing if the setup is sound. Return only JSON:
{"items": [{"severity": "high"|"medium"|"low", "text": "one sentence: the risk and the fix"}]}`;
const SYNTHESIS_PROMPT = `You write the conclusion of a research investigation for a developer. From the
question and the cited findings, write a short answer (Markdown, at most 250 words) that cites sources in
parentheses and says what is still unverified. Also list durable facts worth remembering. Return only JSON:
{"synthesis": "...", "lessons": ["3-8 short durable facts with sources"]}`;
const LESSONS_PROMPT = `You review an automated experiment log for a software or research project and extract what is
worth remembering for future work on this project. Return only JSON:
{"lessons":["3-8 short, durable lessons (what helped, what hurt, with numbers)"],
 "next":["3-5 concrete next ideas to try"]}`;

/** An Llm that adds up what its calls spend, also when the answer is not usable. */
function metered(llm: Llm) {
  const usage: LlmUsage = { input: 0, output: 0, cost: 0 };
  const counted: Llm = {
    label: llm.label,
    async complete(system, user, signal) {
      const response = await llm.complete(system, user, signal);
      usage.input += response.usage.input;
      usage.output += response.usage.output;
      usage.cost += response.usage.cost;
      return response;
    },
  };
  return { llm: counted, usage };
}
/** A checker's JSON answer, or a throw so completeJson asks once more. */
export function parseOpinion(raw: unknown): OpinionAnswer {
  const r = raw as { verdict?: unknown; reasons?: unknown };
  if (r.verdict !== 'pass' && r.verdict !== 'fail')
    throw new Error('The checker did not say pass or fail.');
  const reasons = (Array.isArray(r.reasons) ? r.reasons : [])
    .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    .slice(0, 5)
    .map((x) => truncate(x.trim(), 300));
  return {
    verdict: r.verdict,
    reasons: r.verdict === 'fail' && !reasons.length ? ['It gave no reason.'] : reasons,
  };
}
/**
 * Who reads a run's changes (0.31). The per-change critic runs on the checker when the run has
 * one, else on the doers' model, as before. The second opinion runs on the checker. Each call
 * reports what it spent. `llmFor` is `contextLlm`; tests pass a stand-in.
 */
export function reviewers(
  agentDir: string,
  run: { checker: string | null; model: string | null },
  llmFor: typeof contextLlm = contextLlm,
) {
  /** One JSON call on `ref`'s model, its spending reported however it ends. */
  const call = async <T>(
    ref: string | null,
    spent: Spent,
    prompt: string,
    user: string,
    check: (raw: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T | null> => {
    const llm = await llmFor(agentDir, ref);
    if (!llm) return null;
    const meter = metered(llm);
    try {
      return (await completeJson(meter.llm, prompt, user, check, signal)).value;
    } finally {
      spent(meter.usage, llm.label);
    }
  };
  return {
    critic: (input: CriticInput, spent: Spent) =>
      call(
        run.checker ?? run.model,
        spent,
        CRITIC_PROMPT,
        `GOAL: ${input.goal}\nMETRIC: ${input.metric}\nBEFORE → AFTER: ${input.before} → ${input.after}\nHYPOTHESIS: ${input.hypothesis}\nDIFF:\n${input.diff}`,
        (raw) => {
          const r = raw as { suspicious?: unknown; reason?: unknown };
          return r.suspicious === true
            ? truncate(String(r.reason ?? 'possible metric gaming'), 300)
            : null;
        },
      ),
    secondOpinion: async (input: OpinionInput, spent: Spent, signal?: AbortSignal) => {
      const answer = await call(
        run.checker,
        spent,
        OPINION_PROMPT,
        `GOAL: ${input.goal}\nACCEPTANCE COMMAND: ${input.acceptance}\nEND OF ITS OUTPUT:\n${input.output}\nDIFF FROM THE START OF THE RUN:\n${input.diff}`,
        parseOpinion,
        signal,
      );
      if (!answer) throw new Error(`no model answers for ${run.checker ?? 'the checker'} here`);
      return answer;
    },
  };
}
/**
 * The coordinator process for one research run. It runs detached from the daemon and talks to
 * everyone through mypi.sqlite (events, agents, notes, questions).
 */
export async function researchWorker(context: ResolvedContext, taskId: string) {
  const db = openDb(join(context.vault, 'mypi.sqlite'), {
    backups: join(context.dirs.state, 'backups'),
    release: `MyPi ${VERSION}`,
  });
  const store = new TaskStore(db);
  const board = new Board(db);
  const task = store.get(taskId);
  if (!task) throw new Error(`No task ${taskId}`);
  if (!store.claim(taskId, process.pid)) {
    process.stderr.write(`Another coordinator owns ${task.name}; exiting.\n`);
    db.close();
    return;
  }
  const dir = join(context.dirs.research, taskId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  trackProcessGroups(join(dir, 'pgids'));
  const memorySettings = (
    db.prepare("SELECT value FROM meta WHERE key = 'settings'").get() as
      | { value?: string }
      | undefined
  )?.value;
  const settings = memorySettings
    ? (JSON.parse(memorySettings) as {
        researchModel?: string;
        researchLeadModel?: string;
        researchMaxAgents?: number;
        questionMinutes?: number;
      })
    : {};
  // The model chosen for this run (0.23), else the research-model setting.
  const override = task.model ?? settings.researchModel;
  const model = parseModelRef(override) ?? contextDefaultModel(readSettings(context.dirs.agent));
  const emit = (type: string, data: Record<string, unknown>) =>
    board.event(taskId, type, { name: task.name, ...data });
  if (!model) {
    store.update(taskId, {
      state: 'failed',
      error:
        'No model is selected for this context. Start mypi, use /login and /model, then run again.',
      ended: Date.now(),
    });
    emit('research.failed', { error: 'no model' });
    store.release(taskId, process.pid);
    db.close();
    return;
  }
  /**
   * Who runs a model's agents: Pi (the default), or Claude Code or Codex for `claude-code/…` and
   * `codex/…` (0.23). They get the same tools, prompts and limits; MyPi keeps every check.
   */
  const heard: HeardModel = (used, error) => noteModel(db, used, error);
  const runnerFor = ({ provider }: ModelChoice) => ({
    agent: async (o: AgentOptions) => {
      const result = isOtherAgent(provider)
        ? await runCliAgent(provider, o, { launcher: launcher() })
        : await runAgent(o);
      // 0.35: a sign-in or a model that was refused is told where the person looks.
      hearSession(heard, o.model, result);
      return result;
    },
  });
  const llmFor: typeof contextLlm = (agentDir, ref) => contextLlm(agentDir, ref, { heard });
  const leadModel = parseModelRef(settings.researchLeadModel) ?? model;
  const socket = context.dirs.socket;
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  // A newer MyPi may upgrade the memory while this run works. Once this code cannot use it, stop
  // cleanly; the daemon's watchdog restarts the run on the newer release.
  const memoryOptions = {
    backups: join(context.dirs.state, 'backups'),
    release: `MyPi ${VERSION}`,
  };
  const schemaTimer = setInterval(() => {
    const problem = memoryProblem(db, join(context.vault, 'mypi.sqlite'), memoryOptions);
    if (!problem) return;
    process.stderr.write(`Stopping ${task.name}: ${problem}\n`);
    clearInterval(schemaTimer);
    controller.abort();
  }, 60_000);
  schemaTimer.unref();
  // Keep the daemon around for notifications and memory while we run (never replace one).
  const keeper = setInterval(() => void wakeDaemon(context).catch(() => {}), 5 * 60_000);
  const save = async (text: string, type: 'lesson' | 'fact', measured: boolean) =>
    ipc(
      socket,
      '/memory/save',
      {
        text,
        cwd: task.repo,
        kind: 'project',
        type,
        source: `research:${task.id}`,
        ...(measured ? { measured: true } : {}),
      },
      { timeout: 3000 },
    ).catch(() => {});
  // The run's searches are logged for it, and the notes its agents then cite are credited to it
  // (0.33): what they write into the run's record passes through the store.
  const memory = runMemory(task, store, (route, body) =>
    ipc(socket, route, body, { timeout: 3000 }),
  );
  const memorySearch = memory.search;
  const teamPlaybook = async (goal: string, metric: string | null) =>
    (await ipc<{ entries: [] }>(socket, '/team/playbook', { cwd: task.repo, goal, metric }))
      .entries;
  const inbox = new Inbox(db);
  const ideas = new Ideas(db);
  try {
    // 0.35: what its person told the agents of a teammate's request. Without it the work does not go on.
    const directions = task.request
      ? await readDirections(dir).catch(() => {
          throw new Error('MyPi cannot read what you asked of this work any more, so it stopped.');
        })
      : null;
    await runCoordinator(taskId, {
      store,
      board,
      artifacts: context.dirs.research,
      worktrees: context.dirs.worktrees,
      agentDir: context.dirs.agent,
      model,
      ...runnerFor(model),
      // Also the agents' own folders, which hold their sign-ins (HOME is hidden anyway).
      protect: [
        context.vault,
        context.paths.config,
        context.paths.data,
        context.dirs.agent,
        ...Object.values(agentHomes()).map((h) => h.home),
      ],
      signal: controller.signal,
      command: COMMAND,
      maxAgents: settings.researchMaxAgents ?? 6,
      plan: createPlanner({
        store,
        board,
        inbox,
        ideas,
        questionMinutes: settings.questionMinutes ?? 30,
        lead: createLead({
          store,
          board,
          inbox,
          ideas,
          agentDir: context.dirs.agent,
          model: leadModel,
          ...runnerFor(leadModel),
          memorySearch,
          questionMinutes: settings.questionMinutes ?? 30,
        }),
      }),
      memorySearch,
      // A teammate's request recalls the notes its project's team has (requests.ts), and no earlier run.
      ...(directions ? { directions } : { teamPlaybook }),
      teamRules: memory.rules,
      reviewSpec: async (spec) => {
        const llm = await llmFor(context.dirs.agent, override ?? null);
        if (!llm) return [];
        const { value } = await completeJson(
          llm,
          REVIEW_PROMPT,
          `GOAL: ${spec.goal}\nMETRIC: ${spec.metric.command} (${spec.metric.direction}, parse ${spec.metric.parse.kind})\nEDITABLE: ${spec.scope.editable.join(', ')}\nREAD-ONLY: ${spec.scope.readOnly.join(', ')}\nCHECK: ${spec.check ?? 'none'}\nIDEAS: ${truncate(spec.ideas, 800)}`,
          (raw) =>
            (Array.isArray((raw as { items?: unknown }).items)
              ? ((raw as { items: unknown[] }).items as { severity?: string; text?: string }[])
              : []
            )
              .filter((i) => typeof i.text === 'string')
              .slice(0, 5)
              .map((i) => ({
                severity: (['high', 'medium', 'low'].includes(String(i.severity))
                  ? i.severity
                  : 'medium') as 'high' | 'medium' | 'low',
                text: truncate(String(i.text), 300),
                source: 'critic' as const,
              })),
        );
        return value;
      },
      // The critic, on the checker when the run has one (0.31), and the second opinion.
      ...reviewers(
        context.dirs.agent,
        { checker: task.checker ?? null, model: override ?? null },
        llmFor,
      ),
      summarize: async (
        t: TaskRecord,
        experiments: ExperimentView[],
        signal: AbortSignal,
        findings: FindingView[],
      ) => {
        const llm = await llmFor(context.dirs.agent, override ?? null);
        if (!llm) return { lessons: [], next: [] };
        if (t.kind === 'explore') {
          const { value } = await completeJson(
            llm,
            SYNTHESIS_PROMPT,
            `QUESTION: ${t.goal}\nFINDINGS:\n${findings.map((f) => `- ${f.text} (${f.sources.join(', ')})`).join('\n')}\nREPORTS:\n${experiments.map((e) => truncate(e.summary ?? '', 1500)).join('\n---\n')}`,
            (raw) => {
              const r = raw as { synthesis?: unknown; lessons?: unknown };
              const lessons = Array.isArray(r.lessons)
                ? r.lessons.filter((x): x is string => typeof x === 'string').slice(0, 8)
                : [];
              return { synthesis: String(r.synthesis ?? ''), lessons, next: [] as string[] };
            },
            signal,
          );
          return value;
        }
        const log = experiments
          .filter((e) => e.status !== 'cancelled' && e.status !== 'running')
          .map(
            (e) =>
              `#${e.n} ${e.status}${e.metric !== null ? ` ${e.metric}` : ''}: ${truncate(e.hypothesis ?? e.note ?? '', 200)}`,
          )
          .join('\n');
        const { value } = await completeJson(
          llm,
          LESSONS_PROMPT,
          `GOAL: ${t.spec?.goal}\nMETRIC: ${t.metricName} (${t.direction}); baseline ${t.baseline}, best ${t.best}\nEXPERIMENTS:\n${log}`,
          (raw) => {
            const r = raw as { lessons?: unknown; next?: unknown };
            const list = (v: unknown) =>
              Array.isArray(v)
                ? v
                    .filter((x): x is string => typeof x === 'string')
                    .map((x) => truncate(x, 240))
                    .slice(0, 8)
                : [];
            return { lessons: list(r.lessons), next: list(r.next) };
          },
          signal,
        );
        return value;
      },
      // An Improve or Build run's notes are built from its record and marked measured (0.30).
      saveLessons: async (t: TaskRecord, lessons: string[], measured = false) => {
        for (const text of lessons.slice(0, 8))
          await save(`${t.name}: ${text}`, t.kind === 'explore' ? 'fact' : 'lesson', measured);
      },
    });
    // The report as it was written, when the run ended: its lessons and conclusion cite notes too.
    memory.cite(await readFile(join(dir, 'report.md'), 'utf8').catch(() => ''));
  } catch (error) {
    const message = errorMessage(error);
    process.stderr.write(`${error instanceof Error ? (error.stack ?? message) : message}\n`);
    store.update(taskId, { state: 'failed', error: message, ended: Date.now(), agentsBusy: 0 });
    emit('research.failed', {
      error: message,
      resume: `${COMMAND} research resume ${taskId.slice(0, 8)}`,
    });
    await writeFailedReport(dir, store.get(taskId)!, store.experiments(taskId), COMMAND).catch(
      () => {},
    );
  } finally {
    clearInterval(keeper);
    clearInterval(schemaTimer);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    await memory.settled();
    store.release(taskId, process.pid);
    db.close();
  }
}
