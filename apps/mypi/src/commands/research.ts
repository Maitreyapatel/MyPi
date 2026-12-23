import { helpText, requireKnown, unknown } from './registry.js';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  codeAt,
  commitOf,
  currentBranch,
  describeEvent,
  reportForPullRequest,
  repoRoot,
  scheduleText,
  setupPrompt,
  shortSha,
  SPEC_TEMPLATE,
  unitOf,
} from '@mypi/research';
import {
  AGENT_LABEL,
  agentRefLabel,
  askedForBy,
  isOtherAgent,
  ago,
  attemptResult,
  errorMessage,
  ipcStream,
  noteWords,
  providerWaitLine,
  providerWaitWords,
  readableNumber,
  readableNumbers,
  recallLine,
  renderCard,
  runState,
  startToBest,
  truncate,
  UserError,
  waitsForProvider,
  watchState,
  withoutHidden,
  type CardNow,
  type DaemonEvent,
  type ExperimentView,
  type QuestionView,
  type TaskView,
  type WatchView,
} from '@mypi/shared';
import type { Contexts, ResolvedContext } from '../context.js';
import type { EvidenceAnswer } from '../daemon/evidence-route.js';
import { call, ensureDaemon } from '../daemon/client.js';
import { launchPi } from '../launch.js';
import { modelStatus } from '../models.js';
import { emit, flag, out, parseFlags } from '../output.js';
import { researchWorker } from '../research-worker.js';
import { COMMAND } from '../version.js';
import { watchWorker } from '../watch-worker.js';

/** A number as people read it (0.32): "1,436", "±0.207". `--json` keeps every digit. */
const fmt = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : readableNumber(v);
const pct = (t: TaskView) =>
  t.baseline !== null && t.best !== null && t.baseline !== 0
    ? ` (${(((t.best - t.baseline) / Math.abs(t.baseline)) * 100).toFixed(1)}%)`
    : '';
/**
 * "1 of 10 attempts done, 1 kept" (0.32). A kept attempt is measured again before its row ends,
 * so for a while it is kept but not yet done: it counts as done.
 */
export function attemptsDone(t: Pick<TaskView, 'experiments' | 'kept' | 'maxExperiments'>) {
  const done = Math.max(t.experiments, t.kept);
  const of = t.maxExperiments
    ? ` of ${t.maxExperiments} attempts`
    : ` attempt${done === 1 ? '' : 's'}`;
  return `${done}${of} done, ${t.kept} kept`;
}
/**
 * One line for a run, its state in the words people read (running, needs you, done, stopped).
 * A run that failed reads "stopped" too, so with `why` its error follows. A run that waits for its
 * provider (0.32) reads "running", and with `why` says until when.
 */
