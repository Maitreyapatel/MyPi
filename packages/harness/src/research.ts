// A research agent run by Claude Code or Codex (0.23): the agent thinks, MyPi acts. It is a drop-in
// for runAgent (the Pi SDK): the same options, the same result, so the coordinator, lanes, keep
// rules and every 0.21 safeguard stay as they are.
//
// The agent's own tools are off. It gets exactly the tools Pi would (confined reads and edits,
// commands in MyPi's sandbox, submit, past experiments, ask the owner) through the private tool
// bridge. Its program runs in an empty scratch folder with its own sign-in, and runs no code of the
// experiment. None of the person's settings, hooks or other MCP servers load, and nothing is saved
// in its history, so MyPi's runs never show up as the person's sessions or get learned.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  providerLimit,
  type AgentActivity,
  type AgentOptions,
  type AgentResult,
} from '@mypi/research';
import { AGENTS, redact, truncate, UserError, type OtherAgent } from '@mypi/shared';
import { ToolBridge, type BridgeTool } from './bridge.js';
import {
  ClaudeProcess,
  claudeIsolated,
  claudeUsage,
  NO_FILE_MENTIONS,
  scratchFolder,
} from './claude.js';
import { agentText, CodexServer, codexIsolated, codexUsage, codexWorkFolder } from './codex.js';
import { detect } from './detect.js';
import { PiTranscript } from './transcript.js';

export interface CliAgentDeps {
  /** How to start MyPi again (`mypi`, or node and its entry): its relay serves the tools. */
  launcher: string[];
  env?: NodeJS.ProcessEnv;
}
const QUIET_NOTE = 'You have been quiet for a while. Finish now with what you have.';
const HOW =
  'You work only through the tools you were given. Paths are relative to the project folder they work in; you have no other way to read or change files or to run commands.';
const argSummary = (args: Record<string, unknown>) => {
  const main = args.command ?? args.path ?? args.query ?? args.hypothesis ?? args.question ?? '';
  return truncate(String(main).replace(/\s+/g, ' '), 200);
};
/** `low` → Claude Code's `--effort low`; Pi's `off` and unknown levels leave its default. */
const effort = (reasoning: string) =>
  ['low', 'medium', 'high', 'xhigh', 'max'].includes(reasoning) ? reasoning : null;

