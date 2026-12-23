import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { normalize, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  addDetachedWorktree,
  Board,
  checkCopy,
  describeProblem,
  describeEvent,
  experimentTools,
  git,
  Ideas,
  Inbox,
  leadTools,
  lintSpec,
  parseSpec,
  removeWorktree,
  TaskStore,
  type Isolation,
  setupPrompt,
} from '@mypi/research';
import { errorMessage, truncate, type ChatView, promptFile } from '@mypi/shared';
import { toolText, type TurnEnv } from './tools-memory.js';

const prompt = (name: string) => promptFile(import.meta.url, name);
/** What a chat scope adds: instructions, tools, per-turn context and turn hooks. */
export interface ScopeExtras {
  system?: string;
  /** The session's working directory (setup chats work in a scratch copy of the repo). */
  cwd?: string;
  tools?: ToolDefinition[];
  context?: () => Promise<string> | string;
  turnStart?: () => void;
  turnEnd?: (owner: string, reply: string) => void;
  close?: () => Promise<void> | void;
  /** Longer turns for work-heavy chats (setting up a run runs tests and writes scripts). */
  limits?: { turnMs: number; maxTools: number };
}
export interface ScopeDeps {
  db: DatabaseSync;
  worktrees: string;
  isolation: () => Isolation;
  protect: string[];
  /** Remember how far a run chat has read the run's events. */
  seen: (chat: string, seq?: number) => number;
}
const LEAD_TOOLS = new Set(['plan', 'tell', 'answer_question', 'focus', 'inspect', 'playbook']);
/** "Talk to the lead": the lead's own tools with owner authority, plus what changed since last time. */
function runScope(deps: ScopeDeps, chat: ChatView): ScopeExtras | undefined {
  const store = new TaskStore(deps.db);
  const task = chat.ref ? store.get(chat.ref) : undefined;
  if (!task) return undefined;
  const board = new Board(deps.db);
  const emit = (type: string, data: Record<string, unknown> = {}) =>
    board.event(task.id, type, { name: task.name, ...data });
  let wake = false;
  const wakeTool = defineTool({
    name: 'wake_lead',
    label: 'Re-plan',
    description:
      'Ask your next autonomous wake to re-plan with the full digest (for a bigger rethink).',
    parameters: Type.Object({ why: Type.String() }),
    async execute(_call, p) {
      wake = true;
      return toolText(`Your next wake will re-plan: ${truncate(p.why, 200)}`);
    },
  });
  const tools = leadTools(
    {
      id: task.id,
      emit,
      store,
      board,
      inbox: new Inbox(deps.db),
      ideas: new Ideas(deps.db),
      actor: 'chat',
    },
    { done: false },
  ).filter((t) => LEAD_TOOLS.has(t.name));
  return {
    system: prompt('lead-chat'),
    tools: [...tools, wakeTool],
    context: () => {
      const now = store.get(task.id)!;
      const since = deps.seen(chat.id);
      const lines = board
        .since(since, 400, task.id)
        // What the chat itself changed is already in the conversation.
        .filter(
          (e) =>
            !['research.focus', 'research.activity', 'research.chat'].includes(e.type) &&
            e.data.via !== 'chat',
        )
        .map((e) => describeEvent(e.type, e.data))
        .filter((l): l is string => Boolean(l));
      deps.seen(chat.id, board.latestSeq());
      return [
        `Run ${now.name} [${now.id}]: ${now.state}, ${now.experiments}/${now.maxExperiments ?? '?'} experiments, ${now.kept} kept` +
          (now.kind === 'optimize'
            ? `, ${now.metricName ?? 'metric'} ${now.baseline ?? '—'} → ${now.best ?? '—'}`
            : '') +
          `. Mode ${now.autonomy}, ${now.agentsTarget} agents.`,
        now.focus ? `Your focus line: ${now.focus.headline}` : '',
        `Since you last talked${since ? '' : ' (first time)'}:\n${lines.slice(-30).join('\n') || 'nothing new.'}`,
      ]
        .filter(Boolean)
        .join('\n');
    },
    turnStart: () => store.patchLeadState(task.id, { chatUntil: Date.now() + 5 * 60_000 }),
    turnEnd: (owner, reply) => {
      store.patchLeadState(task.id, { chatUntil: 0 });
      emit('research.chat', {
        owner: truncate(owner, 300),
        reply: truncate(reply.replace(/\s+/g, ' '), 300),
        wake,
      });
      wake = false;
    },
  };
}
/** Set up a run by talking: repo tools in a scratch copy, and a spec proposal shown as a Start card. */
async function setupScope(
  deps: ScopeDeps,
  chat: ChatView,
  env: () => TurnEnv,
): Promise<ScopeExtras | undefined> {
  const repo = chat.ref;
  if (!repo) return undefined;
  const worktree = join(deps.worktrees, `setup-${chat.id.slice(0, 8)}`);
  // The copy, and the scripts the agent wrote there, survive idle closes and restarts.
  if (!existsSync(join(worktree, '.git'))) {
    await removeWorktree(repo, worktree).catch(() => {});
    await addDetachedWorktree(repo, worktree, await git(repo, 'rev-parse', 'HEAD'));
  }
  const sandbox = {
    isolation: deps.isolation(),
    worktree,
    readOnly: [],
    data: [],
    network: true,
    cache: join(deps.worktrees, `setup-${chat.id.slice(0, 8)}-cache`),
    protect: deps.protect,
    gitCommonDir: resolve(repo, await git(repo, 'rev-parse', '--git-common-dir')),
    linksOf: repo,
  };
  const propose = defineTool({
    name: 'propose_spec',
    label: 'Propose the spec',
    description:
      'Show the owner the spec as a Start card. Fix and resubmit if it reports a problem.',
    parameters: Type.Object({
      name: Type.String({ description: 'Short lowercase name, e.g. "loader-speed".' }),
      text: Type.String({ description: 'The full spec in the required format.' }),
      files: Type.Optional(
        Type.Array(Type.Object({ path: Type.String(), content: Type.String() }), { maxItems: 5 }),
      ),
      start_anyway: Type.Optional(
        Type.Boolean({
          description:
            'Show the card although the check in a copy failed. Only if the owner says so.',
        }),
      ),
    }),
    async execute(_call, p) {
      const name =
        p.name
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'improve';
      let review: string[];
      let spec: ReturnType<typeof parseSpec>;
      try {
        spec = parseSpec(p.text, `${name}.md`);
        review = lintSpec(spec).map((r) => `${r.severity}: ${r.text}`);
      } catch (error) {
        return toolText(`The spec has a problem: ${errorMessage(error)} Fix it and propose again.`);
      }
      const files = (p.files ?? []).map((f) => {
        const path = normalize(f.path).replace(/^\/+/, '');
        return {
          path: path.startsWith(`.mypi/research/${name}/`)
            ? path
            : `.mypi/research/${name}/${path.split('/').pop()}`,
          content: f.content.slice(0, 200_000),
        };
      });
      // Attached files are copied next to the spec; the spec must use that folder or the run fails.
      if (files.length && !p.text.includes(`.mypi/research/${name}/`))
        return toolText(
          `Attached files live in .mypi/research/${name}/ in every run copy. Run them from there in the metric command, then propose again.`,
        );
      // Check it in a fresh copy of the repository, the way the run will: committed files plus
      // the attached ones, setup, one metric run and the check, in the run's sandbox.
      const id = chat.id.slice(0, 8);
      const check = await checkCopy({
        repo,
        spec,
        path: join(deps.worktrees, `check-${id}`),
        logDir: join(deps.worktrees, `setup-${id}-cache`, 'check'),
        capMs: 5 * 60_000,
        setupCapMs: 5 * 60_000,
        files,
        sandbox: (copy) => ({
          ...sandbox,
          worktree: copy,
          data: spec.scope.data,
          path: spec.scope.path,
          network: spec.scope.network,
        }),
      }).catch((error: unknown) => ({
        ok: false,
        problems: [],
        notes: [],
        value: null,
        line: `Could not check it: ${errorMessage(error)}`,
      }));
      review.push(...check.notes.map((n) => `${n.severity}: ${n.text}`));
      if (!check.ok && !p.start_anyway)
        return toolText(
          `Not shown yet. MyPi checked the spec in a fresh copy of the repository, the way the run will, and it failed:\n${check.problems.map(describeProblem).join('\n\n') || check.line}\nFix it and propose again. Files the run needs must be committed or attached. If only the owner can fix it, tell them and propose with start_anyway once they agree.`,
        );
      const e = env();
      for (const old of e.actions
        .list(e.chat)
        .filter((a) => a.status === 'proposed' && a.kind === 'research.launch'))
        e.actions.set(old.id, 'dismissed');
      const action = e.actions.record({
        chat: e.chat,
        turn: e.turn,
        kind: 'research.launch',
        summary: `Start research “${name}”${chat.private ? ', a private run' : ''}`,
        status: 'proposed',
        payload: {
          tool: 'research',
          op: {
            op: 'launch',
            ...{ repo, name, text: p.text, files, overwrite: true },
            // This chat read all your notes, so what it wrote stays with you (0.35).
            ...(chat.private ? { private: true } : {}),
          },
          detail: [
            p.text,
            '',
            check.line,
            ...(review.length ? ['', 'Review:', ...review.map((r) => `- ${r}`)] : []),
          ].join('\n'),
        },
      });
      return toolText(
        `Shown to the owner as a Start card (action ${action.id}). ${check.line}${review.length ? ` MyPi's review notes:\n${review.join('\n')}\nMention any serious ones.` : ''}`,
      );
    },
  });
  return {
    system: setupPrompt('chat'),
    cwd: worktree,
    tools: [
      ...experimentTools({ sandbox, readOnly: ['.git/**'], onSubmit: () => {} }).filter(
        (t) => t.name !== 'submit_experiment',
      ),
      propose,
    ] as ToolDefinition[],
    context: () => `Repository: ${repo}`,
    close: () => (settingUp(deps.db).has(chat.id) ? undefined : removeWorktree(repo, worktree)),
    limits: { turnMs: 15 * 60_000, maxTools: 40 },
  };
}
const settingUp = (db: DatabaseSync) =>
  new Set(
    (
      db.prepare(`SELECT id FROM chats WHERE scope = 'setup' AND archived IS NULL`).all() as {
        id: string;
      }[]
    ).map((r) => r.id),
  );
/** Remove setup copies (each holds a copy of node_modules) whose chat started its run or was archived. */
async function pruneSetupCopies(deps: ScopeDeps) {
  const keep = new Set([...settingUp(deps.db)].map((id) => `setup-${id.slice(0, 8)}`));
  for (const name of await readdir(deps.worktrees).catch(() => [] as string[]))
    if (/^setup-[0-9a-f]{8}(-cache)?$/.test(name) && !keep.has(name.replace(/-cache$/, '')))
      await rm(join(deps.worktrees, name), { recursive: true, force: true });
}
export function chatScopes(deps: ScopeDeps) {
  void pruneSetupCopies(deps);
  return async (chat: ChatView, env: () => TurnEnv): Promise<ScopeExtras | undefined> =>
    chat.scope === 'run'
      ? runScope(deps, chat)
      : chat.scope === 'setup'
        ? setupScope(deps, chat, env)
        : undefined;
}