export function taskLine(t: TaskView, why = false) {
  const state = runState(t);
  const progress =
    t.kind === 'optimize' ? attemptsDone(t) : t.kind === 'explore' ? 'investigation' : t.kind;
  // The start and the best read side by side (0.32): "1.1968 → 1.1966", never "1.2 → 1.2".
  const metric =
    t.best !== null ? ` · ${t.metricName} ${startToBest(t.baseline, t.best)}${pct(t)}` : '';
  const agents = t.agentsBusy ? ` · ${t.agentsBusy} working` : '';
  const questions = t.openQuestions
    ? ` · ${t.openQuestions} question${t.openQuestions > 1 ? 's' : ''}`
    : '';
  const error =
    why && t.state === 'failed' && state.reason
      ? ` · error: ${truncate(state.reason.replace(/\s+/g, ' '), 80)}`
      : why && waitsForProvider(t)
        ? ` · ${providerWaitWords(t.resumeAt!)}`
        : '';
  const asked = why && askedForBy(t) ? ` · ${withoutHidden(askedForBy(t)!)}` : '';
  return `${t.name.padEnd(20)} ${state.label.padEnd(9)} ${progress}${metric}${agents}${questions} · ${ago(t.created)}${asked}${error}`;
}
/** One mark per word of an attempt's result (or its state, while it has none). */
const ICON: Record<string, string> = {
  kept: '✅',
  'no real gain': '↩️ ',
  worse: '👎',
  broke: '💥',
  running: '… ',
  'needs you': '✋',
  stopped: '⏸️ ',
};
/** One line for an attempt: kept, no real gain, worse or broke, for a run in `direction`. */
export function experimentRow(e: ExperimentView, direction: TaskView['direction']) {
  const result = attemptResult(e, direction).label;
  const metric =
    e.metric !== null
      ? `${fmt(e.metric)}${e.delta !== null ? ` (${e.delta > 0 ? '+' : ''}${fmt(e.delta)})` : ''}`
      : '';
  return `  ${ICON[result] ?? ''} #${String(e.n).padEnd(3)} a${e.lane} ${result.padEnd(12)} ${metric.padEnd(20)} ${(e.hypothesis ?? noteWords(e.note ?? '')).slice(0, 90)}`;
}
/** Follow a run's events as lines for people (0.32: its words, and readable numbers). */
async function follow(socket: string, task: Pick<TaskView, 'id' | 'direction'>) {
  const taskId = task.id;
  const controller = new AbortController();
  process.once('SIGINT', () => {
    out('\nStopped watching. The run continues in the background.');
    controller.abort();
  });
  await ipcStream(
    socket,
    '/events',
    (raw) => {
      const e = raw as DaemonEvent;
      if (e.task !== taskId || e.type === 'research.activity') return;
      const line = describeEvent(e.type, e, { people: true, direction: task.direction });
      if (line) out(`${new Date(e.at).toLocaleTimeString()}  ${line}`);
      if (e.type === 'research.done' || e.type === 'research.failed') controller.abort();
    },
    controller.signal,
  ).catch(() => {});
}
function questionLines(questions: QuestionView[]) {
  return questions.map((q) => {
    const options = q.options.length ? `\n      options: ${q.options.join(' | ')}` : '';
    const fallback = q.defaultAnswer ? `\n      default: ${q.defaultAnswer}` : '';
    const minutes = q.deadline ? Math.max(0, Math.round((q.deadline - Date.now()) / 60_000)) : null;
    const due = minutes !== null ? ` · decided in ${minutes} min unless you answer` : '';
    return `  #${q.id} ${q.taskName ?? ''} (${q.askedBy})${due}\n      ${q.text}${options}${fallback}`;
  });
}
/**
 * `research setup` when Pi has no model (0.32): it says so first, with both ways forward. Claude
 * Code and Codex can run a spec, but drafting one runs on Pi.
 */
export const setupWithoutModel = () => [
  `Drafting a spec runs on Pi, which has no model here: run \`${COMMAND}\` and type /login.`,
  `Or write the spec yourself: \`${COMMAND} research init NAME\` writes a template to .mypi/research/NAME.md.`,
];
/** Flags that never take a value (so `run --lead loader` keeps loader as the name). */
/** `claude-code/opus` → `Claude Code · opus`; a Pi model as it is. */
const modelLabel = (ref: string) => {
  const [provider, ...rest] = ref.split('/');
  const model = rest.join('/');
  return isOtherAgent(provider)
    ? `${AGENT_LABEL[provider]}${model && model !== 'default' ? ` · ${model}` : ''}`
    : ref;
};
export const RESEARCH_SWITCHES = [
  'json',
  'follow',
  'fresh',
  'worktree-only',
  'yes',
  'now',
  'default',
  'lead',
  'no-lead',
  'all',
  'private',
  // research watch NAME (0.31)
  'pause',
  'resume',
  'off',
  'fine',
  'investigate',
];
/**
 * A watched value with its unit, or Pass and Fail for a Build's acceptance. Its number never reads
 * the same as a different value read `beside` it (0.32), as on the page.
 */
