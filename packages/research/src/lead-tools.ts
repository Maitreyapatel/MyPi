import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { errorMessage, truncate } from '@mypi/shared';
import type { Board } from './board.js';
import { git } from './git.js';
import { experimentDetail } from './history.js';
import type { Ideas } from './ideas.js';
import { questionPolicy, readOnlyOption, readOnlyRefusal, type Inbox } from './inbox.js';
import { fmt } from './lane.js';
import { Playbook } from './playbook.js';
import type { TaskStore } from './store.js';

/** What the lead's tools need, whether called by an autonomous wake or the owner's chat with the lead. */
export interface LeadEnv {
  id: string;
  emit: (type: string, data?: Record<string, unknown>) => void;
  store: TaskStore;
  board: Board;
  inbox: Inbox;
  ideas: Ideas;
  /** 'chat': the owner is talking to the lead, so changes carry the owner's authority. */
  actor: 'lead' | 'chat';
  questionMinutes?: number;
  memorySearch?: (query: string) => Promise<string>;
  onEnd?: (nextCheckMinutes: number) => void;
}
const text = (value: string) => ({
  content: [{ type: 'text' as const, text: value }],
  details: undefined,
});
/** The lead's tools: plan, tell, ask_owner, answer_question, focus, notebook, inspect, finish, end_wake. */
export function leadTools(env: LeadEnv, ended: { done: boolean }): ToolDefinition[] {
  const { id, store, board, inbox, ideas } = env;
  const author = env.actor === 'chat' ? 'owner' : 'lead';
  const chat = env.actor === 'chat';
  const who = chat ? 'you (with the lead)' : 'lead';
  // Owner changes made in a chat with the lead carry owner authority but do not wake the lead again.
  const via = chat ? { owner: true, via: 'chat' } : {};
  const plan = defineTool({
    name: 'plan',
    label: 'Edit the plan',
    description: 'Add, change or close ideas. Agents take queued ideas by priority (1 is highest).',
    parameters: Type.Object({
      ops: Type.Array(
        Type.Object({
          op: Type.Union([Type.Literal('add'), Type.Literal('set'), Type.Literal('close')]),
          id: Type.Optional(Type.Number()),
          title: Type.Optional(Type.String()),
          brief: Type.Optional(Type.String()),
          parent: Type.Optional(Type.Number()),
          priority: Type.Optional(Type.Number({ minimum: 1, maximum: 3 })),
          agents: Type.Optional(Type.Number({ minimum: 1, maximum: 4 })),
          status: Type.Optional(
            Type.Union([Type.Literal('queued'), Type.Literal('paused'), Type.Literal('abandoned')]),
          ),
          outcome: Type.Optional(
            Type.Union([
              Type.Literal('positive'),
              Type.Literal('negative'),
              Type.Literal('abandoned'),
            ]),
          ),
          summary: Type.Optional(Type.String()),
        }),
        { maxItems: 12 },
      ),
    }),
    async execute(_call, params) {
      const results: string[] = [];
      for (const op of params.ops) {
        if (op.op === 'add') {
          const idea = ideas.add({
            task: id,
            title: op.title ?? '',
            brief: op.brief ?? '',
            parent: op.parent ?? null,
            priority: op.priority ?? 2,
            maxAgents: op.agents ?? 1,
            createdBy: author,
          });
          results.push(
            idea
              ? `added #${idea.id}`
              : `skipped “${truncate(op.title ?? '', 40)}” (similar idea exists)`,
          );
          if (idea) {
            if (chat) ideas.markOwner(idea.id);
            env.emit('research.plan', {
              idea: idea.id,
              status: idea.status,
              summary: `${who} added “${idea.title}”`,
              ...via,
            });
          }
          continue;
        }
        const idea = op.id ? ideas.get(op.id) : undefined;
        if (!idea || idea.task !== id) {
          results.push(`no idea #${op.id}`);
          continue;
        }
        if (!chat && ideas.ownerRecent(idea.id)) {
          results.push(`left #${idea.id} alone (the owner changed it in the last day)`);
          continue;
        }
        const closed = ['positive', 'negative', 'abandoned'].includes(idea.status);
        if (
          !chat &&
          op.op === 'set' &&
          closed &&
          op.status === 'queued' &&
          (op.brief ?? '').trim() === idea.brief.trim()
        ) {
          results.push(
            `left #${idea.id} closed: reopen it with a new brief that says what to try differently`,
          );
          continue;
        }
        if (chat) ideas.markOwner(idea.id);
        if (op.op === 'close') {
          ideas.update(idea.id, {
            status: op.outcome ?? 'abandoned',
            summary: truncate(op.summary ?? '', 400),
          });
          env.emit('research.plan', {
            idea: idea.id,
            status: op.outcome,
            summary: `${who} closed “${idea.title}”`,
            ...via,
          });
        } else {
          ideas.update(idea.id, {
            ...(op.status ? { status: op.status } : {}),
            ...(op.priority ? { priority: op.priority } : {}),
            ...(op.brief ? { brief: op.brief.slice(0, 1200) } : {}),
            ...(op.agents ? { maxAgents: op.agents } : {}),
          });
          env.emit('research.plan', {
            idea: idea.id,
            status: op.status ?? idea.status,
            summary: `${who} changed “${idea.title}”`,
            ...via,
          });
        }
        results.push(`${op.op} #${idea.id}`);
      }
      return text(results.join('; ') || 'nothing changed');
    },
  });
  const tell = defineTool({
    name: 'tell',
    label: 'Tell agents',
    description: 'Send a short note to all running agents, the agents on one idea, or one agent.',
    parameters: Type.Object({
      target: Type.String({ description: "'all', 'idea:N' or 'agent:ID'" }),
      text: Type.String(),
    }),
    async execute(_call, params) {
      const target = /^(idea:\d+|agent:[\w-]+)$/.test(params.target) ? params.target : 'all';
      const note = board.addNote({
        task: id,
        target,
        text: params.text.slice(0, 600),
        author,
        sticky: false,
      });
      env.emit('research.note', { id: note.id, target, text: note.text, author, via: env.actor });
      return text('Sent.');
    },
  });
  const ask = defineTool({
    name: 'ask_owner',
    label: 'Ask the owner',
    description:
      "Ask the owner when their answer changes your next step. Always give a default. Every option must fit the spec: an answer cannot make a read-only file editable or widen the spec's scope.",
    parameters: Type.Object({
      question: Type.String(),
      options: Type.Optional(Type.Array(Type.String(), { maxItems: 5 })),
      default: Type.String(),
    }),
    async execute(_call, params) {
      // An option the run cannot carry out is not offered to the owner (0.32).
      const closed = readOnlyOption(
        params.options ?? [],
        store.get(id)?.spec?.scope.readOnly ?? [],
      );
      if (closed) return text(readOnlyRefusal(closed));
      const mode = store.get(id)!.autonomy;
      if (mode === 'full')
        return text(`Full auto: decide yourself (your default: ${params.default}).`);
      const policy = questionPolicy(mode, 'lead', false, env.questionMinutes ?? 30);
      const q = inbox.ask({
        task: id,
        askedBy: 'lead',
        text: params.question,
        options: params.options ?? [],
        defaultAnswer: params.default,
        deadline: policy.deadlineMs ? Date.now() + policy.deadlineMs : null,
      });
      env.emit('research.question', {
        id: q.id,
        text: q.text,
        options: q.options,
        defaultAnswer: q.defaultAnswer,
        askedBy: 'lead',
        notify: policy.notify,
      });
      return text(`Asked as #${q.id}. The answer appears in a later wake; carry on meanwhile.`);
    },
  });
  const answer = defineTool({
    name: 'answer_question',
    label: 'Answer a question',
    description: "Answer an agent's open question (not allowed in Ask mode before its deadline).",
    parameters: Type.Object({ id: Type.Number(), answer: Type.String() }),
    async execute(_call, params) {
      const q = inbox.get(params.id);
      if (!q || q.task !== id || q.status !== 'open') return text(`#${params.id} is not open.`);
      if (q.askedBy === 'lead' && env.actor === 'lead')
        return text('You cannot answer your own question.');
      if (
        env.actor === 'lead' &&
        store.get(id)!.autonomy === 'ask' &&
        (!q.deadline || q.deadline > Date.now())
      )
        return text('Ask mode: the owner answers this one.');
      const done = inbox.answer(q.id, params.answer, author, env.actor);
      env.emit('research.question.closed', {
        id: q.id,
        answer: done.answer,
        answeredBy: author,
        status: 'answered',
      });
      return text(`Answered #${q.id}.`);
    },
  });
  const focus = defineTool({
    name: 'focus',
    label: 'Update focus',
    description:
      'What the owner sees first: where the work is, what you focus on and why, next steps.',
    parameters: Type.Object({
      headline: Type.String(),
      narrative: Type.String(),
      next: Type.Optional(Type.Array(Type.String(), { maxItems: 3 })),
    }),
    async execute(_call, params) {
      const value = {
        headline: truncate(params.headline, 140),
        narrative: truncate(params.narrative, 700),
        next: (params.next ?? []).map((n) => truncate(n, 140)),
        by: 'lead' as const,
        at: Date.now(),
      };
      store.update(id, { focus: value });
      env.emit('research.focus', { focus: value });
      return text('Updated.');
    },
  });
  const notebook = defineTool({
    name: 'notebook',
    label: 'Notebook',
    description: 'Replace your private notebook (kept between wakes; up to 3000 characters).',
    parameters: Type.Object({ text: Type.String() }),
    async execute(_call, params) {
      store.update(id, { notebook: params.text.slice(0, 3000) });
      return text('Saved.');
    },
  });
  const inspect = defineTool({
    name: 'inspect',
    label: 'Inspect',
    // A lead that can search memory is told, once, how to name a note it used (0.33): the run is
    // credited for it. The owner's chat with the lead cannot search, and reads what it read before.
    description: `Read one experiment (its summary and diff), one idea, a file on the best result, or memory.${
      env.memorySearch
        ? ' If a note from memory shapes a decision, name it in your notebook or focus by its [m:ID].'
        : ''
    }`,
    parameters: Type.Object({
      experiment: Type.Optional(Type.Number()),
      idea: Type.Optional(Type.Number()),
      file: Type.Optional(Type.String()),
      memory: Type.Optional(Type.String()),
    }),
    async execute(_call, params) {
      const t = store.get(id)!;
      try {
        if (params.experiment !== undefined) {
          const e = store.experiments(id).find((x) => x.n === params.experiment);
          if (!e) return text('No such experiment.');
          return text(await experimentDetail(t.repo, e));
        }
        if (params.idea !== undefined) {
          const idea = ideas.get(params.idea);
          const tried = store.experiments(id).filter((e) => e.idea === params.idea);
          return text(
            truncate(
              `${JSON.stringify(idea)}\n${tried.map((e) => `#${e.n} ${e.status} ${fmt(e.metric)}: ${e.hypothesis ?? e.note}`).join('\n')}`,
              6000,
            ),
          );
        }
        if (params.file) {
          if (params.file.includes('..')) return text('Use a path inside the repo.');
          return text(truncate(await git(t.repo, 'show', `${t.branch}:${params.file}`), 6000));
        }
        if (params.memory && env.memorySearch)
          return text(truncate(await env.memorySearch(params.memory), 4000));
      } catch (error) {
        return text(errorMessage(error));
      }
      return text('Say what to inspect.');
    },
  });
  const finish = defineTool({
    name: 'finish',
    label: 'Finish the run',
    description: 'End the run when the goal is met or more work is not worth it.',
    parameters: Type.Object({ reason: Type.String() }),
    async execute(_call, params) {
      const mode = store.get(id)!.autonomy;
      if (mode === 'ask') {
        const q = inbox.ask({
          task: id,
          askedBy: 'lead',
          kind: 'finish',
          text: `The lead suggests stopping: ${truncate(params.reason, 300)}. Stop now?`,
          options: ['Stop now', 'Keep going'],
          defaultAnswer: 'Keep going',
        });
        env.emit('research.question', {
          id: q.id,
          text: q.text,
          options: q.options,
          defaultAnswer: q.defaultAnswer,
          askedBy: 'lead',
          notify: true,
        });
        return text(`Asked the owner (#${q.id}).`);
      }
      store.update(id, { stopReason: `the lead finished: ${truncate(params.reason, 200)}` });
      return text('The run finishes after the current experiments, with the end-of-run check.');
    },
  });
  const play = defineTool({
    name: 'playbook',
    label: 'Playbook',
    description:
      'Add to or retire entries in the shared playbook every agent reads (worked, failed, avoid, env, note).',
    parameters: Type.Object({
      ops: Type.Array(
        Type.Object({
          op: Type.Union([Type.Literal('add'), Type.Literal('retire')]),
          section: Type.Optional(
            Type.Union([
              Type.Literal('worked'),
              Type.Literal('failed'),
              Type.Literal('avoid'),
              Type.Literal('env'),
              Type.Literal('note'),
            ]),
          ),
          text: Type.Optional(Type.String()),
          id: Type.Optional(Type.Number()),
        }),
        { maxItems: 8 },
      ),
    }),
    async execute(_call, params) {
      const book = new Playbook(store.db);
      for (const op of params.ops) {
        if (op.op === 'add' && op.text)
          book.add({
            task: id,
            section: op.section ?? 'note',
            text: op.text,
            source: env.actor === 'chat' ? 'owner' : 'lead',
          });
        else if (op.op === 'retire' && op.id) book.retire(op.id);
      }
      env.emit('research.playbook', { op: 'lead', owner: env.actor === 'chat' });
      return text('Playbook updated.');
    },
  });
  const end = defineTool({
    name: 'end_wake',
    label: 'End wake',
    description: 'Finish this wake. Optionally ask to be woken again after some minutes.',
    parameters: Type.Object({
      next_check_minutes: Type.Optional(Type.Number({ minimum: 5, maximum: 240 })),
    }),
    async execute(_call, params) {
      ended.done = true;
      if (params.next_check_minutes) env.onEnd?.(params.next_check_minutes);
      return { ...text('Done.'), terminate: true };
    },
  });
  return [
    play,
    plan,
    tell,
    ask,
    answer,
    focus,
    notebook,
    inspect,
    finish,
    end,
  ] as unknown as ToolDefinition[];
}
