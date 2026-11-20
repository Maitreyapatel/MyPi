// MyPi's own tools for an agent MyPi runs (0.23). Claude Code and Codex reach tools through MCP:
// the bridge serves the same tool definitions Pi gets on a private Unix socket, and the agent's
// MCP config starts `mypi mcp-relay <socket>`, which only passes lines through. The tools run here,
// in MyPi's process, so every read, edit and command keeps MyPi's own checks and sandbox.
//
// It also carries what Pi's loop did for MyPi: a tool that ends the work (`terminate`) closes the
// bridge, so a call sent after it cannot change what gets measured; notes for the agent ride on
// the next tool result; calls are counted and their timing kept for quiet detection.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { McpServer, ToolError, type Tool } from '@mypi/mcp';
import { isPrivateFolder, shortPrivateRoot } from '@mypi/shared';
import { Value } from 'typebox/value';

/** What MyPi's tools look like (Pi's ToolDefinition, as far as the bridge needs it). */
export interface BridgeTool {
  name: string;
  description: string;
  parameters: unknown;
  prepareArguments?: (args: unknown) => unknown;
  execute(
    id: string,
    params: never,
    signal?: AbortSignal,
    onUpdate?: undefined,
    ctx?: undefined,
  ): Promise<{
    content: { type: string; text?: string }[];
    details?: unknown;
    terminate?: boolean;
  }>;
}
export interface BridgeCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export interface BridgeResult extends BridgeCall {
  text: string;
  details?: unknown;
  error: boolean;
}
export interface BridgeOptions {
  /** A folder of the run's own; the socket goes there when the path is short enough. */
  dir: string;
  tools: BridgeTool[];
  /** The MCP server's name, as the agent sees it (`mcp__<name>__<tool>`). */
  name?: string;
  instructions?: string;
  /** Refuse calls after this many (the run's tool-call limit). */
  maxCalls?: number;
  onCall?: (call: BridgeCall) => void;
  onResult?: (result: BridgeResult) => void;
}
/** Where the socket goes: the run's folder, else a private folder with a short path. */
function socketPath(dir: string) {
  const name = `b-${randomBytes(6).toString('hex')}.sock`;
  const near = join(dir, name);
  if (Buffer.byteLength(near) <= 100) return near;
  const root = join(shortPrivateRoot(), 'bridges');
  if (!isPrivateFolder(root)) throw new Error(`${root} is not private to this user.`);
  return join(root, name);
}
const schemaOf = (parameters: unknown) =>
  // TypeBox schemas are JSON Schema plus symbol keys, which JSON drops.
  JSON.parse(JSON.stringify(parameters ?? { type: 'object' })) as Record<string, unknown>;

export class ToolBridge {
  /** Calls made, calls running now, and when the last one started or ended. */
  calls = 0;
  running = 0;
  lastActivity = Date.now();
  /** A tool ended the work (submit, withdraw, end of a wake): later calls are refused. */
  ended = false;
  private notes: string[] = [];
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private constructor(
    readonly socket: string,
    private options: BridgeOptions,
  ) {}
  static async open(options: BridgeOptions): Promise<ToolBridge> {
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    const bridge = new ToolBridge(socketPath(options.dir), options);
    await bridge.listen();
    return bridge;
  }
  /** A note for the agent: it arrives with the next tool result. */
  steer(text: string) {
    this.notes.push(text);
  }
  /** Notes not yet delivered (a turn ended first): the driver sends them as a new message. */
  takeNotes(): string[] {
    return this.notes.splice(0);
  }
  private tools(): Tool[] {
    return this.options.tools.map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: schemaOf(def.parameters),
      run: (args, ctx) => this.run(def, args, ctx.signal),
    }));
  }
  private async run(def: BridgeTool, raw: Record<string, unknown>, signal: AbortSignal) {
    if (this.ended) throw new ToolError('This work was submitted. Stop now.');
    if (this.options.maxCalls !== undefined && this.calls >= this.options.maxCalls)
      throw new ToolError('Too many tool calls for this run. Stop now.');
    this.calls++;
    this.running++;
    this.lastActivity = Date.now();
    const id = `call-${this.calls}`;
    const call: BridgeCall = { id, name: def.name, args: raw };
    this.options.onCall?.(call);
    let text = '';
    let details: unknown;
    let error = false;
    try {
      const args = def.prepareArguments ? def.prepareArguments(raw) : raw;
      if (!Value.Check(def.parameters as never, args)) {
        const first = [...Value.Errors(def.parameters as never, args)][0];
        throw new ToolError(
          `Invalid arguments for ${def.name}${first ? `: ${first.message} at ${first.instancePath || '/'}` : ''}.`,
        );
      }
      const result = await def.execute(id, args as never, signal, undefined, undefined);
      text = result.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('');
      details = result.details;
      if (result.terminate) this.ended = true;
    } catch (e) {
      error = true;
      text = e instanceof Error ? e.message : String(e);
      throw e instanceof ToolError ? e : new ToolError(text);
    } finally {
      this.running--;
      this.lastActivity = Date.now();
      this.options.onResult?.({ ...call, text, details, error });
    }
    // Notes from the person or the run go with this result, once.
    const notes = this.ended ? [] : this.takeNotes();
    return notes.length
      ? `${text}\n\n${notes.map((n) => `[Note for you: ${n}]`).join('\n')}`
      : text;
  }
  private listen() {
    return new Promise<void>((resolve, reject) => {
      this.server = createServer((socket) => {
        this.sockets.add(socket);
        socket.on('close', () => this.sockets.delete(socket));
        socket.on('error', () => socket.destroy());
        const mcp = new McpServer({
          name: this.options.name ?? 'mypi',
          version: '1',
          instructions: this.options.instructions ?? '',
          tools: this.tools(),
          send: (line) => {
            if (!socket.destroyed) socket.write(`${line}\n`);
          },
        });
        createInterface({ input: socket }).on('line', (line) => mcp.receive(line));
      });
      this.server.once('error', reject);
      this.server.listen(this.socket, () => {
        chmodSync(this.socket, 0o600);
        resolve();
      });
    });
  }
  close() {
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
    this.server = null;
    rmSync(this.socket, { force: true });
  }
}