const watchValue = (w: WatchView, value: number | null, beside: number | null = null) =>
  value === null
    ? '—'
    : w.kind === 'build'
      ? value >= 1
        ? 'passes'
        : 'fails'
      : `${readableNumbers([value, beside])[0]}${unitOf(w.metric) ? ` ${unitOf(w.metric)}` : ''}`;
const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
/** One line for a watch: name, project, branch, schedule, state, values and next time. */
export function watchLine(w: WatchView) {
  // Good and last read side by side, when both are said.
  const both = !!w.lastCommit && w.lastCommit !== w.goodCommit;
  const good = w.goodCommit
    ? `good ${watchValue(w, w.goodValue, both ? w.lastValue : null)} (${shortSha(w.goodCommit)})`
    : 'not measured yet';
  const last = both
    ? ` · last ${watchValue(w, w.lastValue, w.goodValue)} (${shortSha(w.lastCommit)})`
    : '';
  const next = w.state === 'paused' ? '' : ` · next ${w.measuring ? 'now' : when(w.nextAt)}`;
  return `${w.name.padEnd(16)} ${(w.projectName ?? '').padEnd(12)} ${w.branch.padEnd(12)} ${scheduleText(w).padEnd(15)} ${watchState(w).label.padEnd(17)} ${good}${last}${next}`;
}
/**
 * `--checker AGENT|PROVIDER/MODEL`, or `--checker off` (0.31): a run's second opinion, sent as the
 * routes' `checker`. Absent: the checker-model setting decides.
 */
function checkerFlag(flags: ReturnType<typeof parseFlags>) {
  const value = flags.values.get('checker');
  if (value === undefined) return {};
  if (value === true)
    throw new UserError(
      'Name the second opinion: --checker claude-code, codex, pi or provider/model, or off.',
    );
  return { checker: value };
}
/** A run's pull request title: its name, and its numbers when it measured a metric. */
export function pullRequestTitle(
  t: Pick<TaskView, 'name' | 'kind' | 'metricName' | 'baseline' | 'best'>,
) {
  const measured =
    t.kind !== 'build' && t.metricName && t.baseline !== null && t.best !== null
      ? ` (${t.metricName} ${startToBest(t.baseline, t.best)})`
      : '';
  return `research: ${t.name}${measured}`;
}
/** GitHub keeps at most 65 536 characters of a pull request's body. */
const BODY_MAX = 65_000;
/**
 * A run's pull request body (0.33): its evidence card, then its report folded away, without the
 * chart and the names of files that stay on this computer. A report too long to fit is cut.
 */
export function pullRequestBody(card: string | null, report: string, name: string): string {
  const text = reportForPullRequest(report);
  if (!card) return text;
  const fold = (inside: string) =>
    `<details><summary>Full report</summary>\n\n${inside}\n\n</details>\n`;
  const room = BODY_MAX - card.length - fold('').length - 1;
  const more = `\n\nThe report goes on: \`${COMMAND} research report ${name}\` shows all of it.`;
  const fits = text.length <= room ? text : `${text.slice(0, room - more.length - 1)}…${more}`;
  return `${card}\n${fold(fits)}`;
}
/**
 * The run's evidence card for its pull request: judged against the branch as it is pushed, with
 * the team's notes only counted.
 */