export async function runCliAgent(
  agent: OtherAgent,
  options: AgentOptions,
  deps: CliAgentDeps,
): Promise<AgentResult> {
  const env = { ...(deps.env ?? process.env), MYPI_HARNESS: '1' };
  const status = await detect(agent, env);
  if (!status.installed || !status.can.run)
    throw new UserError(status.why ?? `${AGENTS[agent].label} cannot run here.`);
  const result: AgentResult = {
    usage: { input: 0, output: 0, cost: 0 },
    log: [],
    error: null,
    timedOut: false,
    rateLimited: false,
    limit: null,
    softLimits: 0,
    stuck: false,
    toolCalls: 0,
    sessionFile: null,
  };
  const note = (line: string) => {
    const clean = redact(line);
    result.log.push(clean);
    options.onLog?.(clean);
  };
  const activity = (kind: AgentActivity['kind'], text: string) =>
    options.onActivity?.({ kind, text: redact(text) });
  let transcript: PiTranscript | null = null;
  if (options.sessionDir) {
    mkdirSync(options.sessionDir, { recursive: true });
    const file = join(
      options.sessionDir,
      `${new Date().toISOString().replace(/[:.]/g, '-')}_${agent}-${randomBytes(4).toString('hex')}.jsonl`,
    );
    transcript = new PiTranscript(file, options.cwd);
    result.sessionFile = file;
  }
  // In the run's own folder for this agent (MyPi's state), never the project.
  const scratch = scratchFolder(`${agent}-`, options.scratch);
  const system = join(scratch.dir, 'system.md');
  writeFileSync(system, `${options.system}\n\n${HOW}`);
  let lastEvent = Date.now();
  let stopped = false;
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const bridge = await ToolBridge.open({
    dir: join(scratch.dir, 'bridge'),
    tools: options.tools as unknown as BridgeTool[],
    ...(options.maxToolCalls ? { maxCalls: options.maxToolCalls } : {}),
    onCall: (call) => {
      lastEvent = Date.now();
      result.toolCalls++;
      const args = argSummary(call.args);
      note(`tool ${call.name}: ${args}`);
      activity('tool', `${call.name}${args ? `: ${args}` : ''}`);
      transcript?.toolCall(call.id, call.name, call.args);
    },
    onResult: (r) => {
      lastEvent = Date.now();
      if (r.error) note(`  ✗ ${r.name} failed`);
      transcript?.toolResult(r.id, r.name, r.text, r.error, r.details);
      if (r.error && /^Too many tool calls/.test(r.text)) {
        note(`stopped: more than ${options.maxToolCalls} tool calls`);
        stop();
      }
      // Submitted (or withdrawn, or the wake ended): stop it once the result is back.
      if (bridge.ended) setTimeout(() => stop(), 1000);
    },
  });
  /** What to do when a turn ends: deliver waiting notes, nudge once, or be done. */
  let nudged = false;
  const nextTurn = (): string | null => {
    if (stopped || bridge.ended || result.error || options.signal?.aborted) return null;
    const notes = bridge.takeNotes();
    if (notes.length) return notes.join('\n\n');
    if (options.nudge && options.done && !options.done() && !nudged) {
      nudged = true;
      return options.nudge;
    }
    return null;
  };
  const fail = (message: string) => {
    result.error ??= message;
    result.limit ??= providerLimit(message);
    if (result.limit) result.rateLimited = true;
  };
  const said = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    note(`agent: ${truncate(clean, 1200)}`);
    activity('said', truncate(clean.replace(/\s+/g, ' '), 200));
    transcript?.assistant(clean);
  };
  let stop: () => void = () => {};
  const relay = (socket: string) => ({
    command: deps.launcher[0]!,
    args: [...deps.launcher.slice(1), 'mcp-relay', socket],
  });
  try {
    if (agent === 'claude-code') {
      const mcp = join(scratch.dir, 'mcp.json');
      const r = relay(bridge.socket);
      writeFileSync(
        mcp,
        JSON.stringify({
          mcpServers: { mypi: { type: 'stdio', command: r.command, args: r.args, env: {} } },
        }),
      );
      const level = effort(options.model.reasoning);
      const proc = new ClaudeProcess({
        command: status.installed,
        args: [
          ...claudeIsolated({ model: modelOf(options), system, mcp }),
          ...(level ? ['--effort', level] : []),
        ],
        cwd: scratch.dir,
        env: { ...env, MCP_TOOL_TIMEOUT: String(Math.max(60_000, options.timeoutMs)) },
        set: NO_FILE_MENTIONS,
        onEvent: (event) => {
          lastEvent = Date.now();
          if (event.type === 'system' && event.subtype === 'init') {
            // Its own tools must be off: only MyPi's may be offered, else stop before any call.
            const tools = Array.isArray(event.tools) ? event.tools.map(String) : [];
            const own = tools.filter((t) => !t.startsWith('mcp__mypi__'));
            if (own.length) {
              fail(
                `Claude Code offered its own tools (${own.slice(0, 5).join(', ')}); MyPi stopped it.`,
              );
              stop();
            }
          } else if (event.type === 'assistant') {
            const message = (event.message ?? {}) as { content?: unknown[] };
            for (const part of (message.content ?? []) as Record<string, unknown>[]) {
              if (part.type === 'text') said(String(part.text ?? ''));
              else if (part.type === 'thinking') activity('thinking', 'thinking…');
            }
          } else if (event.type === 'rate_limit_event') {
            const info = (event.rate_limit_info ?? {}) as Record<string, unknown>;
            if (info.status === 'allowed_warning' && !result.softLimits) result.softLimits++;
            else if (info.status && info.status !== 'allowed' && info.status !== 'allowed_warning')
              result.limit = {
                hard: true,
                resetAt: Number(info.resetsAt) ? Number(info.resetsAt) * 1000 : null,
                message: `Claude Code usage limit (${String(info.rateLimitType ?? 'limit')})`,
              };
          } else if (event.type === 'result') {
            const usage = claudeUsage(event);
            result.usage.input += usage.input;
            result.usage.output += usage.output;
            result.usage.cost += usage.cost;
            // Stopped by MyPi after a submit (or a stop): that is not the agent failing.
            if (event.is_error && !stopped && !bridge.ended)
              fail(String(event.result ?? 'Claude Code failed'));
            const next = nextTurn();
            if (next) {
              transcript?.user(next);
              proc.send(next);
            } else proc.end();
          }
        },
        onStderr: (line) =>
          process.env.MYPI_AGENT_DEBUG && process.stderr.write(`[claude] ${line}\n`),
        onExit: (code) => {
          if (!stopped && code && !result.error && !bridge.ended)
            fail(`Claude Code stopped (exit ${code}).`);
          finish();
        },
      });
      stop = () => {
        if (stopped) return;
        stopped = true;
        void proc.interrupt();
        proc.end();
        setTimeout(() => proc.kill(), 5000).unref();
        setTimeout(() => proc.kill('SIGKILL'), 10_000).unref();
      };
      transcript?.user(options.prompt);
      proc.send(options.prompt);
    } else {
      const r = relay(bridge.socket);
      let thread = '';
      let usage = { input: 0, output: 0, cost: 0 };
      const server = await CodexServer.start({
        command: status.installed,
        args: await codexIsolated(status.installed, env, {
          ...r,
          timeoutSec: Math.ceil(Math.max(60_000, options.timeoutMs) / 1000),
        }),
        cwd: codexWorkFolder(),
        env,
        onNotification: (method, params) => {
          lastEvent = Date.now();
          if (method === 'item/completed') {
            const item = (params.item ?? {}) as Record<string, unknown>;
            if (item.type === 'agentMessage') said(agentText(item));
            else if (item.type === 'reasoning') activity('thinking', 'thinking…');
          } else if (method === 'thread/tokenUsage/updated') usage = codexUsage(params);
          else if (method === 'account/rateLimits/updated') {
            const primary = ((params.rateLimits as Record<string, unknown> | undefined)?.primary ??
              {}) as Record<string, unknown>;
            if (Number(primary.usedPercent) >= 90 && !result.softLimits) result.softLimits++;
          } else if (method === 'error') {
            const error = (params.error ?? {}) as Record<string, unknown>;
            if (params.willRetry === true) {
              if (providerLimit(String(error.message ?? ''))) result.softLimits++;
            } else if (!stopped && !bridge.ended) fail(String(error.message ?? 'Codex failed'));
          } else if (method === 'turn/completed') {
            const turn = (params.turn ?? {}) as Record<string, unknown>;
            if (turn.status === 'failed' && !stopped && !bridge.ended)
              fail(
                String(
                  (turn.error as Record<string, unknown> | undefined)?.message ?? 'Codex failed',
                ),
              );
            const next = nextTurn();
            if (next) {
              transcript?.user(next);
              void server
                .request('turn/start', { threadId: thread, input: [{ type: 'text', text: next }] })
                .catch((e: unknown) => {
                  fail(String(e));
                  stop();
                });
            } else stop();
          }
        },
        onExit: () => finish(),
      });
      stop = () => {
        if (stopped) return;
        stopped = true;
        result.usage.input += usage.input;
        result.usage.output += usage.output;
        server.kill();
        setTimeout(() => server.kill('SIGKILL'), 5000).unref();
      };
      const started = await server.request('thread/start', {
        cwd: codexWorkFolder(),
        ephemeral: true,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        developerInstructions: `${options.system}\n\n${HOW}`,
        ...(modelOf(options) ? { model: modelOf(options) } : {}),
      });
      thread = String((started.thread as Record<string, unknown> | undefined)?.id ?? '');
      transcript?.user(options.prompt);
      await server.request('turn/start', {
        threadId: thread,
        input: [{ type: 'text', text: options.prompt }],
        ...(effort(options.model.reasoning) ? { effort: effort(options.model.reasoning) } : {}),
      });
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    stop();
    finish();
  }
  const timer = setTimeout(() => {
    result.timedOut = true;
    note('stopped: out of time');
    stop();
  }, options.timeoutMs);
  let nudgedQuiet = 0;
  const quiet = options.quietMs
    ? setInterval(() => {
        if (bridge.running > 0) return (lastEvent = Date.now());
        const idle = Date.now() - Math.max(lastEvent, bridge.lastActivity);
        if (!nudgedQuiet && idle > options.quietMs!) {
          nudgedQuiet = Date.now();
          activity('quiet', 'quiet for a while; nudged');
          bridge.steer(QUIET_NOTE);
        } else if (nudgedQuiet && Date.now() - nudgedQuiet > 180_000 && idle > options.quietMs!) {
          result.stuck = true;
          note('stopped: no activity after a nudge');
          stop();
        }
      }, 15_000)
    : undefined;
  const abort = () => stop();
  options.signal?.addEventListener('abort', abort, { once: true });
  // Notes, owner answers and the stop note reach the agent with its next tool result, or as the
  // next turn when it ends one first (never both).
  options.onStart?.({
    steer: (text) => bridge.steer(text),
    abort,
    sessionFile: result.sessionFile,
  });
  await finished;
  clearTimeout(timer);
  if (quiet) clearInterval(quiet);
  options.signal?.removeEventListener('abort', abort);
  bridge.close();
  scratch.remove();
  if (result.limit) result.rateLimited = true;
  return result;
}
/** The agent's model for this run (`claude-code/opus` → `opus`; `…/default`: its own choice). */
const modelOf = (options: AgentOptions) =>
  options.model.model && options.model.model !== 'default' ? options.model.model : null;
