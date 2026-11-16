import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { commandName, ipcStream, type DaemonEvent, type RecallResponse } from '@mypi/shared';
import { Daemon } from './client.js';
import { registerCommands } from './commands.js';
import {
  citedRefs,
  contentWords,
  materialize,
  newestUserTimestamp,
  RECALL_TYPE,
  type RecallBlock,
} from './recall.js';
import { registerMemoryTools } from './tools.js';
import { registerRecallRenderer, statusText, type StatusState } from './ui.js';
import { registerResearch } from './research.js';

/** MyPi's Pi extension: visible recall, citations, memory tools and commands, research status. */
export default function mypi(pi: ExtensionAPI) {
  const daemon = new Daemon(process.env.MYPI_SOCKET);
  let session = '';
  let cwd = process.cwd();
  let first = true;
  let paused = false;
  let pending: RecallBlock | undefined;
  let lastBlock: RecallBlock | undefined;
  let visible = new Set<string>();
  let events: AbortController | undefined;
  let ui: ExtensionContext['ui'] | undefined;
  let welcome: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const blocks = new Map<number, RecallBlock>();
  const dropped = new Set<string>();
  const status: StatusState = { recalled: 0, saved: 0, offline: false };
  const refresh = () => ui?.setStatus('mypi', statusText(status));

  registerRecallRenderer(pi);
  if (!daemon.available) {
    pi.registerCommand('mypi', {
      description: 'MyPi status',
      handler: async (_args, ctx) =>
        ctx.ui.notify(
          `MyPi memory is off: this Pi was not started with \`${commandName()}\`.`,
          'warning',
        ),
    });
    return;
  }
  registerMemoryTools(
    pi,
    daemon,
    () => cwd,
    () => {
      status.saved++;
      refresh();
    },
  );
  registerCommands(pi, daemon, {
    session: () => session,
    cwd: () => cwd,
    lastBlock: () => lastBlock,
    drop: (ref) => dropped.add(ref),
    onSaved: () => {
      status.saved++;
      refresh();
    },
    setPaused: (value) => (paused = value),
  });
  registerResearch(
    pi,
    daemon,
    () => cwd,
    (text) => {
      status.research = text;
      refresh();
    },
  );

  const listen = (ctx: ExtensionContext) => {
    events?.abort();
    events = new AbortController();
    const signal = events.signal;
    void ipcStream(
      daemon.socket!,
      '/events',
      (raw) => {
        const event = raw as DaemonEvent;
        pi.events.emit('mypi:daemon-event', event);
        if (event.type === 'research.kept')
          ctx.ui.notify(
            `Research ${String(event.name)}: experiment ${String(event.n)} kept, ${String(event.previous)} → ${String(event.value)}.`,
            'info',
          );
        if (event.type === 'research.done')
          ctx.ui.notify(
            `Research ${String(event.name)} finished: ${String(event.baseline)} → ${String(event.best)}. /research report ${String(event.name)}`,
            'info',
          );
        if (event.type === 'research.failed')
          ctx.ui.notify(`Research ${String(event.name)} failed: ${String(event.error)}`, 'warning');
        if (
          event.type === 'memory.extracted' &&
          event.session === session &&
          Number(event.added) > 0
        ) {
          status.saved += Number(event.added);
          refresh();
        } else if (
          event.type === 'memory.changed' &&
          (event.op === 'forget' || event.op === 'edit')
        ) {
          // The model should stop seeing a note as soon as it is forgotten or corrected anywhere.
          dropped.add(`m:${String(event.op === 'edit' ? event.old : event.id)}`);
        } else if (event.type === 'notify' && typeof event.message === 'string')
          ctx.ui.notify(event.message, 'info');
      },
      signal,
    ).catch(() => {});
  };

  pi.on('session_start', async (_event, ctx) => {
    ui = ctx.ui;
    session = ctx.sessionManager.getSessionId();
    cwd = ctx.cwd;
    blocks.clear();
    first = true;
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type === 'custom' && entry.customType === RECALL_TYPE && entry.data) {
        const block = entry.data as RecallBlock;
        blocks.set(block.anchor, block);
        lastBlock = block;
        first = false;
      }
      if (entry.type === 'message' && entry.message.role === 'user') first = false;
    }
    refresh();
    const mine = ++generation;
    let reply: { widget?: string[]; team?: string } | undefined;
    try {
      reply = await daemon.call('/session/start', { session, cwd }, { timeout: 2000 });
      status.offline = false;
      status.team = reply?.team;
    } catch {
      status.offline = true;
    }
    // Pi ended this session meanwhile (/new, /resume, /fork, /reload); its ctx now throws.
    if (mine !== generation) return;
    if (reply?.widget?.length && ctx.hasUI) {
      ctx.ui.setWidget('mypi', reply.widget);
      welcome = setTimeout(() => ctx.ui.setWidget('mypi', undefined), 60_000);
      welcome.unref();
    }
    refresh();
    listen(ctx);
  });

  pi.on('before_agent_start', async (event) => {
    pending = undefined;
    if (event.messageType !== 'user' || paused) return;
    const prompt = event.prompt ?? '';
    if (!first && contentWords(prompt) < 3) return;
    try {
      const result = await daemon.call<RecallResponse>(
        '/recall',
        { session, cwd, prompt, exclude: [...visible], first },
        { timeout: 1500 },
      );
      status.offline = false;
      first = false;
      if (result.text)
        pending = {
          anchor: 0,
          text: result.text,
          lines: result.lines,
          refs: result.lines.map((l) => l.ref),
        };
      status.recalled = result.lines.length;
      status.team = result.team;
    } catch {
      status.offline = true;
      status.recalled = 0;
    }
    refresh();
  });

  pi.on('context', (event) => {
    if (pending) {
      const anchor = newestUserTimestamp(event.messages);
      if (anchor !== undefined) {
        const block = { ...pending, anchor };
        blocks.set(anchor, block);
        lastBlock = block;
        pi.appendEntry(RECALL_TYPE, block);
      }
      pending = undefined;
    }
    if (!blocks.size) return;
    const result = materialize(event.messages, blocks, dropped);
    visible = result.visible;
    return { messages: result.messages };
  });

  pi.on('message_end', (event) => {
    const message = event.message;
    if (message.role !== 'assistant') return;
    const text = message.content
      .filter((part) => part.type === 'text')
      .map((part) => (part as { text: string }).text)
      .join('\n');
    const cited = citedRefs(text);
    if (cited.length) daemon.tell('/memory/used', { session, cited });
  });

  pi.on('agent_settled', () => daemon.tell('/session/idle', { session }));
  pi.on('session_compact', () => {
    visible = new Set();
    daemon.tell('/session/compact', { session });
  });
  pi.on('session_shutdown', async () => {
    // A timer that fires after this would use a stale ctx, and Pi exits on that error.
    generation++;
    clearTimeout(welcome);
    events?.abort();
    await daemon.call('/session/end', { session }, { timeout: 800 }).catch(() => {});
  });
}
