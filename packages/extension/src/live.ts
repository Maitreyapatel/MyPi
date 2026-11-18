// This Pi session's live channel to MyPi's background service (0.18): it says who the session is
// and keeps its state up to date, so the Sessions page lists it as live. While someone watches,
// it also sends what is in progress (the reply as it is written, the tools running), and after
// each saved message a commit, so the page reads that message from the session file.
import { existsSync, readFileSync } from 'node:fs';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { registerApprovals } from './approvals.js';
import {
  ipcChannel,
  LIVE_CHANNEL,
  LIVE_CHANNEL_VERSION,
  plainText,
  type Channel,
  type Frame,
  toolLabel,
  type SessionState,
  type SessionWaiting,
} from '@mypi/shared';

/** The MyPi release this extension belongs to (sent in its hello; informational only). */
const VERSION = (() => {
  try {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return manifest.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();
const STATE_EVERY = 250;
/** Live detail goes out at most this often, and a running tool's output at most once a second. */
const LIVE_EVERY = 250;
const TOOL_EVERY = 1000;
/** What a running tool's output shows live: its last part. */
const TAIL = 8 * 1024;
const ARGS = 8 * 1024;
const tail = (text: string, max: number) => (text.length > max ? text.slice(-max) : text);
const partsOf = (value: unknown): string => {
  const content = (value as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return typeof value === 'string' ? value : '';
  return content
    .filter((p) => (p as { type?: string }).type === 'text')
    .map((p) => String((p as { text?: string }).text ?? ''))
    .join('\n');
};
interface LiveTool {
  id: string;
  name: string;
  label: string;
  args: string;
  tail?: string;
  done?: boolean;
  error?: boolean;
  shownAt: number;
}
const short = (value: unknown, max = 100) =>
  plainText(String(value ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
export function registerLive(pi: ExtensionAPI, socket: string | undefined) {
  let channel: Channel | null = null;
  let generation = 0;
  let ctx: ExtensionContext | null = null;
  let reason = 'startup';
  let retry: ReturnType<typeof setTimeout> | undefined;
  let wait = 500;
  let noChannel = false;
  // What the session is doing, as the Sessions page shows it.
  let state: SessionState = 'idle';
  let tool: string | undefined;
  let waiting: SessionWaiting | undefined;
  let queued = 0;
  let running = false;
  let failed = false;
  let sentState = '';
  let stateTimer: ReturnType<typeof setTimeout> | undefined;
  // While watched: what is in progress, and how much of it the daemon has.
  let watching = false;
  let text = '';
  let thinking = '';
  let sentText = 0;
  let sentThinking = 0;
  const tools = new Map<string, LiveTool>();
  const changedTools = new Set<string>();
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  const toolFrame = (t: LiveTool) => ({
    id: t.id,
    name: t.name,
    label: t.label,
    args: t.args,
    ...(t.tail !== undefined ? { tail: t.tail } : {}),
    ...(t.done ? { done: true } : {}),
    ...(t.error ? { error: true } : {}),
  });
  const flushLive = () => {
    liveTimer = undefined;
    if (!watching || !channel) return;
    const frame: Frame = { type: 'live' };
    if (text.length > sentText) frame.text = text.slice(sentText);
    if (thinking.length > sentThinking) frame.thinking = thinking.slice(sentThinking);
    if (changedTools.size)
      frame.tools = [...changedTools]
        .map((id) => tools.get(id))
        .filter(Boolean)
        .map((t) => toolFrame(t!));
    if (Object.keys(frame).length === 1) return;
    if (channel.send(frame)) {
      sentText = text.length;
      sentThinking = thinking.length;
      changedTools.clear();
    }
  };
  const live = () => {
    if (watching) liveTimer ??= setTimeout(flushLive, LIVE_EVERY);
  };
  /** Everything in progress, for a watcher that just came (or the channel that reconnected). */
  const snapshot = () => {
    if (!channel) return;
    const now = stateFrame();
    channel.send({
      ...now,
      type: 'snapshot',
      text: tail(text, 64 * 1024),
      thinking: tail(thinking, 16 * 1024),
      tools: [...tools.values()].filter((t) => !t.done).map(toolFrame),
    });
    sentText = text.length;
    sentThinking = thinking.length;
    changedTools.clear();
  };

  const hello = (): Frame | null => {
    if (!ctx) return null;
    try {
      const file = ctx.sessionManager.getSessionFile() ?? null;
      const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null;
      return {
        type: 'hello',
        v: LIVE_CHANNEL_VERSION,
        session: ctx.sessionManager.getSessionId(),
        // Pi writes the file only once the session has a message.
        file: file && existsSync(file) ? file : null,
        cwd: ctx.cwd,
        mode: ctx.mode,
        pid: process.pid,
        model,
        reason,
        via: process.env.MYPI_SESSION_HOST
          ? 'dashboard'
          : ctx.mode === 'tui'
            ? 'terminal'
            : 'other',
        host: process.env.MYPI_SESSION_HOST ?? null,
        trusted: ctx.isProjectTrusted(),
        version: VERSION,
      };
    } catch {
      return null; // a stale ctx after this session was replaced
    }
  };
  const stateFrame = (): Frame => ({
    type: 'state',
    state,
    ...(tool ? { tool } : {}),
    ...(waiting ? { waiting } : {}),
    queued,
  });
  const sendState = () => {
    stateTimer = undefined;
    const frame = stateFrame();
    const key = JSON.stringify(frame);
    if (key === sentState) return;
    if (channel?.send(frame)) sentState = key;
  };
  /** A state change, sent at most every quarter second. */
  const set = (next: SessionState, change: { tool?: string; waiting?: SessionWaiting } = {}) => {
    state = next;
    tool = change.tool;
    waiting = change.waiting;
    stateTimer ??= setTimeout(sendState, STATE_EVERY);
  };
  const busy = () => set(running ? 'thinking' : failed ? 'failed' : 'idle');

  const connect = async (mine: number) => {
    if (!socket || noChannel || mine !== generation) return;
    try {
      const opened = await ipcChannel(socket, LIVE_CHANNEL);
      if (mine !== generation) return void opened?.close();
      // A MyPi from before 0.18 has no live channel: this session simply is not listed live.
      if (!opened) return void (noChannel = true);
      channel = opened;
      wait = 500;
      sentState = '';
      opened.onFrame((frame) => onFrame(frame, mine));
      opened.onClose(() => {
        if (channel === opened) channel = null;
        // Most often a hand-over: the new background service already answers.
        wait = 100;
        if (mine === generation) later(mine);
      });
      const first = hello();
      if (first) opened.send(first);
      sendState();
    } catch {
      later(mine);
    }
  };
  /** Try again soon: the background service is restarting, or handing over to a new one. */
  const later = (mine: number) => {
    clearTimeout(retry);
    retry = setTimeout(() => void connect(mine), wait);
    retry.unref?.();
    wait = Math.min(wait * 2, 30_000);
  };
  // Messages typed from a browser: delivered as if typed here, each once.
  const delivered = new Map<string, string>();
  const held: { frame: Frame; text: string; from: string; at: number }[] = [];
  let compacting = false;
  const waitingInput: { text: string; resolve: (seen: boolean) => void }[] = [];
  const reply = (frame: Frame, fields: Record<string, unknown>) =>
    channel?.send({ type: 'reply', id: frame.id, ...fields });
  /** A line for the person at the terminal (none headless: a browser started it, and has it). */
  const say = (text: string) => {
    try {
      if (ctx?.hasUI && ctx.mode === 'tui') ctx.ui.notify(text, 'info');
    } catch {
      /* replaced meanwhile */
    }
  };
  const remember = (clientId: string, disposition: string) => {
    delivered.set(clientId, disposition);
    if (delivered.size > 100) delivered.delete(delivered.keys().next().value!);
  };
  const deliver = async (frame: Frame, text: string, from: string) => {
    say(`From the dashboard (${from}): ${short(text, 80)}`);
    const seen = new Promise<boolean>((resolve) => {
      const entry = { text, resolve };
      waitingInput.push(entry);
      setTimeout(() => {
        const at = waitingInput.indexOf(entry);
        if (at >= 0) waitingInput.splice(at, 1);
        resolve(false);
      }, 3000);
    });
    try {
      // Always queued when the agent works; when idle it starts a turn either way.
      pi.sendUserMessage(text, { deliverAs: frame.deliverAs === 'steer' ? 'steer' : 'followUp' });
    } catch (error) {
      return reply(frame, { ok: false, error: short((error as Error).message, 200) });
    }
    if (!(await seen))
      return reply(frame, {
        ok: false,
        error: 'Pi did not take the message. Try again in a moment.',
      });
    const disposition = running ? 'queued' : 'started';
    remember(String(frame.clientId), disposition);
    reply(frame, { ok: true, disposition });
  };
  const onInput = (frame: Frame) => {
    const clientId = String(frame.clientId ?? '');
    const done = delivered.get(clientId);
    // The same message again (the page retried): its first answer, never a second delivery.
    if (done) return reply(frame, { ok: true, disposition: done });
    const text = plainText(String(frame.text ?? '')).trim();
    const from = short(frame.from, 60) || 'the dashboard';
    if (!text) return reply(frame, { ok: false, error: 'Nothing to send.' });
    // Pi takes no message while it compacts: held here until it is done.
    if (compacting) {
      held.push({ frame, text, from, at: Date.now() });
      remember(clientId, 'held');
      return reply(frame, { ok: true, disposition: 'held' });
    }
    void deliver(frame, text, from);
  };
  const release = () => {
    compacting = false;
    for (const item of held.splice(0))
      if (Date.now() - item.at < 120_000)
        void deliver({ ...item.frame, id: undefined } as unknown as Frame, item.text, item.from);
  };
  const approvals = registerApprovals(pi, {
    send: (frame) => channel?.send(frame) ?? false,
    connected: () => !!channel && !channel.closed,
    waiting: (label) =>
      label ? set('waiting', { waiting: { kind: 'approval', title: `Allow ${label}?` } }) : busy(),
    notice: say,
  });
  const onFrame = (frame: Frame, mine: number) => {
    if (mine !== generation || !ctx) return;
    try {
      if (frame.type === 'notice' && ctx.hasUI) ctx.ui.notify(short(frame.text, 300), 'warning');
      if (frame.type === 'input') onInput(frame);
      if (frame.type === 'abort') {
        say(`Stopped from the dashboard (${short(frame.from, 60) || 'the dashboard'}).`);
        ctx.abort();
        reply(frame, { ok: true });
      }
      if (frame.type === 'approvals') {
        approvals.set(frame.on === true, short(frame.from, 60) || 'the dashboard');
        approvals.idleSave(ctx);
        reply(frame, { ok: true });
      }
      if (frame.type === 'approve') reply(frame, approvals.answer(frame));
      if (frame.type === 'watch') {
        watching = frame.on === true;
        if (watching) snapshot();
        if (ctx.hasUI)
          ctx.ui.setStatus(
            'mypi-watch',
            watching
              ? `Watched from the dashboard${frame.by ? ` (${short(frame.by, 40)})` : ''}`
              : undefined,
          );
      }
    } catch {
      /* this session was replaced meanwhile */
    }
  };

  pi.on('session_start', (event, context) => {
    ctx = context;
    reason = event.reason;
    const mine = ++generation;
    running = false;
    failed = false;
    queued = 0;
    state = 'idle';
    void connect(mine);
  });
  pi.on('agent_start', () => {
    running = true;
    failed = false;
    set('thinking');
  });
  pi.on('tool_execution_start', (event) => {
    set('tool', { tool: toolLabel(event.toolName, event.args) });
    const args = JSON.stringify(event.args ?? {}, null, 2) ?? '';
    tools.set(event.toolCallId, {
      id: event.toolCallId,
      name: plainText(event.toolName),
      label: toolLabel(event.toolName, event.args),
      args: plainText(args.length > ARGS ? `${args.slice(0, ARGS)}…` : args),
      shownAt: 0,
    });
    changedTools.add(event.toolCallId);
    live();
  });
  pi.on('tool_execution_update', (event) => {
    const t = tools.get(event.toolCallId);
    if (!t || Date.now() - t.shownAt < TOOL_EVERY) return;
    t.shownAt = Date.now();
    t.tail = plainText(tail(partsOf(event.partialResult), TAIL));
    changedTools.add(t.id);
    live();
  });
  pi.on('tool_execution_end', (event) => {
    busy();
    const t = tools.get(event.toolCallId);
    if (t) {
      t.done = true;
      if (event.isError) t.error = true;
      t.tail = plainText(tail(partsOf(event.result), TAIL));
      changedTools.add(t.id);
      live();
    }
  });
  pi.on('ui_prompt_start', (event) =>
    set('waiting', {
      waiting: {
        // A dialog in the terminal is answered there; one in a dashboard session, from the page.
        kind: process.env.MYPI_SESSION_HOST ? 'dialog' : 'terminal',
        title: short(event.title ?? event.kind, 120),
      },
    }),
  );
  pi.on('ui_prompt_end', () => busy());
  pi.on('session_before_compact', () => {
    compacting = true;
    set('compacting');
  });
  pi.on('session_compact', () => {
    release();
    busy();
  });
  pi.on('session_compact_failed', () => {
    release();
    busy();
  });
  pi.on('input', (event) => {
    // A message from a browser reached Pi: its delivery is confirmed.
    if (event.source === 'extension') {
      const at = waitingInput.findIndex((w) => w.text === event.text);
      if (at >= 0) waitingInput.splice(at, 1)[0]!.resolve(true);
    }
    // Typed while the agent works: it waits in Pi's queue.
    if (event.streamingBehavior && running) {
      queued += 1;
      stateTimer ??= setTimeout(sendState, STATE_EVERY);
    }
  });
  pi.on('message_update', (event) => {
    const update = event.assistantMessageEvent as { type: string; delta?: string };
    if (update.type === 'text_delta' && update.delta) text += plainText(update.delta);
    else if (update.type === 'thinking_delta' && update.delta) thinking += plainText(update.delta);
    else return;
    live();
  });
  pi.on('message_start', (event) => {
    if (event.message.role === 'assistant') {
      text = '';
      thinking = '';
      sentText = 0;
      sentThinking = 0;
    }
    if (event.message.role === 'user' && queued > 0 && running) {
      queued -= 1;
      stateTimer ??= setTimeout(sendState, STATE_EVERY);
    }
  });
  pi.on('message_end', (event) => {
    const message = event.message as { role: string; stopReason?: string; errorMessage?: string };
    // A stop someone asked for is not an error (Pi 1.3.0 saves it as one: "...was aborted").
    if (
      message.role === 'assistant' &&
      message.stopReason === 'error' &&
      !/\baborted\b/i.test(message.errorMessage ?? '')
    )
      failed = true;
    // Saved by now (Pi writes it right after this event): the daemon reads it from the file, and
    // the page swaps what was live for the saved message. The file exists after the first one.
    const mine = generation;
    setTimeout(() => {
      if (mine !== generation || !channel || !ctx) return;
      try {
        const file = ctx.sessionManager.getSessionFile();
        flushLive();
        channel.send({
          type: 'commit',
          leaf: ctx.sessionManager.getLeafId(),
          ...(file && existsSync(file) ? { file } : {}),
        });
      } catch {
        /* replaced meanwhile */
      }
      if (message.role === 'assistant') {
        text = '';
        thinking = '';
        sentText = 0;
        sentThinking = 0;
      }
      if (message.role === 'toolResult') for (const [id, t] of tools) if (t.done) tools.delete(id);
    }, 0);
  });
  pi.on('agent_settled', () => {
    running = false;
    queued = 0;
    tools.clear();
    busy();
  });
  pi.on('session_shutdown', (event) => {
    // The next runtime (after /new, /resume, /fork, /reload) opens its own channel.
    reason = event.reason;
    generation++;
    clearTimeout(retry);
    clearTimeout(stateTimer);
    clearTimeout(liveTimer);
    stateTimer = undefined;
    liveTimer = undefined;
    watching = false;
    channel?.close();
    channel = null;
    ctx = null;
  });
}
