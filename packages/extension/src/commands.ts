import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { ago, errorMessage, type MemoryItem, type MemoryStatus } from '@mypi/shared';
import type { Daemon } from './client.js';
import type { RecallBlock } from './recall.js';

export interface CommandState {
  session: () => string;
  cwd: () => string;
  lastBlock: () => RecallBlock | undefined;
  drop: (ref: string) => void;
  onSaved: () => void;
  setPaused: (paused: boolean) => void;
}
const HELP = [
  '/memory — pick a recalled note and fix it',
  '/memory wrong N <correction> · /memory forget N · /memory pin N · /memory unpin N',
  "/memory useful N · /memory private N (keep off the team) · /memory ok N (OK a teammate's research note)",
  '/memory search <words> · /memory undo · /memory pause · /memory resume · /memory status',
  '/remember <text> · /forget <N or words>',
].join('\n');

/** Resolve "2" (2nd recalled line), "m:42" or "42" to a note id. */
function resolveRef(arg: string, block: RecallBlock | undefined): number | undefined {
  const value = arg.trim().replace(/^\[|\]$/g, '');
  const ref = /^m:(\d+)$/.exec(value);
  if (ref) return Number(ref[1]);
  if (!/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  const line = block?.lines[n - 1];
  if (line?.ref.startsWith('m:') && n <= 9) return Number(line.ref.slice(2));
  return n;
}
async function act(
  ctx: ExtensionCommandContext,
  daemon: Daemon,
  state: CommandState,
  action: string,
  id: number,
  rest = '',
) {
  if (action === 'forget') {
    await daemon.call('/memory/forget', { id });
    state.drop(`m:${id}`);
    ctx.ui.notify(`Forgot [m:${id}]. Undo with /memory undo.`, 'info');
  } else if (action === 'useful') {
    await daemon.call('/memory/feedback', { id, helpful: true });
    ctx.ui.notify(`Thanks. [m:${id}] ranks higher (for your team too, if shared).`, 'info');
  } else if (action === 'private' || action === 'ok') {
    const item = await daemon.call<MemoryItem>(`/memory/${action}`, { id });
    ctx.ui.notify(
      action === 'ok'
        ? `[m:${id}] is now recalled for everyone.`
        : item.privateTo === 'me'
          ? `[m:${id}] stays on your own computers, never the team.`
          : `[m:${id}] stays on this computer.`,
      'info',
    );
  } else if (action === 'pin' || action === 'unpin') {
    await daemon.call('/memory/pin', { id, pinned: action === 'pin' });
    ctx.ui.notify(`${action === 'pin' ? 'Pinned' : 'Unpinned'} [m:${id}].`, 'info');
  } else if (action === 'wrong') {
    const correction =
      rest.trim() ||
      (await ctx.ui.input('What is correct instead? (empty = just forget it)')) ||
      '';
    if (!correction.trim()) {
      // A teammate's note is marked wrong for everyone; your own is forgotten.
      if ((await daemon.call<MemoryItem>('/memory/get', { id })).author) {
        await daemon.call('/memory/wrong', { id });
        state.drop(`m:${id}`);
        return ctx.ui.notify(
          `Marked [m:${id}] wrong for the team. Undo with /memory undo.`,
          'info',
        );
      }
      await daemon.call('/memory/forget', { id });
      state.drop(`m:${id}`);
      ctx.ui.notify(`Forgot [m:${id}]. Undo with /memory undo.`, 'info');
      return;
    }
    const next = await daemon.call<MemoryItem>('/memory/edit', { id, text: correction });
    state.drop(`m:${id}`);
    ctx.ui.notify(`Replaced [m:${id}] with [m:${next.id}]: ${next.text}`, 'info');
  }
}
async function panel(ctx: ExtensionCommandContext, daemon: Daemon, state: CommandState) {
  const block = state.lastBlock();
  const options = (block?.lines ?? []).map((line, i) => `${i + 1}. ${line.text}`);
  options.push('Search memory…', 'Undo the last memory change', 'Status');
  const choice = await ctx.ui.select(
    block ? 'Recalled for your last message:' : 'Nothing recalled yet.',
    options,
  );
  if (!choice) return;
  if (choice === 'Search memory…') {
    const query = await ctx.ui.input('Search memory for:');
    if (query) await search(ctx, daemon, state, query);
    return;
  }
  if (choice.startsWith('Undo')) return undo(ctx, daemon);
  if (choice === 'Status') return status(ctx, daemon);
  const line = block?.lines[Number(choice.split('.')[0]) - 1];
  if (!line?.ref.startsWith('m:')) return;
  const action = await ctx.ui.select(line.text, [
    'Keep',
    'Wrong — correct it',
    'Forget',
    'Pin (always recall)',
  ]);
  const map: Record<string, string> = {
    'Wrong — correct it': 'wrong',
    Forget: 'forget',
    'Pin (always recall)': 'pin',
  };
  if (action && map[action]) await act(ctx, daemon, state, map[action]!, Number(line.ref.slice(2)));
}
async function search(
  ctx: ExtensionCommandContext,
  daemon: Daemon,
  state: CommandState,
  query: string,
) {
  const result = await daemon.call<{ items: MemoryItem[] }>('/memory/search', {
    query,
    cwd: state.cwd(),
  });
  if (!result.items.length) return ctx.ui.notify(`No memories match "${query}".`, 'info');
  const choice = await ctx.ui.select(
    `Memories matching "${query}":`,
    result.items.map((item) => `[m:${item.id}] ${item.type} · ${ago(item.updated)} — ${item.text}`),
  );
  const id = choice ? Number(/\[m:(\d+)\]/.exec(choice)?.[1]) : NaN;
  if (!Number.isInteger(id)) return;
  const action = await ctx.ui.select(choice!, [
    'Keep',
    'Wrong — correct it',
    'Forget',
    'Pin (always recall)',
    'Unpin',
  ]);
  const map: Record<string, string> = {
    'Wrong — correct it': 'wrong',
    Forget: 'forget',
    'Pin (always recall)': 'pin',
    Unpin: 'unpin',
  };
  if (action && map[action]) await act(ctx, daemon, state, map[action]!, id);
}
async function undo(ctx: ExtensionCommandContext, daemon: Daemon) {
  const result = await daemon.call<{ batch: string; changes: number; left?: string[] }>(
    '/memory/undo',
    {},
  );
  ctx.ui.notify(
    [
      ...(result.left ?? []).map((why) => `Not undone: ${why}`),
      `Undid ${result.changes} memory change${result.changes === 1 ? '' : 's'}.`,
    ].join('\n'),
    'info',
  );
}
async function status(ctx: ExtensionCommandContext, daemon: Daemon) {
  const s = await daemon.call<MemoryStatus>('/status', {});
  const notes = s.items.active + s.items.pinned;
  ctx.ui.notify(
    [
      `MyPi memory · ${s.context}: ${notes} notes (${s.items.pinned} pinned), ${s.episodes} session summaries.`,
      `Learning from sessions: ${s.extraction.enabled ? `on (${s.extraction.model ?? 'no model'}; ${s.extraction.callsToday}/${s.extraction.dailyLimit} calls today)` : 'off'}.`,
      `Search: ${s.embeddings === 'on' ? 'keywords + meaning' : 'keywords only'}.`,
    ].join('\n'),
    'info',
  );
}
export function registerCommands(pi: ExtensionAPI, daemon: Daemon, state: CommandState) {
  const guard =
    (fn: (args: string, ctx: ExtensionCommandContext) => Promise<void>) =>
    async (args: string, ctx: ExtensionCommandContext) => {
      try {
        await fn(args, ctx);
      } catch (error) {
        ctx.ui.notify(errorMessage(error), 'error');
      }
    };
  pi.registerCommand('memory', {
    description: 'See what MyPi recalled and fix it; search, undo, pause',
    handler: guard(async (args, ctx) => {
      const [sub = '', ...restParts] = args.trim().split(/\s+/);
      const rest = restParts.join(' ');
      if (!sub) return panel(ctx, daemon, state);
      if (sub === 'help') return ctx.ui.notify(HELP, 'info');
      if (sub === 'search') return search(ctx, daemon, state, rest);
      if (sub === 'undo') return undo(ctx, daemon);
      if (sub === 'status') return status(ctx, daemon);
      if (sub === 'pause' || sub === 'resume') {
        await daemon.call('/memory/pause', { session: state.session(), paused: sub === 'pause' });
        state.setPaused(sub === 'pause');
        return ctx.ui.notify(
          sub === 'pause'
            ? 'MyPi stopped learning from this session.'
            : 'MyPi is learning from this session again.',
          'info',
        );
      }
      if (['wrong', 'forget', 'pin', 'unpin', 'private', 'ok', 'useful'].includes(sub)) {
        const [target = '', ...correction] = restParts;
        const id = resolveRef(target, state.lastBlock());
        if (!id)
          return ctx.ui.notify(
            `Usage: /memory ${sub} N${sub === 'wrong' ? ' <correction>' : ''}`,
            'warning',
          );
        return act(ctx, daemon, state, sub, id, correction.join(' '));
      }
      ctx.ui.notify(HELP, 'info');
    }),
  });
  pi.registerCommand('remember', {
    description: 'Save a note to MyPi memory',
    handler: guard(async (args, ctx) => {
      if (!args.trim()) return ctx.ui.notify('Usage: /remember <what to remember>', 'warning');
      const item = await daemon.call<MemoryItem>('/memory/save', {
        text: args.trim(),
        cwd: state.cwd(),
      });
      state.onSaved();
      ctx.ui.notify(
        `Saved [m:${item.id}] as ${item.kind === 'profile' ? 'about you' : `about ${item.projectName ?? 'this project'}`} (${item.type}).`,
        'info',
      );
    }),
  });
  pi.registerCommand('forget', {
    description: 'Forget a MyPi memory note (by number, id or words)',
    handler: guard(async (args, ctx) => {
      const id = resolveRef(args, state.lastBlock());
      if (id) return act(ctx, daemon, state, 'forget', id);
      if (args.trim()) return search(ctx, daemon, state, args.trim());
      ctx.ui.notify(
        'Usage: /forget N (from the last recall), /forget m:42, or /forget <words>',
        'warning',
      );
    }),
  });
  pi.registerCommand('mypi', {
    description: 'MyPi status',
    handler: guard(async (_args, ctx) => status(ctx, daemon)),
  });
}
