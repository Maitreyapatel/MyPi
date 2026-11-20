// Ask MyPi and the research setup chat with Claude Code or Codex (0.23). The chat service drives a
// Pi session (prompt, subscribe, abort, dispose); this is the same shape around the other agents'
// programs, emitting the five Pi events the service reads. Tools are MyPi's (through the bridge, run
// in the daemon), so the show and open cards keep their details. One program per open chat, isolated
// as for research and never saved in its history; a chat opened again starts a new program with
// the earlier messages, read from MyPi's own transcript, as context.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelChoice } from '@mypi/research';
import { AGENTS, UserError, type OtherAgent } from '@mypi/shared';
import { ToolBridge, type BridgeTool } from './bridge.js';
import { ClaudeProcess, claudeIsolated, claudeUsage, scratchFolder } from './claude.js';
import { agentText, CodexServer, codexIsolated, codexWorkFolder } from './codex.js';
import { detect } from './detect.js';
import { PiTranscript } from './transcript.js';

/** Pi's session events, as far as the chat service reads them. */
type Listener = (event: never) => void;
export interface ChatSessionOptions {
  model: ModelChoice;
  cwd: string;
  system: string;
  tools: unknown[];
  sessionDir?: string | undefined;
  sessionFile?: string | undefined;
}
const HOW =
  'You work only through the tools you were given; you have no other way to read or change files or to run commands.';
