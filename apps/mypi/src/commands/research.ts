import { helpText, requireKnown, unknown } from './registry.js';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describeEvent, repoRoot, setupPrompt, SPEC_TEMPLATE } from '@mypi/research';
import {
  AGENT_LABEL,
  isOtherAgent,
  ago,
  attemptResult,
  ipcStream,
  runState,
  truncate,
  UserError,
  type DaemonEvent,
  type ExperimentView,
  type QuestionView,
  type TaskView,
} from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call, ensureDaemon } from '../daemon/client.js';
import { launchPi } from '../launch.js';
import { emit, flag, out, parseFlags } from '../output.js';
import { researchWorker } from '../research-worker.js';
import { COMMAND } from '../version.js';

const fmt = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : Number(v.toPrecision(6)).toString();
const pct = (t: TaskView) =>
  t.baseline !== null && t.best !== null && t.baseline !== 0
    ? ` (${(((t.best - t.baseline) / Math.abs(t.baseline)) * 100).toFixed(1)}%)`
    : '';
/**
 * One line for a run, its state in the words people read (running, needs you, done, stopped).
 * A run that failed reads "stopped" too, so with `why` its error follows.
 */
export function taskLine(t: TaskView, why = false) {
  const state = runState(t);
  const progress =
    t.kind === 'optimize'
      ? `${t.experiments}/${t.maxExperiments ?? '?'} experiments, ${t.kept} kept`
      : t.kind === 'explore'
        ? 'investigation'
        : t.kind;
  const metric =
    t.best !== null ? ` · ${t.metricName} ${fmt(t.baseline)} → ${fmt(t.best)}${pct(t)}` : '';
  const agents = t.agentsBusy ? ` · ${t.agentsBusy} working` : '';
  const questions = t.openQuestions
    ? ` · ${t.openQuestions} question${t.openQuestions > 1 ? 's' : ''}`
    : '';
  const error =
    why && t.state === 'failed' && state.reason
      ? ` · error: ${truncate(state.reason.replace(/\s+/g, ' '), 80)}`
      : '';
  return `${t.name.padEnd(20)} ${state.label.padEnd(9)} ${progress}${metric}${agents}${questions} · ${ago(t.created)}${error}`;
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
  return `  ${ICON[result] ?? ''} #${String(e.n).padEnd(3)} a${e.lane} ${result.padEnd(12)} ${metric.padEnd(20)} ${(e.hypothesis ?? e.note ?? '').slice(0, 90)}`;
}
async function follow(socket: string, taskId: string) {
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
      const line = describeEvent(e.type, e);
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
];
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
        ...(flags.values.has('lead')
          ? { lead: true }
          : flags.values.has('no-lead')
            ? { lead: false }
            : {}),
      });
      const t = result.task;
      emit(flags, result, () => [
        `${result.resumed ? 'Resumed' : 'Started'} "${t.name}" with ${t.agentsTarget} agent${t.agentsTarget > 1 ? 's' : ''}${t.lead ? ' and a lead' : ''}${t.model ? ` (${modelLabel(t.model)})` : ''} ${t.isolation === 'bwrap' ? 'in a sandbox' : 'in git worktrees (no sandbox)'}, mode ${t.autonomy}.`,
        `Watch: \`${COMMAND} research status ${t.name} --follow\` or \`${COMMAND} ui\` · steer: \`${COMMAND} research steer ${t.name} "…"\``,
        ...(result.resumable
          ? [
              `An earlier run of this spec failed. To continue it instead: \`${COMMAND} research resume ${result.resumable.id}\`.`,
            ]
          : []),
      ]);
      if (flags.values.has('follow')) await follow(await ensureDaemon(context), t.id);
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
          ...(detail.task.focus ? [`  ${detail.task.focus.headline}`] : []),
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
      if (flags.values.has('follow')) await follow(await ensureDaemon(context), detail.task.id);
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
            `research: ${t.name} (${t.metricName} ${fmt(t.baseline)} → ${fmt(t.best)})`,
            '--body',
            report.text ?? '',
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
      });
      out(
        `Investigating in the background as "${task.name}". See \`${COMMAND} research report ${task.name}\` when it is done.`,
      );
      if (flags.values.has('follow')) await follow(await ensureDaemon(context), task.id);
      return;
    }
    default:
      throw unknown('research', sub);
  }
}