async function prCard(context: ResolvedContext, repo: string, t: TaskView) {
  const { evidence } = await call<EvidenceAnswer>(
    context,
    '/evidence/get',
    { cwd: repo, run: t.id },
    60_000,
  );
  if (!evidence) return null;
  const tip = t.branch ? await commitOf(repo, t.branch) : null;
  const now: CardNow =
    tip && evidence.base
      ? { by: 'computer', ...(await codeAt(repo, tip, evidence.base)) }
      : { by: 'record' };
  return renderCard(evidence, { now, title: null, pr: null, notes: 'count' });
}
export async function researchCommand(contexts: Contexts, args: string[]) {
  const [sub = 'status', ...rest] = args;
  const flags = parseFlags(rest, RESEARCH_SWITCHES);
  if (sub === 'help' || sub === '--help') return out(helpText('research'));
  requireKnown('research', sub);
  const context = await contexts.require(flag(flags, 'context'));
  const name = flags.positionals[0];
  const need = (what = 'NAME') => {
    if (!name) throw new UserError(`Usage: ${COMMAND} research ${sub} ${what}`);
    return name;
  };
  switch (sub) {
    case 'worker':
      return researchWorker(context, flag(flags, 'task')!);
    case 'watch-worker':
      return watchWorker(context, flag(flags, 'watch')!);
    case 'watch': {
      const spec = need('NAME [--every 24h | --at 02:00]');
      const repo = flag(flags, 'repo')
        ? await repoRoot(resolve(flag(flags, 'repo')!))
        : await repoRoot(process.cwd());
      const branch = flag(flags, 'branch');
      const chosen = ['now', 'pause', 'resume', 'off', 'fine', 'investigate'].filter((a) =>
        flags.values.has(a),
      );
      if (chosen.length > 1)
        throw new UserError(
          'Use one of --now, --pause, --resume, --off, --fine or --investigate at a time.',
        );
      const action = chosen[0];
      const where = (w: WatchView) => `"${w.name}" on ${w.branch}`;
      const schedule = {
        ...(flag(flags, 'every') ? { every: flag(flags, 'every') } : {}),
        ...(flag(flags, 'at') ? { at: flag(flags, 'at') } : {}),
      };
      if (!action || action === 'pause' || action === 'resume') {
        const { watch, created } = await call<{ watch: WatchView; created: boolean }>(
          context,
          '/research/watch',
          {
            repo,
            name: spec,
            ...(branch ? { branch } : {}),
            ...schedule,
            ...(action ? { state: action === 'pause' ? 'paused' : 'watching' } : {}),
          },
        );
        return emit(flags, { watch, created }, () =>
          watch.state === 'paused'
            ? `Paused the watch of ${where(watch)}. Resume it with \`${COMMAND} research watch ${watch.name} --resume\`.`
            : created
              ? [
                  `Watching ${where(watch)} ${scheduleText(watch)}, on this computer only.`,
                  'It measures for the first time now: a few runs, to learn the noise.',
                  `See it with \`${COMMAND} research watches\`.`,
                ]
              : `Watching ${where(watch)} ${scheduleText(watch)}. Next measurement: ${when(watch.nextAt)}.`,
        );
      }
      // The others act on a watch that exists: this spec's, on the branch named or the current one.
      const { watches } = await call<{ watches: WatchView[] }>(context, '/research/watches', {
        repo,
      });
      const named = watches.filter((w) => w.name === spec && (!branch || w.branch === branch));
      const current = await currentBranch(repo);
      const watch =
        named.length > 1 ? named.find((w) => w.branch === current) : (named[0] ?? undefined);
      if (!watch)
        throw new UserError(
          named.length > 1
            ? `"${spec}" is watched on ${named.map((w) => w.branch).join(', ')}. Name one with --branch.`
            : `No watch of "${spec}" here.`,
          named.length > 1 ? undefined : `Add one: \`${COMMAND} research watch ${spec}\`.`,
        );
      if (action === 'now') {
        const { watch: now } = await call<{ watch: WatchView }>(context, '/research/watch/now', {
          id: watch.id,
        });
        return emit(
          flags,
          now,
          () => `Measuring ${where(now)} now. See \`${COMMAND} research watches\`.`,
        );
      }
      if (action === 'off') {
        const removed = await call(context, '/research/watch/remove', { id: watch.id });
        return emit(
          flags,
          removed,
          () => `Stopped watching ${where(watch)}. Its measurements are gone.`,
        );
      }
      if (action === 'fine') {
        const { watch: fine } = await call<{ watch: WatchView }>(
          context,
          '/research/watch/accept',
          {
            id: watch.id,
          },
        );
        return emit(
          flags,
          fine,
          () =>
            `${where(fine)}: ${shortSha(fine.goodCommit)} is the good commit now, at ${watchValue(fine, fine.goodValue)}.`,
        );
      }
      const result = await call<{ task: TaskView; started: boolean }>(
        context,
        '/research/watch/investigate',
        { id: watch.id },
      );
      return emit(flags, result, () =>
        result.started
          ? `Investigating in the background as "${result.task.name}". See \`${COMMAND} research report ${result.task.name}\` when it is done.`
          : `"${result.task.name}" already looks into it.`,
      );
    }
    case 'watches': {
      const { watches } = await call<{ watches: WatchView[] }>(context, '/research/watches', {});
      return emit(flags, watches, () =>
        watches.length
          ? watches.flatMap((w) => [
              watchLine(w),
              ...(w.state === 'tripped' || w.state === 'failing'
                ? [
                    `  ${w.state === 'failing' ? `Could not measure: ${(w.lastError ?? '').split('\n')[0]}` : w.reason}`,
                  ]
                : []),
            ])
          : `No watches yet. Watch a run's result with \`${COMMAND} research watch NAME\` in its repository.`,
      );
    }
    case 'init': {
      const repo = await repoRoot(process.cwd());
      const file = join(repo, '.mypi', 'research', `${name ?? 'improve'}.md`);
      if (existsSync(file)) throw new UserError(`${file} already exists.`);
      await mkdir(join(repo, '.mypi', 'research'), { recursive: true });
      await writeFile(file, SPEC_TEMPLATE);
      return out(
        `Wrote ${file}. Fill in the metric command, then run \`${COMMAND} research run ${name ?? 'improve'}\`.`,
      );
    }
    case 'setup': {
      await repoRoot(process.cwd());
      const goal = flags.positionals.join(' ').trim();
      // Drafting runs on Pi (0.32): with no model it stopped at "No API key found for openai".
      if (!(await modelStatus(context.dirs.agent)).ok) {
        out(setupWithoutModel().join('\n'));
        process.exitCode = 1;
        return;
      }
      const socket = await ensureDaemon(context);
      process.exitCode = await launchPi(context, socket, [setupPrompt('pi', goal || undefined)]);
      return;
    }
    case 'run':
    case 'start': {
      const agents = flag(flags, 'agents');
      const result = await call<{
        task: TaskView;
        resumed: boolean;
        sandboxed?: boolean;
        resumable?: { id: string };
      }>(context, '/research/start', {
        cwd: process.cwd(),
        ...(name ? { name } : {}),
        fresh: flags.values.has('fresh'),
        worktreeOnly: flags.values.has('worktree-only'),
        private: flags.values.has('private'),
        ...(flag(flags, 'mode') ? { autonomy: flag(flags, 'mode') } : {}),
        ...(agents ? { agents: Number(agents) } : {}),
        // Which agent does the work (0.23): `--with claude-code`, or any model with `--model`.
        ...(flag(flags, 'model') || flag(flags, 'with')
          ? { model: flag(flags, 'model') ?? flag(flags, 'with') }
          : {}),
        ...(flag(flags, 'host') ? { host: flag(flags, 'host') } : {}),
        ...checkerFlag(flags),
        ...(flags.values.has('lead')
          ? { lead: true }
          : flags.values.has('no-lead')
            ? { lead: false }
            : {}),
      });
      const t = result.task;
      emit(flags, result, () => [
        `${result.resumed ? 'Resumed' : 'Started'} "${t.name}" with ${t.agentsTarget} agent${t.agentsTarget > 1 ? 's' : ''}${t.lead ? ' and a lead' : ''}${t.model ? ` (${modelLabel(t.model)})` : ''} ${t.isolation === 'bwrap' ? 'in a sandbox' : 'in git worktrees (no sandbox)'}, mode ${t.autonomy}.`,
        // Its second opinion (0.31); an investigation has none to give.
        ...(t.checker && t.kind !== 'explore'
          ? [`Second opinion: ${agentRefLabel(t.checker)}.`]
          : []),
        // What it reads of your notes, when its result goes to a team (0.35).
        ...[recallLine(t, `To let it read all your notes, start it with --private.`) ?? []].flat(),
        `Watch: \`${COMMAND} research status ${t.name} --follow\` or \`${COMMAND} ui\` · steer: \`${COMMAND} research steer ${t.name} "…"\``,
        ...(result.resumable
          ? [
              `An earlier run of this spec failed. To continue it instead: \`${COMMAND} research resume ${result.resumable.id}\`.`,
            ]
          : []),
      ]);
      if (flags.values.has('follow')) await follow(await ensureDaemon(context), t);
      return;
    }
    case 'status':
    case 'list': {
      if (!name) {
        const { tasks } = await call<{ tasks: TaskView[] }>(context, '/research/list');
        return emit(flags, tasks, () =>
          tasks.length
            ? tasks.map((t) => taskLine(t, true))
            : `No research yet. Start with \`${COMMAND} research setup\` in a repo.`,
        );
      }
      const detail = await call<{
        task: TaskView;
        experiments: ExperimentView[];
        agents: {
          id: string;
          lane: number | null;
          experiment: number | null;
          activity: string | null;
          ended: number | null;
        }[];
      }>(context, '/research/snapshot', { task: name });
      if (!flags.values.has('follow') || flags.json)
        emit(flags, detail, () => [
          taskLine(detail.task),
          ...(askedForBy(detail.task) ? [`  ${withoutHidden(askedForBy(detail.task)!)}`] : []),
          // Waiting for the provider (0.32): until when, and that it goes on by itself.
          ...(waitsForProvider(detail.task)
            ? [`  ${providerWaitLine(detail.task.resumeAt!)}`]
            : detail.task.focus
              ? [`  ${detail.task.focus.headline}`]
              : []),
          ...(detail.task.error ? [`  Error: ${detail.task.error}`] : []),
          ...(detail.task.stopReason
            ? [
                `  ${{ stopped: 'Stopped', finishing: 'Ending' }[detail.task.state as string] ?? 'Ended'}: ${detail.task.stopReason}`,
              ]
            : []),
          ...detail.agents
            .filter((a) => a.ended === null)
            .map(
              (a) =>
                `  agent ${a.lane ?? '?'}${a.experiment ? ` · experiment #${a.experiment}` : ''}: ${a.activity ?? 'starting'}`,
            ),
          ...(detail.experiments.length > 12 && !flags.values.has('all')
            ? [`  … ${detail.experiments.length - 12} earlier experiments (--all shows them)`]
            : []),
          ...(flags.values.has('all') ? detail.experiments : detail.experiments.slice(-12)).map(
            (e) => experimentRow(e, detail.task.direction),
          ),
          ...(detail.task.reportPath ? [`  Report: ${detail.task.reportPath}`] : []),
        ]);
      if (flags.values.has('follow')) await follow(await ensureDaemon(context), detail.task);
      return;
    }
    case 'steer':
    case 'tell': {
      const text = flags.positionals.slice(1).join(' ').trim();
      if (!name || !text)
        throw new UserError(`Usage: ${COMMAND} research steer NAME "note" [--agent N]`);
      const agent = flag(flags, 'agent');
      await call(context, '/research/note', {
        task: name,
        text,
        ...(agent ? { target: `agent:${agent}` } : {}),
      });
      return out(
        agent
          ? `Sent to agent ${agent}. It sees the note after its current step.`
          : 'Sent to the team. Running agents see it after their current step, and new ones start with it.',
      );
    }
    case 'inbox': {
      const { questions } = await call<{ questions: QuestionView[] }>(
        context,
        '/research/questions',
        {
          status: 'open',
          ...(name ? { task: name } : {}),
        },
      );
      return emit(flags, questions, () =>
        questions.length
          ? [
              `${questions.length} question${questions.length > 1 ? 's' : ''} waiting:`,
              ...questionLines(questions),
            ]
          : 'No questions waiting.',
      );
    }
    case 'answer': {
      const id = Number(need('ID "answer"').replace(/^#/, ''));
      if (!Number.isInteger(id) || id <= 0)
        throw new UserError('Give the question number from the inbox, like 12 or #12.');
      const text = flags.positionals.slice(1).join(' ').trim();
      if (!text && !flags.values.has('default'))
        throw new UserError(`Usage: ${COMMAND} research answer ID "answer" (or --default)`);
      await call(context, '/research/answer', {
        question: id,
        ...(text ? { answer: text } : { useDefault: true }),
        via: 'cli',
      });
      return out(`Answered #${id}.`);
    }
    case 'mode': {
      const mode = flags.positionals[1];
      if (!name || !mode) throw new UserError(`Usage: ${COMMAND} research mode NAME ask|auto|full`);
      const { task } = await call<{ task: TaskView }>(context, '/research/mode', {
        task: name,
        autonomy: mode,
      });
      return out(`"${task.name}" is now in ${task.autonomy} mode.`);
    }
    case 'agents': {
      const count = Number(flags.positionals[1]);
      if (!name || !Number.isInteger(count))
        throw new UserError(`Usage: ${COMMAND} research agents NAME N`);
      const { task } = await call<{ task: TaskView }>(context, '/research/agents', {
        task: name,
        count,
      });
      return out(
        `"${task.name}" will use up to ${task.agentsTarget} agents (provider limits permitting).`,
      );
    }
    case 'hosts':
    case 'machines': {
      const [action = 'list', id, target] = flags.positionals;
      if (action === 'add') {
        if (!id || !target)
          throw new UserError(
            `Usage: ${COMMAND} research hosts add NAME user@host [--dir PATH] [--gpus 0,1]`,
          );
        await call(context, '/research/hosts/add', {
          id,
          target,
          ...(flag(flags, 'dir') ? { dir: flag(flags, 'dir') } : {}),
          ...(flag(flags, 'gpus') ? { gpus: flag(flags, 'gpus') } : {}),
        });
        const probe = await call<{ ok: boolean; text: string }>(
          context,
          '/research/hosts/test',
          { id },
          60_000,
        );
        return out(
          `${probe.ok ? 'Added' : 'Added, but it is not ready'} "${id}":\n${probe.text}\nUse it with \`${COMMAND} research run NAME --host ${id}\`.`,
        );
      }
      if (action === 'test') {
        const probe = await call<{ ok: boolean; text: string }>(
          context,
          '/research/hosts/test',
          { id: id ?? '' },
          60_000,
        );
        return out(`${probe.ok ? '✓' : '✗'} ${id}\n${probe.text}`);
      }
      if (action === 'remove') {
        await call(context, '/research/hosts/remove', { id: id ?? '' });
        return out(`Removed "${id}".`);
      }
      const { hosts } = await call<{
        hosts: {
          id: string;
          target: string;
          dir: string;
          gpus: string;
          probe?: { ok: boolean; at: number };
        }[];
      }>(context, '/research/hosts/list');
      return emit(flags, hosts, () =>
        hosts.length
          ? hosts.map(
              (h) =>
                `${h.id.padEnd(12)} ${h.target}  ${h.dir}${h.gpus ? `  gpus ${h.gpus}` : ''}  ${h.probe ? (h.probe.ok ? '✓ ready' : '✗ not ready') : 'not tested'}`,
            )
          : `No machines yet. Add one: \`${COMMAND} research hosts add gpu1 user@host --gpus 0,1\``,
      );
    }
    case 'log': {
      const { text } = await call<{ text: string }>(context, '/research/log', { task: need() });
      return out(text || 'Nothing has happened yet.');
    }
    case 'report': {
      const report = await call<{ path: string | null; text: string | null; dir: string }>(
        context,
        '/research/report',
        { task: need() },
      );
      return emit(flags, report, () =>
        report.text
          ? [report.text, `(${report.path})`]
          : `No report yet; it is written when the run finishes or stops. Logs: ${report.dir}`,
      );
    }
    case 'stop': {
      const now = flags.values.has('now');
      const { task } = await call<{ task: TaskView }>(context, '/research/stop', {
        task: need(),
        now,
      });
      return out(
        now
          ? `Stopping "${task.name}" now. The report is still written; the best result stays on ${task.branch ?? 'its branch'}.`
          : `Stopping "${task.name}". Running agents get 2 minutes to submit; the best result stays on ${task.branch ?? 'its branch'}.`,
      );
    }
    case 'pause': {
      const { task } = await call<{ task: TaskView }>(context, '/research/pause', { task: need() });
      return out(
        `Pausing "${task.name}" after the current step. Continue with \`${COMMAND} research resume ${task.name}\`.`,
      );
    }
    case 'confirm': {
      const pairs = flag(flags, 'pairs');
      const { task } = await call<{ task: TaskView; pairs: number }>(context, '/research/confirm', {
        task: need(),
        ...(pairs ? { pairs: Number(pairs) } : {}),
      });
      return out(
        `Checking "${task.name}" again in the background. The report updates when it is done: \`${COMMAND} research report ${task.name}\`.`,
      );
    }
    case 'resume': {
      const { task } = await call<{ task: TaskView }>(context, '/research/resume', {
        task: need(),
      });
      return out(`Resumed "${task.name}".`);
    }
    case 'remove': {
      const result = await call<{ branch: string | null; tried?: number }>(
        context,
        '/research/remove',
        { task: need() },
      );
      return out(
        [
          result.branch
            ? `Removed. The branch ${result.branch} is still in your repo if you want it.`
            : 'Removed.',
          // 0.30: the record of what was tried stays (an older service does not say).
          result.tried ? 'The record of what was tried stays with the project.' : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    }
    case 'pr': {
      const detail = await call<{ task: TaskView; repo: string }>(context, '/research/get', {
        task: need(),
      });
      const t = detail.task;
      if (!t.kept || !t.branch) throw new UserError(`"${t.name}" has no kept changes to propose.`);
      const report = await call<{ text: string | null }>(context, '/research/report', {
        task: t.id,
      });
      // 0.33: the run's evidence card first, as anyone who can read the pull request may see it.
      const card = await prCard(context, detail.repo, t).catch((error: unknown) => {
        out(`The pull request has no evidence card: ${errorMessage(error)}`);
        return null;
      });
      try {
        execFileSync('git', ['push', '-u', 'origin', t.branch], {
          cwd: detail.repo,
          stdio: 'inherit',
        });
        execFileSync(
          'gh',
          [
            'pr',
            'create',
            '--draft',
            '--head',
            t.branch,
            '--title',
            pullRequestTitle(t),
            '--body',
            pullRequestBody(card, report.text ?? '', t.name),
          ],
          { cwd: detail.repo, stdio: 'inherit' },
        );
      } catch {
        throw new UserError(
          'Could not open the pull request.',
          'Check that `gh` is installed and logged in, and the repo has an origin remote.',
        );
      }
      return;
    }
    case 'ask': {
      const question = flags.positionals.join(' ').trim();
      if (!question) throw new UserError(`Usage: ${COMMAND} research ask "question"`);
      const { task } = await call<{ task: TaskView }>(context, '/research/ask', {
        cwd: process.cwd(),
        question,
        private: flags.values.has('private'),
        ...checkerFlag(flags),
      });
      out(
        `Investigating in the background as "${task.name}". See \`${COMMAND} research report ${task.name}\` when it is done.`,
      );
      const reads = recallLine(task, 'To let it read all your notes, ask with --private.');
      if (reads) out(reads);
      if (flags.values.has('follow')) await follow(await ensureDaemon(context), task);
      return;
    }
    default:
      throw unknown('research', sub);
  }
}
