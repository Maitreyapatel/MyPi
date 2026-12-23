import { join, resolve, sep } from 'node:path';
import { ChatService, chatScopes, pageOf, type ChatSession } from '@mypi/assistant';
import { AgentChatSession } from '@mypi/harness';
import { bwrapAvailable, createSession } from '@mypi/research';
import type { ChatScope } from '@mypi/shared';
import { isOtherAgent, UserError } from '@mypi/shared';
import { launcher } from '../agents/config.js';
import { chatModel } from '../models.js';
import { int, optStr, str } from './body.js';
import type { DaemonContext } from './main.js';

type ChatSettings = { chatModel?: string; researchModel?: string; chatDailyTurns?: number };
const SCOPES: ChatScope[] = ['global', 'run', 'setup'];
/**
 * The only routes the assistant's tools may call (reads, steering, and proposals the owner applied).
 * Of threads (0.35): who can be asked, and asking, which only a click of the owner calls.
 */
const ALLOWED =
  /^\/(home|research\/(specs|list|get|snapshot|report|note|note\/retire|plan|mode|agents|pause|resume|budget|stop|remove|start|launch)|team\/(runs|experts|digest)|threads\/(ask|people)|sessions\/(list|summary))$/;
/** Chats with the assistant: routes for the browser, sessions kept in the daemon. */
export function chatPlugin(d: DaemonContext) {
  const { memory, routes, events } = d;
  const settings = () => memory.settings() as ChatSettings;
  const call = async (route: string, body: Record<string, unknown>) => {
    const handler = ALLOWED.test(route) ? routes.get(route) : undefined;
    if (!handler) throw new UserError(`MyPi cannot do ${route} here.`);
    // A folder the model names must be a project this memory knows, never one it made up (and
    // so never one a chat from the dashboard could reach otherwise).
    for (const name of ['cwd', 'repo']) {
      const value = body[name];
      if (typeof value !== 'string') continue;
      const known = (await routes.get('/research/roots')?.({})) as { roots: string[] } | undefined;
      const path = resolve(value);
      if (!(known?.roots ?? []).some((root) => path === root || path.startsWith(root + sep)))
        throw new UserError(
          'That folder is not a project MyPi knows.',
          'Work in the repository with `mypi` once, then ask again.',
        );
    }
    return handler(body);
  };
  const service = new ChatService({
    db: memory.db,
    dir: join(d.context.dirs.state, 'chats'),
    agentDir: d.context.dirs.agent,
    model: () => chatModel(d.context.dirs.agent, settings()),
    emit: (type, data) => events.emit(type, data),
    memory: {
      db: memory.db,
      items: memory.items,
      search: async (query, scope) =>
        (
          await memory.search(query, {
            ...(scope && scope !== 'profile' ? { project: scope } : {}),
            limit: 12,
          })
        ).items,
      changed: () => events.emit('memory.changed', { op: 'assistant' }),
    },
    call,
    heard: d.heardModel,
    page: () => d.myPage?.() ?? null,
    reads: (chat) => d.runReads?.chat(chat) ?? null,
    toTeam: (where) => d.runReads?.toTeam(where) ?? false,
    dailyTurns: () => settings().chatDailyTurns ?? 200,
    scope: (chat, env) => scopes(chat, env),
    // chat-model claude-code/… or codex/… (0.23): that agent answers, with MyPi's tools.
    session: async (options) =>
      isOtherAgent(options.model.provider)
        ? ((await AgentChatSession.create(options.model.provider, options, {
            launcher: launcher(),
          })) as unknown as ChatSession)
        : createSession(options),
  });
  const scopes = chatScopes({
    db: memory.db,
    worktrees: d.context.dirs.worktrees,
    isolation: () => (bwrapAvailable() ? 'bwrap' : 'worktree'),
    protect: [d.context.vault, d.context.paths.config, d.context.paths.data, d.context.dirs.agent],
    seen: (chat, seq) => service.seen(chat, seq),
  });
  d.addBusy(() => service.busy);
  routes.set('/chat/list', (b) => ({
    chats: service.list(
      SCOPES.includes(b.scope as ChatScope) ? (b.scope as ChatScope) : undefined,
      optStr(b, 'ref', 100),
    ),
  }));
  routes.set('/chat/new', async (b) => {
    const scope = SCOPES.includes(b.scope as ChatScope) ? (b.scope as ChatScope) : 'global';
    if (scope === 'run') throw new UserError('Use chat/lead for a run.', undefined, 'BAD_REQUEST');
    // A setup chat works in a repo the owner may use (the same check as the launch form).
    const ref =
      scope === 'setup'
        ? ((await call('/research/specs', { repo: str(b, 'repo', 4096) })) as { repo: string }).repo
        : null;
    // Optional (0.35): it sets up a private run, so it may read all your notes.
    const isPrivate = scope === 'setup' && b.private === true;
    const title = scope === 'setup' ? 'New run' : 'New chat';
    return { chat: service.create(scope, ref, title, isPrivate) };
  });
  /** The run's chat with its lead (one per run). */
  routes.set('/chat/lead', async (b) => {
    const { task } = (await call('/research/get', { task: str(b, 'task', 100) })) as {
      task: { id: string; name: string };
    };
    const goesOn = service.list('run', task.id).find((chat) => service.goesOn(chat));
    return { chat: goesOn ?? service.create('run', task.id, `Lead of ${task.name}`) };
  });
  routes.set('/chat/get', (b) => service.detail(str(b, 'chat', 100)));
  routes.set('/chat/send', (b) =>
    service.send(str(b, 'chat', 100), str(b, 'text', 8000), pageOf(b.page)),
  );
  routes.set('/chat/stop', (b) => {
    service.stop(str(b, 'chat', 100));
    return { ok: true };
  });
  routes.set('/chat/undo', (b) =>
    service.undo(str(b, 'chat', 100), {
      ...(b.action !== undefined ? { action: int(b, 'action') } : {}),
      ...(b.turn !== undefined ? { turn: int(b, 'turn') } : {}),
    }),
  );
  routes.set('/chat/decide', (b) =>
    service.decide(str(b, 'chat', 100), int(b, 'action'), b.apply === true),
  );
  routes.set('/chat/archive', (b) => {
    service.archive(str(b, 'chat', 100));
    return { ok: true };
  });
  return service;
}
