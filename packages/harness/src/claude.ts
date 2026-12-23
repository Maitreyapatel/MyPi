// Driving Claude Code (0.23): `claude -p` with stream-json in and out, the way its own SDK does.
// One process takes many turns; MyPi writes user messages and control requests (initialize,
// interrupt) on stdin and reads events on stdout. Permission prompts arrive as `can_use_tool`
// control requests when `--permission-prompt-tool stdio` is given (recorded samples:
// tests/fixtures/agents/claude-code-2.1.327).
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { childEnv, UserError } from '@mypi/shared';

export type ClaudeEvent = Record<string, unknown> & { type: string };
export interface ClaudeOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Variables of Claude Code's own to set: those in `env` are left out (`childEnv`). */
  set?: Record<string, string>;
  onEvent?: (event: ClaudeEvent) => void;
  /** A permission prompt: allow (with the input to run) or deny (with why). */
  onPermission?: (request: {
    tool: string;
    input: Record<string, unknown>;
    description: string;
    toolUseId: string;
  }) => Promise<
    { allow: true; input?: Record<string, unknown> } | { allow: false; message: string }
  >;
  onExit?: (code: number | null) => void;
  /** Its error output, a line at a time (kept in the run's log; never shown to the agent). */
  onStderr?: (line: string) => void;
}
/** The flags that keep a run MyPi starts to itself: no tools of its own, no settings, no history. */
export function claudeIsolated(options: { model: string | null; system: string; mcp?: string }) {
  return [
    '--tools',
    '',
    '--strict-mcp-config',
    ...(options.mcp ? ['--mcp-config', options.mcp, '--allowedTools', 'mcp__mypi'] : []),
    '--setting-sources',
    '',
    '--no-session-persistence',
    '--permission-prompt-tool',
    'stdio',
    '--system-prompt-file',
    options.system,
    ...(options.model ? ['--model', options.model] : []),
  ];
}
/**
 * Claude Code reads the file behind an `@/path` in a message and adds its text, also with every tool
 * off (0.35, seen in 2.1.355). In a run MyPi starts to itself a message may quote a teammate, a note
 * or a transcript, so nothing in it may name a file to read.
 */
