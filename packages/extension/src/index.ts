import { spawn } from 'node:child_process';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
  commandName,
  ipcStream,
  namesCalled,
  type DaemonEvent,
  type RecallLine,
  type RecallResponse,
} from '@mypi/shared';
import { Daemon } from './client.js';
import { registerCommands } from './commands.js';
import {
  citedRefs,
  contentWords,
  materialize,
  newestUserTimestamp,
  RECALL_TYPE,
  headsUpBlock,
  RULES_TYPE,
  type RecallBlock,
} from './recall.js';
import { registerEvidenceTool, registerMemoryTools, registerTeamTools } from './tools.js';
import { registerRecallRenderer, statusText, type StatusState } from './ui.js';
import { registerResearch } from './research.js';
import { registerLive } from './live.js';

/** Pi's tools that change a file (0.34): before each, the team rules for its path are asked for. */
const EDIT_TOOLS = new Set(['edit', 'write']);
/** How long MyPi waits for the rules of an edit, as the edit hook of other agents does. */
const RULES_MS = 400;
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
  // 0.34: team rules given at edits, each after the user message of its turn; and those asked for.
  let rules: RecallBlock[] = [];
  let arrived: Omit<RecallBlock, 'anchor'>[] = [];
  const asking = new Set<Promise<void>>();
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
  // 0.18: this session's live channel, so the Sessions page lists and shows it.
  registerLive(pi, process.env.MYPI_SOCKET);
  registerMemoryTools(
    pi,
    daemon,
    () => cwd,
    () => {
      status.saved++;
      refresh();
    },
    () => session,
  );
  registerEvidenceTool(
    pi,
    daemon,
    () => cwd,
    () => session,
  );
  registerTeamTools(pi, daemon, () => cwd);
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

  /**
   * Follow the daemon's events for this session. The stream ends when the daemon is replaced
   * (an update) or stops: reconnect, waiting longer after each failure, and after a few failures
   * start the background service through the launcher once. Tied to the session's generation, so
   * nothing reaches a ctx Pi already ended.
   */
  const listen = (ctx: ExtensionContext, mine: number) => {
    events?.abort();
    events = new AbortController();
    const signal = events.signal;
    const live = () => !signal.aborted && mine === generation;
    let failures = 0;
    let woke = false;
    const follow = async () => {
      while (live()) {
        const started = Date.now();
        await stream().catch(() => {});
        if (!live()) return;
        // A stream that lasted a while ended normally (a hand-over): reconnect at once.
        failures = Date.now() - started > 10_000 ? 0 : failures + 1;
        if (failures >= 4 && !woke) {
          woke = true;
          wakeDaemon();
        }
        const wait = failures ? Math.min(30_000, 250 * 2 ** Math.min(failures, 7)) : 100;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait);
          timer.unref();
          signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
        });
      }
    };
    const stream = () =>
      ipcStream(
        daemon.socket!,
        '/events',
        (raw) => {
          if (!live()) return;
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
            ctx.ui.notify(
              `Research ${String(event.name)} failed: ${String(event.error)}`,
              'warning',
            );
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
      );
    void follow();
  };
  /** Start the background service through the installed launcher, without Pi's settings. */
  const wakeDaemon = () => {
    const launcher = process.env.MYPI_LAUNCHER;
    const context = process.env.MYPI_CONTEXT;
    if (!launcher || !context) return;
    const env: NodeJS.ProcessEnv = { ...process.env, MYPI_DAEMON: '1' };
    delete env.PI_OFFLINE;
    try {
      spawn(launcher, ['daemon', 'run', '--context', context], {
        detached: true,
        stdio: 'ignore',
        env,
      })
        .on('error', () => {})
        .unref();
    } catch {
      /* the next session start tries again */
    }
  };

  pi.on('session_start', async (_event, ctx) => {
    ui = ctx.ui;
    session = ctx.sessionManager.getSessionId();
    cwd = ctx.cwd;
    blocks.clear();
    rules = [];
    arrived = [];
    first = true;
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type === 'custom' && entry.customType === RECALL_TYPE && entry.data) {
        const block = entry.data as RecallBlock;
        blocks.set(block.anchor, block);
        lastBlock = block;
        first = false;
      }
      if (entry.type === 'custom' && entry.customType === RULES_TYPE && entry.data)
        rules.push(entry.data as RecallBlock);
      if (entry.type === 'message' && entry.message.role === 'user') first = false;
    }
    refresh();
    const mine = ++generation;
    let reply: { widget?: string[]; team?: string; notice?: string } | undefined;
    try {
      reply = await daemon.call('/session/start', { session, cwd }, { timeout: 2000 });
      status.offline = false;
      status.team = reply?.team;
    } catch {
      status.offline = true;
    }
    // Pi ended this session meanwhile (/new, /resume, /fork, /reload); its ctx now throws.
    if (mine !== generation) return;
    if (reply?.notice && ctx.hasUI) ctx.ui.notify(reply.notice, 'info');
    if (reply?.widget?.length && ctx.hasUI) {
      ctx.ui.setWidget('mypi', reply.widget);
      welcome = setTimeout(() => ctx.ui.setWidget('mypi', undefined), 60_000);
      welcome.unref();
    }
    refresh();
    listen(ctx, mine);
  });

  pi.on('before_agent_start', async (event) => {
    pending = undefined;
    if (event.messageType !== 'user' || paused) return;
    const prompt = event.prompt ?? '';
    // 0.38: a short prompt brings no notes, but `@name` brings its expert.
    if (!first && contentWords(prompt) < 3 && !namesCalled(prompt).length) return;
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

  // 0.34: before Pi edits or writes a file, the team rules for it, as Claude Code and Codex get
  // them from their edit hook. Asked without waiting: the edit goes on as it would. 0.36: and that a
  // teammate's agent changed it lately, which has no note behind it.
  pi.on('tool_call', (event) => {
    if (paused || !EDIT_TOOLS.has(event.toolName)) return;
    const path = (event.input as { path?: unknown } | undefined)?.path;
    if (typeof path !== 'string' || !path.trim()) return;
    const asked = daemon
      .call<{ text?: string | null; lines?: RecallLine[]; headsUp?: string | null }>(
        '/rules/at',
        { agent: 'pi', session, cwd, paths: [path] },
        { timeout: RULES_MS },
      )
      .then((answer) => {
        if (answer.text && answer.lines?.length)
          arrived.push({
            text: answer.text,
            lines: answer.lines,
            refs: answer.lines.map((l) => l.ref),
          });
        if (answer.headsUp) arrived.push(headsUpBlock(answer.headsUp));
      })
      .catch(() => {})
      .finally(() => asking.delete(asked));
    asking.add(asked);
  });

  pi.on('context', async (event) => {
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
    // Rules still on their way for an edit just made: wait for them, never longer than the limit.
    if (asking.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([...asking]),
        new Promise<void>((resolve) => (timer = setTimeout(resolve, RULES_MS))),
      ]);
      clearTimeout(timer);
    }
    if (arrived.length) {
      const anchor = newestUserTimestamp(event.messages);
      if (anchor !== undefined)
        for (const rule of arrived) {
          const block = { ...rule, anchor };
          rules.push(block);
          pi.appendEntry(RULES_TYPE, block);
        }
      arrived = [];
    }
    if (!blocks.size && !rules.length) return;
    const result = materialize(event.messages, blocks, dropped, rules);
    visible = result.visible;
    return { messages: result.messages };
  });

  pi.on('message_end', (event) => {
    const message = event.message;
    // A paused session counts nothing (0.34).
    if (message.role !== 'assistant' || paused) return;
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