/** The last messages of a transcript, as plain text for a new program to pick the chat up. */
export function earlierMessages(file: string, max = 20): string {
  if (!existsSync(file)) return '';
  const lines: string[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try {
      const entry = JSON.parse(line) as {
        type?: string;
        message?: { role?: string; content?: unknown };
      };
      const m = entry.message;
      if (entry.type !== 'message' || !m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      const text = (Array.isArray(m.content) ? m.content : [])
        .map((p) =>
          (p as { type?: string }).type === 'text'
            ? String((p as { text?: unknown }).text ?? '')
            : '',
        )
        .join('')
        .replace(/<mypi-context>[\s\S]*?<\/mypi-context>\s*/g, '')
        .trim();
      if (text) lines.push(`${m.role === 'user' ? 'Person' : 'You'}: ${text.slice(0, 2000)}`);
    } catch {
      /* not a message */
    }
  }
  return lines.slice(-max).join('\n\n');
}
export class AgentChatSession {
  sessionFile: string | undefined;
  private listeners = new Set<Listener>();
  private transcript: PiTranscript | null = null;
  private bridge: ToolBridge | null = null;
  private scratch: ReturnType<typeof scratchFolder> | null = null;
  private claude: ClaudeProcess | null = null;
  private codex: CodexServer | null = null;
  private thread = '';
  private turnId = '';
  private earlier = '';
  private turnDone: (() => void) | null = null;
  private turnText = '';
  private turnUsage = { input: 0, output: 0, cost: 0 };
  private turnError: string | null = null;
  private constructor(
    readonly agent: OtherAgent,
    private options: ChatSessionOptions,
    private deps: { launcher: string[]; env: NodeJS.ProcessEnv; command: string },
  ) {}
  static async create(
    agent: OtherAgent,
    options: ChatSessionOptions,
    deps: { launcher: string[]; env?: NodeJS.ProcessEnv },
  ) {
    const env = { ...(deps.env ?? process.env), MYPI_HARNESS: '1' };
    const status = await detect(agent, env);
    if (!status.installed || !status.can.run)
      throw new UserError(status.why ?? `${AGENTS[agent].label} cannot run here.`);
    const session = new AgentChatSession(agent, options, {
      ...deps,
      env,
      command: status.installed,
    });
    if (options.sessionFile && existsSync(options.sessionFile)) {
      session.sessionFile = options.sessionFile;
      session.earlier = earlierMessages(options.sessionFile);
      session.transcript = PiTranscript.append(options.sessionFile);
    } else if (options.sessionDir) {
      mkdirSync(options.sessionDir, { recursive: true, mode: 0o700 });
      const file = join(
        options.sessionDir,
        `${new Date().toISOString().replace(/[:.]/g, '-')}_${agent}.jsonl`,
      );
      session.transcript = new PiTranscript(file, options.cwd);
      session.sessionFile = file;
    }
    return session;
  }
  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: Record<string, unknown>) {
    for (const l of this.listeners) l(event as never);
  }
  private startMessage() {
    this.emit({ type: 'message_start', message: { role: 'assistant' } });
  }
  private delta(text: string) {
    if (!text) return;
    this.turnText += text;
    this.emit({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: text },
    });
  }
  private endTurn() {
    if (this.turnText.trim()) this.transcript?.assistant(this.turnText.trim());
    this.emit({
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: { ...this.turnUsage, cost: { total: this.turnUsage.cost } },
        stopReason: this.turnError ? 'error' : 'stop',
        ...(this.turnError ? { errorMessage: this.turnError } : {}),
      },
    });
    const done = this.turnDone;
    this.turnDone = null;
    done?.();
  }
  private async start() {
    if (this.claude || this.codex) return;
    this.scratch = scratchFolder(`chat-${this.agent}-`);
    this.bridge = await ToolBridge.open({
      dir: join(this.scratch.dir, 'bridge'),
      tools: this.options.tools as BridgeTool[],
      onCall: (call) => {
        this.emit({ type: 'tool_execution_start', toolName: call.name, args: call.args });
        this.transcript?.toolCall(call.id, call.name, call.args);
      },
      onResult: (r) => {
        this.emit({
          type: 'tool_execution_end',
          toolName: r.name,
          isError: r.error,
          result: { details: r.details },
        });
        this.transcript?.toolResult(r.id, r.name, r.text, r.error, r.details);
      },
    });
    const system = `${this.options.system}\n\n${HOW}`;
    const relay = {
      command: this.deps.launcher[0]!,
      args: [...this.deps.launcher.slice(1), 'mcp-relay', this.bridge.socket],
    };
    const model =
      this.options.model.model && this.options.model.model !== 'default'
        ? this.options.model.model
        : null;
    if (this.agent === 'claude-code') {
      const file = join(this.scratch.dir, 'system.md');
      writeFileSync(file, system);
      const mcp = join(this.scratch.dir, 'mcp.json');
      writeFileSync(
        mcp,
        JSON.stringify({ mcpServers: { mypi: { type: 'stdio', ...relay, env: {} } } }),
      );
      let lastMessage = '';
      this.claude = new ClaudeProcess({
        command: this.deps.command,
        args: [...claudeIsolated({ model, system: file, mcp }), '--include-partial-messages'],
        cwd: this.scratch.dir,
        env: this.deps.env,
        onEvent: (event) => {
          if (event.type === 'stream_event') {
            const inner = (event.event ?? {}) as Record<string, unknown>;
            if (inner.type === 'message_start') {
              const id = String((inner.message as Record<string, unknown> | undefined)?.id ?? '');
              if (id !== lastMessage) {
                lastMessage = id;
                this.startMessage();
              }
            }
            const delta = (inner.delta ?? {}) as Record<string, unknown>;
            if (inner.type === 'content_block_delta' && delta.type === 'text_delta')
              this.delta(String(delta.text ?? ''));
          } else if (event.type === 'result') {
            this.turnUsage = claudeUsage(event);
            if (event.is_error && !this.turnText) this.turnError = String(event.result ?? 'failed');
            this.endTurn();
          }
        },
        onExit: () => {
          if (this.turnDone) {
            this.turnError ??= `${AGENTS[this.agent].label} stopped.`;
            this.endTurn();
          }
          this.claude = null;
        },
      });
    } else {
      this.codex = await CodexServer.start({
        command: this.deps.command,
        args: await codexIsolated(this.deps.command, this.deps.env, { ...relay, timeoutSec: 600 }),
        cwd: codexWorkFolder(),
        env: this.deps.env,
        onNotification: (method, params) => {
          if (
            method === 'item/started' &&
            (params.item as Record<string, unknown>)?.type === 'agentMessage'
          )
            this.startMessage();
          else if (method === 'item/agentMessage/delta') this.delta(String(params.delta ?? ''));
          else if (method === 'item/completed') {
            const item = (params.item ?? {}) as Record<string, unknown>;
            // A message that came whole (no deltas streamed for it): send it now.
            if (item.type === 'agentMessage' && !this.turnText.endsWith(agentText(item)))
              this.delta(agentText(item));
          } else if (method === 'thread/tokenUsage/updated') {
            const last = ((params.tokenUsage as Record<string, unknown> | undefined)?.last ??
              {}) as Record<string, number>;
            this.turnUsage = {
              input: last.inputTokens ?? 0,
              output: last.outputTokens ?? 0,
              cost: 0,
            };
          } else if (method === 'turn/completed') {
            const turn = (params.turn ?? {}) as Record<string, unknown>;
            if (turn.status === 'failed')
              this.turnError = String(
                (turn.error as Record<string, unknown> | undefined)?.message ?? 'failed',
              );
            this.endTurn();
          }
        },
        onExit: () => {
          if (this.turnDone) {
            this.turnError ??= `${AGENTS[this.agent].label} stopped.`;
            this.endTurn();
          }
          this.codex = null;
        },
      });
      const thread = await this.codex.request('thread/start', {
        cwd: codexWorkFolder(),
        ephemeral: true,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        developerInstructions: system,
        ...(model ? { model } : {}),
      });
      this.thread = String((thread.thread as Record<string, unknown> | undefined)?.id ?? '');
    }
  }
  /** One turn: resolves when the agent has answered (or was stopped). */
  async prompt(text: string) {
    await this.start();
    this.transcript?.user(text);
    const first = this.earlier;
    this.earlier = '';
    const message = first
      ? `Earlier in this chat (for context; it continues now):\n\n${first}\n\n---\n\n${text}`
      : text;
    this.turnText = '';
    this.turnError = null;
    this.turnUsage = { input: 0, output: 0, cost: 0 };
    const done = new Promise<void>((resolve) => (this.turnDone = resolve));
    if (this.claude) this.claude.send(message);
    else if (this.codex) {
      const turn = await this.codex.request('turn/start', {
        threadId: this.thread,
        input: [{ type: 'text', text: message }],
      });
      this.turnId = String((turn.turn as Record<string, unknown> | undefined)?.id ?? '');
    }
    await done;
  }
  async abort() {
    if (this.claude) await this.claude.interrupt();
    else if (this.codex && this.turnId)
      await this.codex
        .request('turn/interrupt', { threadId: this.thread, turnId: this.turnId })
        .catch(() => {});
  }
  dispose() {
    this.claude?.end();
    this.claude?.kill();
    this.codex?.kill();
    this.bridge?.close();
    this.scratch?.remove();
    this.claude = null;
    this.codex = null;
  }
}
