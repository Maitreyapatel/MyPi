import { setTimeout as sleep } from 'node:timers/promises';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { truncate, type IdeaView, type OpinionRound, type QuestionView } from '@mypi/shared';
import type { Board } from './board.js';
import type { Planner } from './coordinator.js';
import { ideasFromSpec, type Ideas } from './ideas.js';
import { Inbox, questionPolicy, readOnlyOption, readOnlyRefusal } from './inbox.js';
import type { Outcome, RunContext, Work } from './lane.js';
import { Playbook } from './playbook.js';
import { failedRounds, OPINION_FIX, OPINION_MAX_FAILS } from './opinion.js';
import { counted, type TaskStore } from './store.js';
import {
  deadEndFor,
  groupTried,
  LEARNED_BUDGET,
  TRIED_SHARE,
  triedResult,
  triedRows,
} from './tried.js';

/** The optional lead agent plugs in here (see lead.ts). */
export interface LeadHooks {
  wake(reason: string, urgent?: boolean): void;
  /** True while the first plan is being made (agents wait for it, briefly). */
  planning?(task: string): boolean;
  tick(run: RunContext): Promise<void>;
  /** Owner questions the lead should settle (Auto deadlines, Full auto). */
  decide?(question: QuestionView): void;
  finish?(run: RunContext): Promise<void>;
}
export interface PlannerOptions {
  store: TaskStore;
  board: Board;
  inbox: Inbox;
  ideas: Ideas;
  /** Minutes before an unanswered question is decided without the owner (Auto mode). */
  questionMinutes?: number;
  /** How long an experiment agent waits for an answer in Ask mode. */
  askWaitMs?: number;
  lead?: LeadHooks;
}
const FAILURES = new Set(['crashed', 'timeout', 'rejected']);
/** A question event: everything a notifier or the UI needs. */
export function questionEvent(q: QuestionView, notify: boolean) {
  return {
    id: q.id,
    text: q.text,
    options: q.options,
    defaultAnswer: q.defaultAnswer,
    askedBy: q.askedBy,
    agent: q.agent,
    blocking: q.blocking,
    deadline: q.deadline,
    notify,
  };
}
/**
 * Chooses what each idle agent works on (ideas from the spec, the agents and the lead), carries
 * owner answers back to agents, and asks the owner when something keeps failing.
 */
