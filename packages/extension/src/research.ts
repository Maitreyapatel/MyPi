import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  ACTIVE_STATES,
  errorMessage,
  type DaemonEvent,
  type QuestionView,
  type TaskView,
} from '@mypi/shared';
import type { Daemon } from './client.js';

const fmt = (v: unknown) => (typeof v === 'number' ? Number(v.toPrecision(5)).toString() : '—');
export function researchStatus(t: TaskView): string {
  const questions = t.openQuestions
    ? ` · ${t.openQuestions} question${t.openQuestions > 1 ? 's' : ''}`
    : '';
  if (t.kind !== 'optimize') return `research: ${t.name} ${t.state}${questions}`;
  const change =
    t.baseline && t.best !== null
      ? ` (${(((t.best - t.baseline) / Math.abs(t.baseline)) * 100).toFixed(1)}%)`
      : '';
  const agents = t.agentsBusy > 1 ? ` · ${t.agentsBusy} agents` : '';
  return `research: ${t.name} exp ${t.experiments}/${t.maxExperiments ?? '?'}${agents}${t.best !== null ? ` · best ${fmt(t.best)}${change}` : ''}${questions}`;
}
const text = (value: string) => ({
  content: [{ type: 'text' as const, text: value }],
  details: undefined,
});

/** /research in chat, research tools for the agent, and live status/notifications. */
export function registerResearch(
  pi: ExtensionAPI,
  daemon: Daemon,
  getCwd: () => string,
  setStatus: (text?: string) => void,
) {
  const list = () => daemon.call<{ tasks: TaskView[] }>('/research/list', {});
  const refresh = async () => {
    try {
      const running = (await list()).tasks.find(
        (t) => ACTIVE_STATES.includes(t.state) || t.state === 'paused',
      );
      setStatus(running ? researchStatus(running) : undefined);
    } catch {
      setStatus(undefined);
    }
  };
  // Open TUI question dialogs close when the question is answered anywhere else.
  const dialogs = new Map<number, AbortController>();
  let ui: ExtensionContext['ui'] | undefined;
  pi.on('session_start', (_event, ctx) => {
    ui = ctx.hasUI ? ctx.ui : undefined;
    void refresh();
  });
  pi.events.on('mypi:daemon-event', (raw) => {
    const event = raw as DaemonEvent;
    if (event.type === 'research.question' && event.notify && ui) {
      ui.notify(
        `${String(event.name)} asks: ${String(event.text)} · answer with /research inbox`,
        'warning',
      );
      ui.setWidget('mypi-question', [
        `❓ ${String(event.name)}: ${String(event.text).slice(0, 160)} · /research inbox`,
      ]);
    }
    if (event.type === 'research.question.closed') {
      dialogs.get(Number(event.id))?.abort();
      ui?.setWidget('mypi-question', undefined);
    }
    if (event.type.startsWith('research.') && event.type !== 'research.activity') void refresh();
  });
  /** Walk through open questions with select/input; any answer elsewhere closes the dialog. */
  const answerQuestions = async (ctx: ExtensionCommandContext, task?: string) => {
    const { questions } = await daemon.call<{ questions: QuestionView[] }>('/research/questions', {
      status: 'open',
      ...(task ? { task } : {}),
    });
    if (!questions.length) return ctx.ui.notify('No questions waiting.', 'info');
    for (const q of questions.reverse()) {
      const controller = new AbortController();
      dialogs.set(q.id, controller);
      const TYPE = 'Type an answer…';
      const DEFAULT = q.defaultAnswer ? `Use the default: ${q.defaultAnswer}` : undefined;
      const choice = await ctx.ui.select(
        `${q.taskName ?? 'research'} #${q.id}: ${q.text}`,
        [...q.options, TYPE, ...(DEFAULT ? [DEFAULT] : []), 'Skip'],
        { signal: controller.signal },
      );
      let answer: string | undefined =
        choice === TYPE
          ? await ctx.ui.input(`Answer #${q.id}`, q.defaultAnswer ?? '', {
              signal: controller.signal,
            })
          : choice === DEFAULT
            ? (q.defaultAnswer ?? undefined)
            : choice === 'Skip'
              ? undefined
              : choice;
      dialogs.delete(q.id);
      if (controller.signal.aborted) answer = undefined;
      if (!answer?.trim()) continue;
      try {
        await daemon.call('/research/answer', { question: q.id, answer, via: 'tui' });
        ctx.ui.notify(`Answered #${q.id}.`, 'info');
      } catch (error) {
        ctx.ui.notify(errorMessage(error), 'warning');
      }
    }
  };
  pi.registerCommand('research', {
    description:
      'Research: status, setup, run, steer NAME note, inbox, answer ID text, mode NAME ask|auto|full, agents NAME N, pause, resume, stop, report',
    handler: async (args, ctx) => {
      const [sub = 'status', ...rest] = args.trim().split(/\s+/);
      const name = rest[0];
      try {
        if (sub === 'setup') {
          const { prompt } = await daemon.call<{ prompt: string }>('/research/setup-prompt', {
            ...(rest.length ? { goal: rest.join(' ') } : {}),
          });
          pi.sendUserMessage(prompt);
          return;
        }
        if (sub === 'inbox' || sub === 'questions') return void (await answerQuestions(ctx, name));
        if (sub === 'run' || sub === 'start') {
          const result = await daemon.call<{ task: TaskView; resumed: boolean }>(
            '/research/start',
            { cwd: getCwd(), ...(name ? { name } : {}) },
          );
          ctx.ui.notify(
            `${result.resumed ? 'Resumed' : 'Started'} research "${result.task.name}". Progress shows in the status bar.`,
            'info',
          );
        } else if (sub === 'stop') {
          const { task } = await daemon.call<{ task: TaskView }>('/research/stop', {
            task: name ?? '',
          });
          ctx.ui.notify(
            `Stopping "${task.name}". The best result stays on ${task.branch ?? 'its branch'}.`,
            'info',
          );
        } else if (sub === 'steer' || sub === 'tell') {
          const note = rest.slice(1).join(' ').trim();
          if (!name || !note) throw new Error('Usage: /research steer NAME your note');
          await daemon.call('/research/note', { task: name, text: note });
          ctx.ui.notify(
            `Sent to the "${name}" team. Agents see it after their current step.`,
            'info',
          );
        } else if (sub === 'mode') {
          const mode = rest[1];
          if (!name || !mode) throw new Error('Usage: /research mode NAME ask|auto|full');
          const { task } = await daemon.call<{ task: TaskView }>('/research/mode', {
            task: name,
            autonomy: mode,
          });
          ctx.ui.notify(`"${task.name}" is now in ${task.autonomy} mode.`, 'info');
        } else if (sub === 'agents') {
          const count = Number(rest[1]);
          if (!name || !Number.isInteger(count)) throw new Error('Usage: /research agents NAME N');
          const { task } = await daemon.call<{ task: TaskView }>('/research/agents', {
            task: name,
            count,
          });
          ctx.ui.notify(`"${task.name}" will use up to ${task.agentsTarget} agents.`, 'info');
        } else if (sub === 'pause' || sub === 'resume') {
          if (!name) throw new Error(`Usage: /research ${sub} NAME`);
          const { task } = await daemon.call<{ task: TaskView }>(`/research/${sub}`, {
            task: name,
          });
          ctx.ui.notify(
            `"${task.name}" is ${sub === 'pause' ? 'pausing' : 'running again'}.`,
            'info',
          );
        } else if (sub === 'answer') {
          const id = Number(String(name ?? '').replace(/^#/, ''));
          const text = rest.slice(1).join(' ').trim();
          if (!Number.isInteger(id) || !text)
            throw new Error('Usage: /research answer ID your answer');
          await daemon.call('/research/answer', { question: id, answer: text, via: 'pi' });
          ctx.ui.notify(`Answered #${id}.`, 'info');
        } else if (sub === 'report') {
          const report = await daemon.call<{ text: string | null; path: string | null }>(
            '/research/report',
            { task: name ?? '' },
          );
          ctx.ui.notify(
            report.text ? `${report.text.slice(0, 3000)}\n\n(${report.path})` : 'No report yet.',
            'info',
          );
        } else {
          const { tasks } = await list();
          ctx.ui.notify(
            tasks.length
              ? tasks
                  .slice(0, 8)
                  .map((t) => `${researchStatus(t)} · ${t.state}`)
                  .join('\n')
              : 'No research yet. Try /research setup in a repo.',
            'info',
          );
        }
      } catch (error) {
        ctx.ui.notify(errorMessage(error), 'error');
      }
      void refresh();
    },
  });
  pi.registerTool({
    name: 'research_run',
    label: 'Start research loop',
    description:
      'Start (or resume) the MyPi research loop for a spec in .mypi/research/NAME.md. Only call after the user agreed to start. It runs in the background.',
    parameters: Type.Object({
      name: Type.String({ description: 'Spec name (file name without .md).' }),
      start_anyway: Type.Optional(
        Type.Boolean({
          description: 'Start although the check in a copy failed. Only when the user says so.',
        }),
      ),
    }),
    async execute(_id, params) {
      // First check the spec in a copy of the repository, the way the run will.
      let checked = '';
      if (!params.start_anyway) {
        const check = await daemon.call<{
          ok: boolean;
          line: string;
          problems: string[];
          notes: string[];
        }>('/research/check', { cwd: getCwd(), name: params.name }, { timeout: 20 * 60_000 });
        if (!check.ok)
          return text(
            `Not started. MyPi checked the spec in a copy of the repository, the way the run will, and it failed:\n${check.problems.join('\n\n')}\nFix it (commit files the run needs) and try again.`,
          );
        checked = ` ${check.line}${check.notes.length ? `\nNotes:\n${check.notes.join('\n')}` : ''}`;
      }
      const result = await daemon.call<{ task: TaskView; resumed: boolean; sandboxed?: boolean }>(
        '/research/start',
        { cwd: getCwd(), name: params.name, via: 'pi' },
      );
      void refresh();
      return text(
        `${result.resumed ? 'Resumed' : 'Started'} "${result.task.name}" (${result.task.isolation === 'bwrap' ? 'sandboxed' : 'git worktree only'}). The user can follow it with /research or \`mypi research status ${result.task.name}\`.${checked}`,
      );
    },
  });
  pi.registerTool({
    name: 'research_status',
    label: 'Research status',
    description:
      'Show MyPi research loops and their results (best metric, experiments, report path).',
    parameters: Type.Object({ name: Type.Optional(Type.String()) }),
    async execute(_id, params) {
      if (params.name) {
        const detail = await daemon.call<{
          task: TaskView;
          experiments: {
            n: number;
            status: string;
            metric: number | null;
            hypothesis: string | null;
          }[];
        }>('/research/get', { task: params.name });
        return text(
          [
            researchStatus(detail.task),
            `state ${detail.task.state}${detail.task.reportPath ? `, report ${detail.task.reportPath}` : ''}`,
            ...detail.experiments.map(
              (e) => `#${e.n} ${e.status} ${fmt(e.metric)} ${e.hypothesis ?? ''}`,
            ),
          ].join('\n'),
        );
      }
      const { tasks } = await list();
      return text(
        tasks.length
          ? tasks.map((t) => `${researchStatus(t)} · ${t.state}`).join('\n')
          : 'No research tasks.',
      );
    },
  });
}
