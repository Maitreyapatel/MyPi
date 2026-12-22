// Driving Codex (0.23): `codex app-server`, JSON-RPC lines over stdio, the protocol its editor
// extensions use. Threads start, resume and fork; turns start, steer and stop; approvals and
// usage arrive as requests and notifications (recorded samples: tests/fixtures/agents/codex-*).
//
// For runs MyPi starts to itself, Codex must use only MyPi's tools. Its own tools come with its
// features (a shell, a browser, apps, sub-agents, image generation, …), and new versions add
// more, so every feature that is on is turned off except a short list known to add no tool.
// Codex reaches MCP tools through its code runner in this version, so that one stays: a bare
// script host with no files, processes or network (probed for 0.163.0). Its writes are refused
// by a read-only sandbox, and approvals are never asked.
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { childEnv, isPrivateFolder, shortPrivateRoot, UserError } from '@mypi/shared';
import { scratchFolder } from './claude.js';
import { output } from './run.js';

/** Features that add no tool of Codex's own (or, for code mode, only reach MyPi's). */
const KEEP = new Set([
  'api_key_model_discovery',
  'auth_elicitation',
  'code_mode_host',
  'code_mode_interrupt',
  'compaction_image_budget',
  'content_item_kinds',
  'enable_request_compression',
  'fast_mode',
  'system_proxy_fallback',
  'tool_call_mcp_elicitation',
  'ultrafast_mode',
  'unbounded_connection_retries',
]);
/** `codex features list`: name, stage, on. */
export function parseFeatures(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 3 && /^[a-z0-9_]+$/.test(parts[0]!))
    .map((parts) => ({
      name: parts[0]!,
      stage: parts.slice(1, -1).join(' '),
      on: parts.at(-1) === 'true',
    }));
}
const featureCache = new Map<string, string[]>();
/** `--disable` for every feature that is on but not known to be harmless (cached per version). */
export async function codexFeaturesOff(command: string, env: NodeJS.ProcessEnv) {
  let stamp = command;
  try {
    stamp += `:${statSync(command).mtimeMs}`;
  } catch {
    /* gone */
  }
  let off = featureCache.get(stamp);
  if (!off) {
    const text = await output(command, ['features', 'list'], env, 20_000);
    if (!text)
      throw new UserError('Codex did not list its features, so MyPi cannot run it safely.');
    off = parseFeatures(text)
      .filter((f) => f.on && f.stage !== 'removed' && !KEEP.has(f.name))
      .map((f) => f.name);
    featureCache.set(stamp, off);
  }
  return off.flatMap((name) => ['--disable', name]);
}
/**
 * The app-server flags for a run MyPi starts to itself: its features off, only `mcp` as tools, and
 * the person's skills not listed (0.35). A `$name` in a message still brings that skill's text.
 */
export async function codexIsolated(
  command: string,
  env: NodeJS.ProcessEnv,
  mcp: { command: string; args: string[]; timeoutSec: number } | null,
) {
  const toml = (s: string) => JSON.stringify(s);
  const servers = mcp
    ? `{mypi={command=${toml(mcp.command)},args=[${mcp.args.map(toml).join(',')}],tool_timeout_sec=${mcp.timeoutSec},startup_timeout_sec=30}}`
    : '{}';
  return [
    ...(await codexFeaturesOff(command, env)),
    '-c',
    'web_search="disabled"',
    '-c',
    `mcp_servers=${servers}`,
    '-c',
    'skills.include_instructions=false',
  ];
}
/**
 * The folder MyPi's own Codex runs work in: one private, empty folder for all of them. Codex keeps
 * a list of folders it worked in; a new scratch folder per run would add one each time.
 */