export function createPlanner(options: PlannerOptions): Planner {
  const { store, inbox, ideas } = options;
  const minutes = options.questionMinutes ?? 30;
  let seeded = false;
  const sentToLead = new Set<number>();
  const playbook = new Playbook(store.db);
  let supervisedAt = 0;
  let checking = false;
  /**
   * The supervisor: when failures pile up (the last 3, or 5 of the last 10), run the metric once on
   * the best version. If that fails too, the environment is broken: pause and ask. Otherwise the
   * agents are struggling: wake the lead, note what to avoid, and (without a lead) ask the owner.
   */
  const supervise = async (run: RunContext) => {
    const done = store.experiments(run.id).filter(counted);
    const window = done.slice(-10);
    const failed = window.filter((e) => FAILURES.has(e.status));
    const lastThree = done.slice(-3);
    const trigger =
      (lastThree.length === 3 && lastThree.every((e) => FAILURES.has(e.status))) ||
      (failed.length >= 5 && failed.length / window.length >= 0.5);
    if (!trigger || checking || done.length - supervisedAt < 3) return;
    if (
      inbox
        .list({ task: run.id, status: 'open' })
        .some((q) => q.kind === 'streak' || q.kind === 'environment')
    )
      return;
    checking = true;
    supervisedAt = done.length;
    try {
      const canary = run.canary ? await run.canary() : { ok: true, error: null };
      const notes = failed
        .slice(-4)
        .map((e) => `#${e.n} ${e.status}${e.note ? ` (${truncate(e.note, 70)})` : ''}`)
        .join('; ');
      const mode = store.get(run.id)!.autonomy;
      run.emit('research.supervisor', {
        kind: canary.ok ? 'agents' : 'environment',
        failed: failed.length,
        window: window.length,
        notes,
      });
      if (!canary.ok) {
        store.update(run.id, { pauseRequested: true });
        ask(run, {
          askedBy: 'system',
          kind: 'environment',
          text: `Experiments keep failing, and the metric now fails on the best version too (${truncate(canary.error ?? '', 160)}). The run is pausing; fix the environment, then resume.`,
          options: ['Resume', 'Stop the run'],
          defaultAnswer: 'Resume',
          blocking: true,
        });
        playbook.add({
          task: run.id,
          section: 'env',
          text: `The metric failed on the unchanged best version: ${truncate(canary.error ?? 'unknown error', 200)}`,
          source: 'auto',
        });
        return;
      }
      playbook.add({
        task: run.id,
        section: 'avoid',
        text: `Recent failures to learn from: ${notes}`,
        source: 'auto',
        refs: failed.map((e) => e.n),
      });
      options.lead?.wake(
        `${failed.length} of the last ${window.length} experiments failed: ${notes}`,
        true,
      );
      if (mode !== 'full' && !store.get(run.id)!.lead)
        ask(run, {
          askedBy: 'system',
          kind: 'streak',
          text: `${failed.length} of the last ${window.length} experiments failed: ${notes}. Keep going?`,
          options: ['Keep going', 'Stop the run'],
          defaultAnswer: 'Keep going',
          blocking: mode === 'ask',
        });
    } finally {
      checking = false;
    }
  };
  /** A progress digest every few experiments or every 2 hours, built from data (no model call). */
  const digest = (run: RunContext) => {
    const task = store.get(run.id)!;
    const state = task.digestState;
    const done = store.experiments(run.id).filter(counted);
    const every = Math.max(5, 3 * task.agentsTarget);
    const due =
      done.length - (state.n ?? 0) >= every ||
      (done.length > (state.n ?? 0) &&
        Date.now() - (state.at ?? task.started ?? Date.now()) > 2 * 3_600_000);
    if (!due) return;
    const fresh = done.slice(state.n ?? 0);
    const kept = fresh.filter((e) => e.status === 'kept');
    const change =
      task.baseline && task.best !== null
        ? ` (${(((task.best - task.baseline) / Math.abs(task.baseline)) * 100).toFixed(1)}%)`
        : '';
    const text = [
      `${task.name}: ${done.length}/${task.maxExperiments} experiments, ${fresh.length} since the last update, ${kept.length} kept.`,
      task.kind === 'optimize' ? `Best ${task.best}${change}.` : '',
      kept.length
        ? `New wins: ${kept.map((e) => `#${e.n} ${truncate(e.hypothesis ?? '', 60)}`).join('; ')}.`
        : 'No new wins.',
      task.openQuestions
        ? `${task.openQuestions} question${task.openQuestions > 1 ? 's' : ''} waiting for you.`
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    store.update(run.id, { digestState: { n: done.length, at: Date.now() } });
    run.emit('research.digest', { text, experiments: done.length, kept: kept.length });
  };
  const held = new Map<number, { hypothesis: string; patch: string }>();
  /**
   * The second opinion disagreed with experiment #n (0.31): queue fixing what it found, first in
   * line. An idea like it already there goes back to the front of the queue instead.
   */
  const fixWhatItFound = (run: RunContext, n: number, round: OpinionRound) => {
    const reasons = truncate(round.reasons.join(' '), 1500);
    const brief = `${OPINION_FIX}: ${reasons}\nExperiment #${n} makes the acceptance command pass, but a second reader says it misses the goal. Make the change do what the goal asks, not only what the test checks.`;
    const added = ideas.add({
      task: run.id,
      title: truncate(`${OPINION_FIX}: ${reasons}`, 120),
      brief,
      priority: 1,
      createdBy: 'mypi',
    });
    const idea =
      added ??
      ideas
        .list(run.id)
        .filter((i) => i.title.startsWith(OPINION_FIX))
        .at(-1);
    if (!idea) return;
    // Ideas.add keeps 1,200 characters of a brief; this one carries up to 1,500 of reasons.
    ideas.update(idea.id, { brief, ...(added ? {} : { status: 'queued', priority: 1 }) });
    run.emit('research.plan', {
      idea: idea.id,
      status: 'queued',
      summary: `queued “${truncate(idea.title, 80)}” after the second opinion disagreed with #${n}`,
    });
  };
  const seed = (run: RunContext) => {
    if (seeded) return;
    seeded = true;
    // What earlier runs in this project tried reaches each prompt from the record (tried.ts), so
    // nothing is searched for here. Each attempt still gets "Notes from memory" (lane.ts).
    // Teammates' runs in the same project: what failed or should be avoided comes first.
    if (run.teamPlaybook && !playbook.list(run.id).some((p) => p.source === 'team'))
      void run
        .teamPlaybook(run.spec.goal, run.spec.metric?.name ?? null)
        .then((entries) => {
          for (const e of entries)
            playbook.add({ task: run.id, section: e.section, text: e.text, source: 'team' });
        })
        .catch(() => {});
    if (ideas.list(run.id).length) return;
    const fromSpec = ideasFromSpec(run.spec.ideas);
    // A spec's idea that matches a dead end of the project waits, paused and saying why: it is
    // not assigned again, and the owner can still queue it. An investigation reads no record.
    const task = store.get(run.id);
    const findings =
      fromSpec.length && task?.project && task.kind !== 'explore'
        ? groupTried(triedRows(store.db, task.project).filter((r) => r.task !== run.id))
        : [];
    for (const idea of fromSpec) {
      const why = findings.length ? deadEndFor(idea, findings) : null;
      const added = ideas.add({
        task: run.id,
        title: idea.title,
        brief: idea.brief,
        createdBy: 'spec',
        ...(why ? { status: 'paused' as const } : {}),
      });
      if (!added || !why) continue;
      ideas.update(added.id, { summary: why });
      run.emit('research.plan', {
        idea: added.id,
        status: 'paused',
        summary: `paused “${truncate(added.title, 80)}”: ${why}`,
      });
    }
  };
  const ask = (
    run: RunContext,
    q: Omit<Parameters<Inbox['ask']>[0], 'task' | 'deadline'>,
  ): QuestionView => {
    const mode = store.get(run.id)!.autonomy;
    const policy = questionPolicy(mode, q.askedBy, q.blocking ?? false, minutes);
    const question = inbox.ask({
      ...q,
      task: run.id,
      deadline: policy.deadlineMs ? Date.now() + policy.deadlineMs : null,
    });
    run.emit('research.question', questionEvent(question, policy.notify));
    if (policy.immediate && question.defaultAnswer)
      close(run, inbox.answer(question.id, question.defaultAnswer, 'default', 'full auto'));
    return question;
  };
  const close = (run: RunContext, q: QuestionView) =>
    run.emit('research.question.closed', {
      id: q.id,
      answer: q.answer,
      answeredBy: q.answeredBy,
      status: q.status,
    });
  const askTool = (run: RunContext, agent: string, idea: IdeaView | null): ToolDefinition =>
    defineTool({
      name: 'ask_owner',
      label: 'Ask the owner',
      description:
        "Ask the project owner a short question when their answer would change your next step (a preference or a constraint). Give your default answer. Usually you keep working with the default while they decide; their answer reaches you as a note. Every option must fit the spec: an answer cannot make a read-only file editable or widen the spec's scope, so never offer that.",

      parameters: Type.Object({
        question: Type.String({ description: 'One clear question.' }),
        options: Type.Optional(Type.Array(Type.String(), { maxItems: 5 })),
        default: Type.String({ description: 'What you will do if nobody answers.' }),
      }),
      async execute(_id, params, signal) {
        const reply = (text: string) => ({
          content: [{ type: 'text' as const, text }],
          details: undefined,
        });
        // An option the run cannot carry out is not offered to the owner (0.32).
        const closed = readOnlyOption(params.options ?? [], run.spec.scope.readOnly);
        if (closed) return reply(readOnlyRefusal(closed));
        const mode = store.get(run.id)!.autonomy;
        const question = ask(run, {
          agent,
          idea: idea?.id ?? null,
          askedBy: 'worker',
          text: params.question,
          options: params.options ?? [],
          defaultAnswer: params.default,
        });
        if (mode === 'full')
          return reply(
            `Full auto: the owner is not consulted. Go with your default: ${params.default}`,
          );
        if (mode === 'ask') {
          const until = Date.now() + (options.askWaitMs ?? 10 * 60_000);
          while (Date.now() < until && !signal?.aborted) {
            const current = inbox.get(question.id);
            if (current?.status === 'answered') {
              inbox.delivered(question.id);
              return reply(`The owner answered #${question.id}: ${current.answer}`);
            }
            await sleep(1500, undefined, { signal }).catch(() => {});
          }
          return reply(
            `No answer yet to #${question.id}. Continue with your default; a later answer arrives as a note.`,
          );
        }
        return reply(
          `Sent as question #${question.id}. Keep working with your default (“${truncate(params.default, 120)}”). If the owner answers while you work, you get a note.`,
        );
      },
    }) as unknown as ToolDefinition;
  return {
    next(run, busy) {
      seed(run);
      const task = store.get(run.id)!;
      if (checking) return null; // the supervisor is checking the environment
      if (task.autonomy === 'ask' && inbox.holding(run.id).length) return null;
      if (task.lead && options.lead?.planning?.(run.id)) return null;
      const idea = ideas.pick(
        run.id,
        [...busy.values()].map((w) => w.idea?.id ?? null),
      );
      if (idea) ideas.started(idea.id);
      return { idea };
    },
    done(run, work: Work, outcome: Outcome) {
      const experiment = store.experiments(run.id).find((e) => e.n === outcome.n);
      if (work.idea) {
        const gain =
          experiment?.delta === null || experiment?.delta === undefined
            ? null
            : run.spec.metric.direction === 'minimize'
              ? -experiment.delta
              : experiment.delta;
        // Measured, as the record of what was tried counts it: a no-gain attempt's note is the
        // keep rule's comparison. Only a change that gained but did not apply on a newer best
        // goes back to the queue, to be redone there.
        const after = ideas.record(work.idea.id, outcome.status, gain, {
          measured: experiment ? triedResult(experiment) === 'discarded' : false,
          othersRunning: run.board
            .agents(run.id)
            .some(
              (a) =>
                a.ended === null &&
                a.role === 'experiment' &&
                a.idea === work.idea!.id &&
                a.experiment !== outcome.n,
            ),
        });
        if (after && after.status !== work.idea.status && after.status !== 'queued')
          run.emit('research.plan', {
            idea: after.id,
            status: after.status,
            summary: `idea “${after.title}” → ${after.status}`,
          });
      }
      if (outcome.status === 'withdrawn') {
        const why = truncate((experiment?.note ?? '').replace(/^withdrawn: /, ''), 300);
        if (work.idea) {
          ideas.update(work.idea.id, { status: 'paused', summary: `withdrawn: ${why}` });
          run.emit('research.plan', {
            idea: work.idea.id,
            status: 'paused',
            summary: `idea “${work.idea.title}” paused: an agent withdrew (${truncate(why, 120)})`,
          });
        }
        options.lead?.wake(`experiment #${outcome.n} was withdrawn: ${truncate(why, 160)}`);
      }
      // Agents' follow-up ideas: queued directly without a lead, proposed for the lead to sort.
      for (const title of outcome.nextIdeas) {
        const added = ideas.add({
          task: run.id,
          title,
          parent: work.idea?.id ?? null,
          priority: 3,
          status: options.lead ? 'proposed' : 'queued',
          createdBy: `agent:${experiment?.agent ?? '?'}`,
        });
        if (added)
          run.emit('research.plan', {
            idea: added.id,
            status: added.status,
            summary: `new idea “${added.title}”`,
          });
      }
      // A change that helped but collided with a newer kept change is worth redoing on top of it:
      // its idea goes back to the front of the queue (or a new idea is made for a free choice).
      if (experiment?.hypothesis && experiment.note?.startsWith('did not apply on top of')) {
        const why = `Experiment #${experiment.n} (${truncate(experiment.hypothesis, 120)}) measured ${experiment.metric} but conflicted with a newer kept change; redo it on the current code.`;
        const idea = work.idea ? ideas.get(work.idea.id) : undefined;
        if (idea && idea.status !== 'positive') {
          ideas.update(idea.id, {
            status: 'queued',
            priority: 1,
            brief: truncate(`${why}\n${idea.brief}`, 1200),
          });
          run.emit('research.plan', {
            idea: idea.id,
            status: 'queued',
            summary: `requeued “${idea.title}” to redo #${experiment.n}`,
          });
        } else if (!idea) {
          const redo = ideas.add({
            task: run.id,
            title: `Redo on the new best: ${truncate(experiment.hypothesis, 90)}`,
            brief: why,
            priority: 1,
            createdBy: 'mypi',
          });
          if (redo)
            run.emit('research.plan', {
              idea: redo.id,
              status: redo.status,
              summary: `requeued “${redo.title}”`,
            });
        }
      }
      if (outcome.status === 'kept') options.lead?.wake(`experiment #${outcome.n} was kept`);
      if (experiment) playbook.learn(run.id, experiment);
      void supervise(run);
    },
    async tick(run) {
      seed(run);
      digest(run);
      // With a lead, a question past its deadline goes to the lead first; the default applies
      // 15 minutes later if the lead has not answered.
      const leadOn = Boolean(options.lead && store.get(run.id)!.lead);
      if (leadOn)
        for (const q of inbox.list({ task: run.id, status: 'open' }))
          if (q.deadline && q.deadline <= Date.now() && !sentToLead.has(q.id)) {
            sentToLead.add(q.id);
            options.lead!.decide?.(q);
          }
      for (const q of inbox.expireDue(run.id, Date.now() - (leadOn ? 15 * 60_000 : 0))) {
        close(run, q);
        if (q.answeredBy === 'default')
          options.lead?.wake(`question #${q.id} was decided by its default`);
      }
      for (const q of inbox.undelivered(run.id)) {
        if (q.kind === 'streak' && /^stop/i.test(q.answer ?? ''))
          store.update(run.id, { stopRequested: true });
        if (q.kind === 'flag' && /^apply/i.test(q.answer ?? '')) {
          const n = Number(/#(\d+)/.exec(q.text)?.[1]);
          const change = held.get(n);
          const idea = ideas.add({
            task: run.id,
            title: `Re-apply experiment #${n} (you approved it)`,
            brief: `${change?.hypothesis ?? ''}\nThe owner approved this change. Apply the same edit to the current code:\n${truncate(change?.patch ?? '', 3000)}`,
            priority: 1,
            createdBy: 'owner',
          });
          if (idea)
            run.emit('research.plan', {
              idea: idea.id,
              status: idea.status,
              summary: `requeued #${n} after your approval`,
            });
        }
        // The second opinion's question (0.31): keep the change as it is, or keep working on it.
        if (q.kind === 'opinion') {
          const n = Number(/#(\d+)/.exec(q.text)?.[1]);
          const task = store.get(run.id)!;
          const round = [...(task.opinion ?? [])]
            .reverse()
            .find((r) => r.experiment === n && r.verdict === 'fail');
          if (/^keep it/i.test(q.answer ?? '')) {
            store.addOpinion(run.id, {
              at: Date.now(),
              experiment: n,
              commit: round?.commit ?? task.bestCommit,
              verdict: 'kept',
              reasons: round?.reasons ?? [],
              model: round?.model ?? null,
            });
            run.emit('research.opinion', { n, verdict: 'kept', reasons: round?.reasons ?? [] });
          } else if (round) fixWhatItFound(run, n, round);
        }
        const handle = q.agent ? run.live.get(q.agent) : undefined;
        if (handle) handle.steer(`[Owner answer to #${q.id}] ${q.answer}`);
        if (q.answeredBy === 'owner') options.lead?.wake(`the owner answered #${q.id}`, true);
        inbox.delivered(q.id);
      }
      await options.lead?.tick(run);
    },
    flagged(run, n, hypothesis, reason, patch) {
      ask(run, {
        askedBy: 'system',
        kind: 'flag',
        text: `Experiment #${n} (${truncate(hypothesis, 120)}) improved the metric, but the reviewer suspects it games the measurement: ${truncate(reason, 300)}. Apply it anyway?`,
        options: ['Apply it', 'Drop it'],
        defaultAnswer: 'Drop it',
      });
      held.set(n, { hypothesis, patch });
    },
    disagreed(run, n, hypothesis, round) {
      const task = store.get(run.id)!;
      // A third disagreement ends the run (budgetReason): nothing to ask, nothing to fix.
      if (failedRounds(task).length >= OPINION_MAX_FAILS) return;
      if (task.autonomy !== 'ask') return fixWhatItFound(run, n, round);
      // In Ask mode the run waits for your word: keep the change as it is, or keep working.
      ask(run, {
        askedBy: 'system',
        kind: 'opinion',
        text: `The second opinion says this misses the goal. Experiment #${n} (${truncate(hypothesis, 120)}) makes acceptance pass, but: ${truncate(round.reasons.join(' '), 900)}`,
        options: ['Keep working', 'Keep it'],
        defaultAnswer: 'Keep working',
        blocking: true,
      });
    },
    prompt(run, _agent, idea) {
      const notes = idea
        ? options.board
            .notes(run.id, 50)
            .filter((n) => n.target === `idea:${idea.id}` && !n.retired)
            .map((n) => `- (${n.author}) ${n.text}`)
        : [];
      // An experiment's prompt gives "What was tried here" its share; an investigation's has none.
      const budget =
        run.spec.kind === 'explore'
          ? LEARNED_BUDGET.agent
          : LEARNED_BUDGET.agent - TRIED_SHARE.agent;
      return [
        playbook.prompt(run.id, budget),
        answersSection(inbox.answered(run.id, 8)),
        notes.length
          ? `# Notes on this idea
${notes.join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    },
    tools(run, agent, idea) {
      return [askTool(run, agent, idea)];
    },
    async finish(run) {
      inbox.cancelOpen(run.id);
      await options.lead?.finish?.(run);
    },
  };
}
/** The prompt section with the owner's recent answers. */
export function answersSection(answers: QuestionView[]): string {
  if (!answers.length) return '';
  return `# Owner answers (from this run)\n${answers
    .map(
      (q) =>
        `- Q #${q.id}: ${truncate(q.text, 160)}\n  A (${q.answeredBy}): ${truncate(q.answer ?? '', 200)}`,
    )
    .join('\n')}`;
}
