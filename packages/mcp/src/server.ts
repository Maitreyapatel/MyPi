import { fileURLToPath } from 'node:url';
import { errorMessage } from '@mypi/shared';

/** MCP protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
type Id = string | number;
interface Message {
  jsonrpc?: string;
  id?: Id | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: unknown;
}
export interface ToolContext {
  signal: AbortSignal;
  /** The project folder: the client's first root, else where the client started this server. */
  cwd: () => string;
}
export interface Tool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}
export interface ServerOptions {
  name: string;
  version: string;
  instructions: string;
  tools: Tool[];
  /** Writes one protocol line; the only thing allowed on stdout. */
  send: (line: string) => void;
  cwd?: string;
}
/** Thrown by a tool for a problem the agent should see as the tool's answer. */
export class ToolError extends Error {}
/**
 * A small MCP server over newline-delimited JSON-RPC: initialize, ping, tools/list, tools/call,
 * cancellation and roots. Feed it lines with `receive`; it answers through `send`.
 */
export class McpServer {
  private running = new Map<Id, AbortController>();
  private nextId = 1;
  private pending = new Map<Id, (result: Record<string, unknown>) => void>();
  private rootsSupported = false;
  private root: string | null = null;
  constructor(readonly options: ServerOptions) {}
  cwd = () => this.root ?? this.options.cwd ?? process.cwd();
  private reply(
    id: Id | null,
    body: { result: unknown } | { error: { code: number; message: string } },
  ) {
    this.options.send(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
  }
  private request(method: string, params: Record<string, unknown> = {}) {
    const id = `mypi-${this.nextId++}`;
    this.options.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return new Promise<Record<string, unknown>>((resolve) => this.pending.set(id, resolve));
  }
  private async refreshRoots() {
    if (!this.rootsSupported) return;
    const result = await this.request('roots/list');
    const first = (Array.isArray(result.roots) ? result.roots : [])
      .map((r) => String((r as { uri?: unknown }).uri ?? ''))
      .find((uri) => uri.startsWith('file://'));
    if (first) this.root = fileURLToPath(first);
  }
  receive(line: string) {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return this.reply(null, { error: { code: -32700, message: 'Parse error' } });
    }
    for (const message of (Array.isArray(parsed) ? parsed : [parsed]) as Message[])
      void this.handle(message);
  }
  private async handle(m: Message) {
    // A response to one of our requests (roots/list).
    if (!m.method && m.id !== undefined && m.id !== null) {
      const resolve = this.pending.get(m.id);
      this.pending.delete(m.id);
      resolve?.(m.result ?? {});
      return;
    }
    const isRequest = m.id !== undefined && m.id !== null;
    const id = m.id as Id;
    switch (m.method) {
      case 'initialize': {
        const asked = String(m.params?.protocolVersion ?? '');
        this.rootsSupported = Boolean(
          (m.params?.capabilities as { roots?: unknown } | undefined)?.roots,
        );
        return this.reply(id, {
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: this.options.name, title: 'MyPi', version: this.options.version },
            instructions: this.options.instructions,
          },
        });
      }
      case 'notifications/initialized':
      case 'notifications/roots/list_changed':
        return void this.refreshRoots().catch(() => {});
      case 'notifications/cancelled': {
        const target = m.params?.requestId as Id | undefined;
        if (target !== undefined) this.running.get(target)?.abort();
        return;
      }
      case 'ping':
        return isRequest ? this.reply(id, { result: {} }) : undefined;
      case 'tools/list':
        return this.reply(id, {
          result: {
            tools: this.options.tools.map(
              ({ name, title, description, inputSchema, annotations }) => ({
                name,
                ...(title ? { title } : {}),
                description,
                inputSchema,
                ...(annotations ? { annotations } : {}),
              }),
            ),
          },
        });
      case 'tools/call':
        return this.call(id, m.params ?? {});
      default:
        if (isRequest)
          this.reply(id, { error: { code: -32601, message: `No method ${m.method}` } });
    }
  }
  private async call(id: Id, params: Record<string, unknown>) {
    const tool = this.options.tools.find((t) => t.name === params.name);
    if (!tool)
      return this.reply(id, { error: { code: -32602, message: `No tool ${String(params.name)}` } });
    const controller = new AbortController();
    this.running.set(id, controller);
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    try {
      const text = await tool.run(args, { signal: controller.signal, cwd: this.cwd });
      // A cancelled request gets no answer.
      if (!controller.signal.aborted)
        this.reply(id, { result: { content: [{ type: 'text', text }] } });
    } catch (error) {
      if (!controller.signal.aborted)
        this.reply(id, {
          result: { content: [{ type: 'text', text: errorMessage(error) }], isError: true },
        });
    } finally {
      this.running.delete(id);
    }
  }
}
