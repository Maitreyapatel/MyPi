// `mypi session host --agent claude-code|codex` (internal, 0.23): runs one Claude Code or Codex
// session started (or continued) from a browser, in the project folder, until it is ended. There
// is no MyPi extension inside those programs, so this process speaks for the session on its live
// channel, the way the extension does for Pi: hello, state, what is in progress while watched,
// commit when the agent's own transcript has the new entry, and approval questions. It takes
// input, stop, approvals and answers from the background service. The session is a normal one of
// the person's: their settings, hooks (MyPi's notes with each prompt) and history apply.
import { randomUUID, createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { agentModel, ClaudeProcess, CodexServer, detect, type ClaudeEvent } from '@mypi/harness';
import {
  agentHomes,
  agentOwnId,
  AGENTS,
  childEnv,
  HOST_CHANNEL,
  ipcChannel,
  LIVE_CHANNEL,
  LIVE_CHANNEL_VERSION,
  plainText,
  toolLabel,
  type Channel,
  type Frame,
  type OtherAgent,
  type SessionState,
  type SessionWaiting,
} from '@mypi/shared';
import type { ResolvedContext } from './context.js';

export interface AgentHostOptions {
  /** MyPi's id for this session (`claude:<uuid>`, `codex:<id>`). */
  id: string;
  agent: OtherAgent;
  /** The agent's own id of a session to continue. */
  resume?: string | undefined;
  /** Continue it as a labelled copy (it may still be open in a terminal). */
  fork?: boolean;
  /** `claude-code/opus`, `codex/default`. */
  model?: string | undefined;
  approvals?: boolean;
}
const LOG_MAX = 1024 * 1024;
const ALONE = 24 * 3_600_000;
const STATE_EVERY = 250;
const LIVE_EVERY = 250;
const ARGS = 8 * 1024;
const approvalTimeout = () => Number(process.env.MYPI_APPROVAL_MS) || 10 * 60_000;
const lostAfter = () => Number(process.env.MYPI_APPROVAL_LOST_MS) || 60_000;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const tail = (text: string, max: number) => (text.length > max ? text.slice(-max) : text);
/** `mcp__mypi__memory_search` → `mypi: memory_search`. */
const shownName = (name: string) => {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]}: ${mcp[2]}` : name;
};
interface LiveTool {
  id: string;
  name: string;
  label: string;
  args: string;
  done?: boolean;
  error?: boolean;
}
interface Pending {
  hash: string;
  decide: (allow: boolean, why: string) => void;
}

export async function agentSessionHost(context: ResolvedContext, options: AgentHostOptions) {
  const dir = join(context.dirs.state, 'session-hosts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logFile = join(dir, `${options.id.replace(':', '-')}.log`);
  const log = (line: string) => {
    try {
      if (statSync(logFile).size > LOG_MAX) renameSync(logFile, `${logFile}.1`);
    } catch {
      /* no log yet */
    }
    appendFileSync(logFile, `${new Date().toISOString()} ${plainText(line).slice(0, 2000)}\n`, {
      mode: 0o600,
    });
  };
  const label = AGENTS[options.agent].label;
  const env = childEnv(process.env, { MYPI_SESSION_HOST: options.id });
  delete env.MYPI_PIDFILE;
  delete env.MYPI_AUTOSTART;
  const status = await detect(options.agent, env);
  if (!status.installed || !status.can.run) {
    log(`cannot start ${label}: ${status.why ?? 'not ready'}`);
    return 1;
  }
  const cwd = process.cwd();
  const model = agentModel(options.model)?.model ?? null;

  // What the session is doing, as the Sessions page shows it.
  let state: SessionState = 'starting';
  let tool: string | undefined;
  let waiting: SessionWaiting | undefined;
  let queued = 0;
  let running = false;
  let sentState = '';
  let stateTimer: ReturnType<typeof setTimeout> | undefined;
  let watching = false;
  let text = '';
  let thinking = '';
  let sentText = 0;
  let sentThinking = 0;
  const tools = new Map<string, LiveTool>();
  const changedTools = new Set<string>();
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let file: string | null = null;
  let agentSession: string | null = null;
  let channel: Channel | null = null;
  let hostChannel: Channel | null = null;
  let approvals = options.approvals === true;
  const pending = new Map<string, Pending>();
  const delivered = new Map<string, string>();

  const send = (frame: Frame) => channel?.send(frame) ?? false;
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
    if (key !== sentState && send(frame)) sentState = key;
  };
  const set = (next: SessionState, change: { tool?: string; waiting?: SessionWaiting } = {}) => {
    state = next;
    tool = change.tool;
    waiting = change.waiting;
    stateTimer ??= setTimeout(sendState, STATE_EVERY);
  };
  const busy = () => set(running ? 'thinking' : 'idle');
  const toolFrame = (t: LiveTool) => ({
    id: t.id,
    name: t.name,
    label: t.label,
    args: t.args,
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
  const snapshot = () =>
    send({
      ...stateFrame(),
      type: 'snapshot',
      text: tail(text, 64 * 1024),
      thinking: tail(thinking, 16 * 1024),
      tools: [...tools.values()].filter((t) => !t.done).map(toolFrame),
    });
  const toolStarted = (id: string, name: string, input: unknown) => {
    const shown = plainText(shownName(name));
    const args = JSON.stringify(input ?? {}, null, 2) ?? '';
    const t: LiveTool = {
      id,
      name: shown,
      label: toolLabel(shown, input),
      args: plainText(args.length > ARGS ? `${args.slice(0, ARGS)}…` : args),
    };
    tools.set(id, t);
    changedTools.add(id);
    set('tool', { tool: t.label });
    live();
  };
  const toolEnded = (id: string, error = false) => {
    const t = tools.get(id);
    if (t) {
      t.done = true;
      if (error) t.error = true;
      changedTools.add(id);
      live();
    }
    busy();
  };

  /** The agent's own transcript (Claude Code's appears with the first message). */
  const findFile = () => {
    if (file || options.agent !== 'claude-code') return file;
    const own = agentOwnId(options.id);
    const root = agentHomes(env)['claude-code'].sessions;
    try {
      for (const folder of readdirSync(root)) {
        const path = join(root, folder, `${own}.jsonl`);
        try {
          if (statSync(path).isFile()) return (file = path);
        } catch {
          /* not in this folder */
        }
      }
    } catch {
      /* no projects folder yet */
    }
    return null;
  };
  const sizeOf = () => {
    try {
      return file ? statSync(file).size : 0;
    } catch {
      return 0;
    }
  };
  /**
   * Saved: tell the background service once the transcript has grown past where it was, so the
   * page never loses live text before the saved copy is there (Claude Code writes a moment later).
   */
  const commit = () => {
    const before = sizeOf();
    const started = Date.now();
    const check = () => {
      findFile();
      if (file && (sizeOf() > before || Date.now() - started > 1500)) {
        flushLive();
        send({ type: 'commit', file });
        text = '';
        thinking = '';
        sentText = 0;
        sentThinking = 0;
        for (const [id, t] of tools) if (t.done) tools.delete(id);
        return;
      }
      if (Date.now() - started < 3000) setTimeout(check, 100).unref();
    };
    setTimeout(check, 50).unref();
  };

  /** An approval question to the page; nothing answering means no. */
  const ask = (call: string, name: string, input: unknown) =>
    new Promise<{ allow: boolean; why: string }>((resolve) => {
      if (!approvals) return resolve({ allow: true, why: 'Approvals are off.' });
      const id = randomUUID();
      const raw = JSON.stringify(input ?? {}, null, 2) ?? '{}';
      const args = plainText(raw.length > ARGS ? raw.slice(0, ARGS) : raw);
      const shown = shownName(name);
      const label = toolLabel(shown, input);
      const timers: ReturnType<typeof setTimeout>[] = [];
      let settled = false;
      const decide = (allow: boolean, why: string) => {
        if (settled) return;
        settled = true;
        for (const t of timers) clearTimeout(t);
        pending.delete(id);
        busy();
        send({ type: 'approval-done', approval: id, allow, why });
        resolve({ allow, why });
      };
      pending.set(id, { hash: hash(args), decide });
      set('waiting', { waiting: { kind: 'approval', title: `Allow ${label}?` } });
      send({
        type: 'approval',
        approval: id,
        call,
        tool: shown,
        label,
        args,
        cut: raw.length > ARGS,
        hash: hash(args),
        until: Date.now() + approvalTimeout(),
      });
      timers.push(setTimeout(() => decide(false, 'No answer in time.'), approvalTimeout()));
      let gone = 0;
      const check = setInterval(() => {
        if (channel && !channel.closed) return void (gone = 0);
        gone += 1000;
        if (gone >= lostAfter()) decide(false, 'The dashboard could not be reached.');
      }, 1000);
      timers.push(check as unknown as ReturnType<typeof setTimeout>);
    });

  // The agent's program.
  let claude: ClaudeProcess | null = null;
  let codex: CodexServer | null = null;
  let thread = '';
  let turnId = '';
  const waitingTurns: string[] = [];
  let exited: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => (exited = resolve));
  const startTurn = (message: string) => {
    running = true;
    set('thinking');
    if (claude) return claude.send(message);
    void codex
      ?.request('turn/start', {
        threadId: thread,
        input: [{ type: 'text', text: message }],
        approvalPolicy: approvals ? 'untrusted' : 'never',
      })
      .then((r) => (turnId = String((r.turn as Record<string, unknown> | undefined)?.id ?? '')))
      .catch((e: unknown) => log(`turn failed to start: ${String(e)}`));
  };
  if (options.agent === 'claude-code') {
    const own = agentOwnId(options.id);
    const args = [
      ...(options.resume
        ? [
            '--resume',
            options.resume,
            ...(options.fork ? ['--fork-session', '--session-id', own] : []),
          ]
        : ['--session-id', own]),
      '--permission-prompt-tool',
      'stdio',
      '--permission-mode',
      'default',
      '--include-partial-messages',
      ...(model ? ['--model', model] : []),
    ];
    claude = new ClaudeProcess({
      command: status.installed,
      args,
      cwd,
      env,
      onStderr: (line) => log(`claude: ${line}`),
      onEvent: (event: ClaudeEvent) => {
        if (event.type === 'system' && event.subtype === 'init') return busy();
        if (event.type === 'stream_event') {
          const inner = (event.event ?? {}) as Record<string, unknown>;
          const delta = (inner.delta ?? {}) as Record<string, unknown>;
          if (inner.type === 'content_block_delta' && delta.type === 'text_delta') {
            text += plainText(String(delta.text ?? ''));
            live();
          } else if (inner.type === 'content_block_delta' && delta.type === 'thinking_delta') {
            thinking += plainText(String(delta.thinking ?? ''));
            live();
          }
          return;
        }
        if (event.type === 'assistant') {
          const parts = ((event.message as Record<string, unknown> | undefined)?.content ??
            []) as Record<string, unknown>[];
          for (const part of parts)
            if (part.type === 'tool_use')
              toolStarted(String(part.id), String(part.name), part.input);
          return commit();
        }
        if (event.type === 'user') {
          const content = (event.message as Record<string, unknown> | undefined)?.content;
          for (const part of (Array.isArray(content) ? content : []) as Record<string, unknown>[])
            if (part.type === 'tool_result')
              toolEnded(String(part.tool_use_id), part.is_error === true);
          if (queued > 0 && typeof content === 'string') queued--;
          return commit();
        }
        if (event.type === 'result') {
          running = false;
          queued = 0;
          tools.clear();
          busy();
          commit();
        }
      },
      onPermission: async (request) => {
        const answer = await ask(request.toolUseId, request.tool, request.input);
        return answer.allow ? { allow: true } : { allow: false, message: answer.why };
      },
      onExit: (code) => {
        log(`${label} exited (${code ?? 'signal'})`);
        exited(code ?? 0);
      },
    });
    agentSession = options.id;
    // Claude Code says nothing until its first message: it is ready for one now.
    busy();
    // A continued session (or its copy) has a transcript from the start: tell MyPi where.
    if (options.resume) {
      const started = Date.now();
      const look = setInterval(() => {
        if (findFile() && channel) {
          send({ type: 'commit', file });
          clearInterval(look);
        } else if (Date.now() - started > 15_000) clearInterval(look);
      }, 200);
      look.unref();
    }
  } else {
    codex = await CodexServer.start({
      command: status.installed,
      args: [],
      cwd,
      env,
      onStderr: (line) => log(`codex: ${line}`),
      onNotification: (method, params) => {
        const item = (params.item ?? {}) as Record<string, unknown>;
        if (method === 'turn/started') {
          running = true;
          return set('thinking');
        }
        if (method === 'item/started') {
          if (item.type === 'agentMessage') {
            text = '';
            sentText = 0;
          } else if (item.type === 'commandExecution')
            toolStarted(String(item.id), 'bash', {
              command: String(item.command ?? '').replace(/^\/bin\/bash -lc '(.*)'$/s, '$1'),
            });
          else if (item.type === 'fileChange')
            toolStarted(String(item.id), 'edit', {
              path: (Array.isArray(item.changes) ? item.changes : [])
                .map((c) => String((c as Record<string, unknown>).path ?? ''))
                .join(', '),
            });
          else if (item.type === 'mcpToolCall')
            toolStarted(
              String(item.id),
              `mcp__${String(item.server)}__${String(item.tool)}`,
              item.arguments,
            );
          return;
        }
        if (method === 'item/agentMessage/delta') {
          text += plainText(String(params.delta ?? ''));
          return live();
        }
        if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
          thinking += plainText(String(params.delta ?? ''));
          return live();
        }
        if (method === 'item/completed') {
          if (tools.has(String(item.id)))
            toolEnded(String(item.id), item.status === 'failed' || item.status === 'declined');
          if (item.type === 'userMessage' && queued > 0) queued--;
          return commit();
        }
        if (method === 'turn/completed') {
          running = false;
          tools.clear();
          busy();
          commit();
          const next = waitingTurns.shift();
          if (next !== undefined) {
            queued = Math.max(0, queued - 1);
            startTurn(next);
          }
        }
      },
      onRequest: async (method, params) => {
        if (!/requestApproval$/.test(method)) return { decision: 'decline' };
        const input =
          method === 'item/commandExecution/requestApproval'
            ? { command: String(params.command ?? '').replace(/^\/bin\/bash -lc '(.*)'$/s, '$1') }
            : { path: String(params.grantRoot ?? params.reason ?? 'files') };
        const name = method === 'item/commandExecution/requestApproval' ? 'bash' : 'edit';
        const answer = await ask(String(params.itemId ?? ''), name, input);
        return { decision: answer.allow ? 'accept' : 'decline' };
      },
      onExit: (code) => {
        log(`${label} exited (${code ?? 'signal'})`);
        exited(code ?? 0);
      },
    });
    const opened = options.resume
      ? await codex.request(options.fork ? 'thread/fork' : 'thread/resume', {
          threadId: options.resume,
        })
      : await codex.request('thread/start', {
          cwd,
          sandbox: 'workspace-write',
          approvalPolicy: approvals ? 'untrusted' : 'never',
          threadSource: 'user',
          ...(model ? { model } : {}),
        });
    const t = (opened.thread ?? {}) as Record<string, unknown>;
    thread = String(t.id ?? '');
    file = typeof t.path === 'string' && t.path ? t.path : null;
    agentSession = `codex:${thread}`;
    busy();
  }
  log(
    `started ${label} for ${options.id}${options.resume ? ` (${options.fork ? 'a copy of' : 'continuing'} ${options.resume})` : ''}`,
  );

  const hello = (): Frame => ({
    type: 'hello',
    v: LIVE_CHANNEL_VERSION,
    session: options.id,
    file: findFile(),
    cwd,
    mode: options.agent === 'claude-code' ? 'stream-json' : 'app-server',
    pid: process.pid,
    model: options.model ?? `${options.agent}/default`,
    reason: options.resume ? (options.fork ? 'fork' : 'resume') : 'startup',
    via: 'dashboard',
    host: options.id,
    trusted: true,
    version: status.version ?? '',
    agent: options.agent,
    ...(agentSession && agentSession !== options.id ? { agentSession } : {}),
  });
  const reply = (frame: Frame, fields: Record<string, unknown>) =>
    send({ type: 'reply', id: frame.id, ...fields });
  const onLive = (frame: Frame) => {
    if (frame.type === 'input') {
      const clientId = String(frame.clientId ?? '');
      const seen = delivered.get(clientId);
      if (seen) return reply(frame, { ok: true, disposition: seen });
      const message = plainText(String(frame.text ?? '')).trim();
      if (!message) return reply(frame, { ok: false, error: 'Nothing to send.' });
      let disposition = running ? 'queued' : 'started';
      if (codex && running && frame.deliverAs === 'steer' && turnId) {
        void codex.request('turn/steer', {
          threadId: thread,
          expectedTurnId: turnId,
          input: [{ type: 'text', text: message }],
        });
        disposition = 'started';
      } else if (codex && running) {
        waitingTurns.push(message);
        queued++;
      } else if (claude && running) {
        claude.send(message);
        queued++;
      } else startTurn(message);
      delivered.set(clientId, disposition);
      if (delivered.size > 100) delivered.delete(delivered.keys().next().value!);
      stateTimer ??= setTimeout(sendState, STATE_EVERY);
      return reply(frame, { ok: true, disposition });
    }
    if (frame.type === 'abort') {
      waitingTurns.length = 0;
      queued = 0;
      if (claude) void claude.interrupt();
      else if (codex && turnId)
        void codex.request('turn/interrupt', { threadId: thread, turnId }).catch(() => {});
      return reply(frame, { ok: true });
    }
    if (frame.type === 'approvals') {
      approvals = frame.on === true;
      // Turned off: what waits is allowed (the person chose not to be asked).
      if (!approvals)
        for (const p of [...pending.values()]) p.decide(true, 'Approvals turned off.');
      return reply(frame, { ok: true });
    }
    if (frame.type === 'approve') {
      const p = pending.get(String(frame.approval ?? ''));
      if (!p) return reply(frame, { ok: false, error: 'That was already answered.' });
      if (frame.allow === true && frame.hash !== p.hash)
        return reply(frame, { ok: false, error: 'That is not what this computer asked about.' });
      const from = plainText(String(frame.from ?? 'the dashboard')).slice(0, 60);
      p.decide(
        frame.allow === true,
        frame.allow === true ? `Allowed from ${from}.` : `Blocked from ${from}.`,
      );
      return reply(frame, { ok: true });
    }
    if (frame.type === 'watch') {
      watching = frame.on === true;
      if (watching) snapshot();
    }
  };
  let ending = false;
  const end = (why: string) => {
    if (ending) return;
    ending = true;
    log(`ending: ${why}`);
    for (const p of [...pending.values()]) p.decide(false, 'The session ended.');
    if (claude) {
      claude.end();
      setTimeout(() => claude?.kill(), 10_000).unref();
      setTimeout(() => claude?.kill('SIGKILL'), 15_000).unref();
    } else codex?.kill();
  };
  const onHost = (frame: Frame) => {
    const answer = (fields: Record<string, unknown>) =>
      hostChannel?.send({ type: 'reply', id: frame.id, ...fields });
    if (frame.type === 'stop') {
      onLive({ type: 'abort', id: undefined } as unknown as Frame);
      return answer({ ok: true });
    }
    if (frame.type === 'end') {
      answer({ ok: true });
      return end(plainText(String(frame.why ?? 'ended from the dashboard')));
    }
    if (frame.type === 'answer')
      return answer({ ok: false, error: `${label} asks no questions here.` });
  };
  // Both channels to the background service reconnect (a hand-over, a restart).
  let alone = Date.now();
  const keep = (
    kind: string,
    onFrame: (f: Frame) => void,
    first: () => Frame,
    assign: (c: Channel | null) => void,
  ) => {
    let wait = 200;
    const connect = async () => {
      if (ending) return;
      try {
        const opened = await ipcChannel(context.dirs.socket, kind);
        if (!opened) throw new Error(`no ${kind} channel here`);
        assign(opened);
        wait = 200;
        alone = Date.now();
        opened.onFrame(onFrame);
        opened.onClose(() => {
          assign(null);
          alone = Date.now();
          later();
        });
        opened.send(first());
        if (kind === LIVE_CHANNEL) {
          sentState = '';
          sendState();
        }
      } catch {
        if (Date.now() - alone > ALONE) return end('no background service for a day');
        later();
      }
    };
    const later = () => {
      if (ending) return;
      setTimeout(() => void connect(), wait).unref();
      wait = Math.min(wait * 2, 30_000);
    };
    void connect();
  };
  keep(
    HOST_CHANNEL,
    onHost,
    () => ({
      type: 'host-hello',
      session: options.id,
      pid: process.pid,
      piPid: claude?.child.pid ?? codex?.child.pid ?? 0,
    }),
    (c) => (hostChannel = c),
  );
  keep(LIVE_CHANNEL, onLive, hello, (c) => (channel = c));
  const code = await done;
  (hostChannel as Channel | null)?.send({ type: 'host-exit', session: options.id, code });
  (channel as Channel | null)?.close();
  (hostChannel as Channel | null)?.close();
  return code;
}