export function codexWorkFolder() {
  const dir = join(shortPrivateRoot(), 'codex-work');
  if (!isPrivateFolder(dir)) throw new UserError(`${dir} is not private to this user.`);
  return dir;
}
type Json = Record<string, unknown>;
export interface CodexOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onNotification?: (method: string, params: Json) => void;
  /** A request from Codex (approvals): answer with a result. */
  onRequest?: (method: string, params: Json) => Promise<Json>;
  onExit?: (code: number | null) => void;
  /** Its error output, a line at a time (kept in the run's log; never shown to the agent). */
  onStderr?: (line: string) => void;
}
export class CodexServer {
  readonly child: ChildProcess;
  private next = 0;
  private waiting = new Map<number, { resolve: (r: Json) => void; reject: (e: Error) => void }>();
  exited = false;
  private constructor(readonly options: CodexOptions) {
    this.child = spawn(options.command, ['app-server', ...options.args], {
      cwd: options.cwd,
      env: childEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    if (options.onStderr)
      createInterface({ input: this.child.stderr! }).on('line', (l) => options.onStderr!(l));
    else this.child.stderr?.resume();
    this.child.stdin?.on('error', () => {});
    const gone = (code: number | null) => {
      if (this.exited) return;
      this.exited = true;
      for (const w of this.waiting.values()) w.reject(new UserError('Codex stopped.'));
      this.waiting.clear();
      options.onExit?.(code);
    };
    this.child.on('exit', gone);
    this.child.on('error', () => gone(null));
    createInterface({ input: this.child.stdout! }).on('line', (line) => this.line(line));
  }
  /** Start it and say hello. */
  static async start(options: CodexOptions) {
    const server = new CodexServer(options);
    await server.request('initialize', { clientInfo: { name: 'mypi', version: '0.23' } });
    server.notify('initialized');
    return server;
  }
  private write(message: unknown) {
    if (!this.exited && this.child.stdin?.writable)
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  private line(line: string) {
    let m: Json;
    try {
      m = JSON.parse(line) as Json;
    } catch {
      return;
    }
    const id = m.id as number | string | undefined;
    if (id !== undefined && typeof m.method === 'string') return void this.answer(id, m);
    if (id !== undefined) {
      const w = this.waiting.get(Number(id));
      this.waiting.delete(Number(id));
      if (!w) return;
      if (m.error)
        w.reject(new UserError(`Codex: ${String((m.error as Json).message ?? 'error')}`));
      else w.resolve((m.result ?? {}) as Json);
      return;
    }
    if (typeof m.method === 'string')
      this.options.onNotification?.(m.method, (m.params ?? {}) as Json);
  }
  private async answer(id: number | string, m: Json) {
    const result = this.options.onRequest
      ? await this.options
          .onRequest(String(m.method), (m.params ?? {}) as Json)
          .catch(() => ({ decision: 'decline' }))
      : { decision: 'decline' };
    this.write({ id, result });
  }
  request(method: string, params: Json = {}) {
    const id = ++this.next;
    return new Promise<Json>((resolve, reject) => {
      if (this.exited) return reject(new UserError('Codex stopped.'));
      this.waiting.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }
  notify(method: string, params?: Json) {
    this.write(params ? { method, params } : { method });
  }
  kill(signal: NodeJS.Signals = 'SIGTERM') {
    if (this.exited || !this.child.pid) return;
    try {
      process.kill(-this.child.pid, signal);
    } catch {
      this.child.kill(signal);
    }
  }
}
/** Usage from `thread/tokenUsage/updated` (Codex reports tokens, not cost). */
export function codexUsage(params: Json) {
  const total = ((params.tokenUsage as Json | undefined)?.total ?? {}) as Record<string, number>;
  return { input: total.inputTokens ?? 0, output: total.outputTokens ?? 0, cost: 0 };
}
/** The text of an agentMessage item. */
export const agentText = (item: Json) =>
  typeof item.text === 'string'
    ? item.text
    : (Array.isArray(item.content) ? item.content : [])
        .map((c) => String((c as Json).text ?? ''))
        .join('');
/** One answer from Codex, with no tools: learning, critic, summaries, spec review. */
export async function codexComplete(options: {
  command: string;
  model: string | null;
  system: string;
  user: string;
  /** Said in place of Codex's base instructions, which the person's config.toml may replace. */
  base?: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
}) {
  const scratch = scratchFolder();
  const env = { ...options.env, MYPI_HARNESS: '1' };
  let server: CodexServer | null = null;
  try {
    let usage = { input: 0, output: 0, cost: 0 };
    let text = '';
    let failed = '';
    let done: () => void = () => {};
    const finished = new Promise<void>((resolve) => (done = resolve));
    server = await CodexServer.start({
      command: options.command,
      args: await codexIsolated(options.command, env, null),
      cwd: codexWorkFolder(),
      env,
      onNotification: (method, params) => {
        if (method === 'thread/tokenUsage/updated') usage = codexUsage(params);
        if (method === 'item/completed') {
          const item = (params.item ?? {}) as Json;
          if (item.type === 'agentMessage') text = agentText(item);
        }
        if (method === 'error') failed = String((params.error as Json | undefined)?.message ?? '');
        if (method === 'turn/completed') {
          const turn = (params.turn ?? {}) as Json;
          if (turn.status === 'failed')
            failed ||= String((turn.error as Json | undefined)?.message ?? 'the turn failed');
          done();
        }
      },
      onExit: () => done(),
    });
    const thread = await server.request('thread/start', {
      cwd: codexWorkFolder(),
      ephemeral: true,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions: options.system,
      ...(options.base ? { baseInstructions: options.base } : {}),
      ...(options.model ? { model: options.model } : {}),
    });
    const threadId = String((thread.thread as Json | undefined)?.id ?? '');
    await server.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: options.user }],
      effort: 'low',
    });
    const stop = () => server?.kill();
    const timer = setTimeout(stop, options.timeoutMs ?? 5 * 60_000);
    options.signal?.addEventListener('abort', stop, { once: true });
    await finished;
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
    if (failed) throw new UserError(`Codex: ${failed}`);
    if (!text) throw new UserError('Codex stopped without an answer.');
    return { text, usage };
  } finally {
    server?.kill();
    scratch.remove();
  }
}
