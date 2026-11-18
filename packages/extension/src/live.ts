// This Pi session's live channel to MyPi's background service (0.18): it says who the session is
// and keeps its state up to date, so the Sessions page lists it as live. Later milestones carry
// the live text while someone watches, and messages typed from a browser.
import { existsSync } from 'node:fs';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
  ipcChannel,
  LIVE_CHANNEL,
  LIVE_CHANNEL_VERSION,
  plainText,
  type Channel,
  type Frame,
  type SessionState,
  type SessionWaiting,
} from '@mypi/shared';

/** The MyPi release this extension belongs to (sent in its hello). */
const VERSION = '0.18.0';
const STATE_EVERY = 250;
const short = (value: unknown, max = 100) =>
  plainText(String(value ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
/** A tool call in a few words: `bash: npm test`, `edit: src/app.ts`. */
export function toolLabel(name: string, args: unknown): string {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const detail = a.command ?? a.path ?? a.file_path ?? a.pattern ?? a.query ?? '';
  return short(detail ? `${name}: ${String(detail)}` : name);
}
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
  const onFrame = (frame: Frame, mine: number) => {
    if (mine !== generation || !ctx) return;
    try {
      if (frame.type === 'notice' && ctx.hasUI) ctx.ui.notify(short(frame.text, 300), 'warning');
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
  pi.on('tool_execution_start', (event) =>
    set('tool', { tool: toolLabel(event.toolName, event.args) }),
  );
  pi.on('tool_execution_end', () => busy());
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
  pi.on('session_before_compact', () => set('compacting'));
  pi.on('session_compact', () => busy());
  pi.on('session_compact_failed', () => busy());
  pi.on('input', (event) => {
    // Typed while the agent works: it waits in Pi's queue.
    if (event.streamingBehavior && running) {
      queued += 1;
      stateTimer ??= setTimeout(sendState, STATE_EVERY);
    }
  });
  pi.on('message_start', (event) => {
    if (event.message.role === 'user' && queued > 0 && running) {
      queued -= 1;
      stateTimer ??= setTimeout(sendState, STATE_EVERY);
    }
  });
  pi.on('message_end', (event) => {
    const message = event.message as { role: string; stopReason?: string };
    if (message.role === 'assistant' && message.stopReason === 'error') failed = true;
    // The file exists after the first message: say so (once), so its history can be read.
    const mine = generation;
    setTimeout(() => {
      if (mine !== generation || !channel) return;
      const frame = hello();
      if (frame?.file) {
        channel.send(frame);
        sendState();
      }
    }, 0);
  });
  pi.on('agent_settled', () => {
    running = false;
    queued = 0;
    busy();
  });
  pi.on('session_shutdown', (event) => {
    // The next runtime (after /new, /resume, /fork, /reload) opens its own channel.
    reason = event.reason;
    generation++;
    clearTimeout(retry);
    clearTimeout(stateTimer);
    stateTimer = undefined;
    channel?.close();
    channel = null;
    ctx = null;
  });
}