export const NO_FILE_MENTIONS = { CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1' };
export class ClaudeProcess {
  readonly child: ChildProcess;
  private next = 0;
  private waiting = new Map<string, (response: Record<string, unknown>) => void>();
  exited = false;
  constructor(readonly options: ClaudeOptions) {
    this.child = spawn(
      options.command,
      [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        ...options.args,
      ],
      {
        cwd: options.cwd,
        env: childEnv(options.env, options.set),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      },
    );
    if (options.onStderr)
      createInterface({ input: this.child.stderr! }).on('line', (l) => options.onStderr!(l));
    else this.child.stderr?.resume();
    this.child.stdin?.on('error', () => {});
    this.child.on('exit', (code) => {
      this.exited = true;
      for (const resolve of this.waiting.values()) resolve({ error: 'Claude Code stopped.' });
      this.waiting.clear();
      options.onExit?.(code);
    });
    this.child.on('error', () => {
      this.exited = true;
      options.onExit?.(null);
    });
    createInterface({ input: this.child.stdout! }).on('line', (line) => this.line(line));
  }
  private write(message: unknown) {
    if (!this.exited && this.child.stdin?.writable)
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  private line(line: string) {
    let event: ClaudeEvent;
    try {
      event = JSON.parse(line) as ClaudeEvent;
    } catch {
      return;
    }
    if (event.type === 'control_response') {
      const response = (event.response ?? {}) as Record<string, unknown>;
      const id = String(response.request_id ?? '');
      this.waiting.get(id)?.(response);
      this.waiting.delete(id);
      return;
    }
    if (event.type === 'control_request') return void this.answer(event);
    this.options.onEvent?.(event);
  }
  private async answer(event: ClaudeEvent) {
    const request = (event.request ?? {}) as Record<string, unknown>;
    const reply = (response: Record<string, unknown>) =>
      this.write({
        type: 'control_response',
        response: { subtype: 'success', request_id: event.request_id, response },
      });
    if (request.subtype !== 'can_use_tool') return reply({});
    const input = (request.input ?? {}) as Record<string, unknown>;
    const asked = this.options.onPermission
      ? await this.options
          .onPermission({
            tool: String(request.tool_name ?? ''),
            input,
            description: String(request.description ?? ''),
            toolUseId: String(request.tool_use_id ?? ''),
          })
          .catch(() => ({ allow: false as const, message: 'MyPi could not ask.' }))
      : { allow: false as const, message: 'Nobody can answer here.' };
    reply(
      asked.allow
        ? { behavior: 'allow', updatedInput: asked.input ?? input }
        : { behavior: 'deny', message: asked.message },
    );
  }
  /** A control request (`initialize`, `interrupt`); resolves with its response. */
  control(subtype: string, extra: Record<string, unknown> = {}) {
    const id = `mypi_${++this.next}`;
    return new Promise<Record<string, unknown>>((resolve) => {
      if (this.exited) return resolve({ error: 'Claude Code stopped.' });
      this.waiting.set(id, resolve);
      this.write({ type: 'control_request', request_id: id, request: { subtype, ...extra } });
    });
  }
  /** One user message; Claude Code starts a turn with it (or queues it behind the running one). */
  send(text: string) {
    this.write({ type: 'user', message: { role: 'user', content: text } });
  }
  interrupt() {
    return this.control('interrupt');
  }
  /** No more input: it finishes what it does and exits. */
  end() {
    this.child.stdin?.end();
  }
  /** Stop it and everything it started, now. */
  kill(signal: NodeJS.Signals = 'SIGTERM') {
    if (this.exited || !this.child.pid) return;
    try {
      process.kill(-this.child.pid, signal);
    } catch {
      this.child.kill(signal);
    }
  }
}
/** Usage in a result event: tokens in (with the cache) and out, and the cost it reports. */
export function claudeUsage(event: ClaudeEvent) {
  const u = (event.usage ?? {}) as Record<string, number>;
  return {
    input:
      (u.input_tokens ?? 0) +
      (u.cache_read_input_tokens ?? 0) +
      (u.cache_creation_input_tokens ?? 0),
    output: u.output_tokens ?? 0,
    cost: Number(event.total_cost_usd ?? 0),
  };
}
/**
 * A scratch folder for one run: the agent starts there, where nothing of the person's is. Under
 * `parent` (a run's own folder) when given, so a run that is killed leaves nothing in /tmp.
 */
export function scratchFolder(prefix = 'mypi-agent-', parent?: string) {
  if (parent) mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(parent ?? tmpdir(), prefix));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
/** One answer from Claude Code, with no tools: learning, critic, summaries, spec review. */
export async function claudeComplete(options: {
  command: string;
  model: string | null;
  system: string;
  user: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
}) {
  const scratch = scratchFolder();
  const system = join(scratch.dir, 'system.md');
  writeFileSync(system, options.system);
  try {
    return await new Promise<{ text: string; usage: ReturnType<typeof claudeUsage> }>(
      (resolve, reject) => {
        let result: ClaudeEvent | null = null;
        const proc = new ClaudeProcess({
          command: options.command,
          args: [...claudeIsolated({ model: options.model, system }), '--effort', 'low'],
          cwd: scratch.dir,
          env: { ...options.env, MYPI_HARNESS: '1' },
          set: NO_FILE_MENTIONS,
          onEvent: (event) => {
            if (event.type !== 'result') return;
            result = event;
            proc.end();
          },
          onExit: () => {
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', stop);
            const r = result as ClaudeEvent | null;
            if (!r) return reject(new UserError('Claude Code stopped without an answer.'));
            if (r.is_error)
              return reject(new UserError(`Claude Code: ${String(r.result ?? 'it failed')}`));
            resolve({ text: String(r.result ?? ''), usage: claudeUsage(r) });
          },
        });
        const stop = () => proc.kill();
        const timer = setTimeout(stop, options.timeoutMs ?? 5 * 60_000);
        options.signal?.addEventListener('abort', stop, { once: true });
        proc.send(options.user);
      },
    );
  } finally {
    scratch.remove();
  }
}
