import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { ToolBridge, type BridgeResult, type BridgeTool } from '@mypi/harness';
import { MYPI } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';

// 0.23: MyPi's tools for Claude Code and Codex, through `mypi mcp-relay` and a private socket.
// (Pi's TypeBox schemas are JSON Schema; plain ones stand in for them here.)
let dir: { path: string; cleanup: () => Promise<void> };
let bridge: ToolBridge | undefined;
let relay: ChildProcess | undefined;
beforeEach(async () => {
  dir = await tempDir('mypi-bridge-');
});
afterEach(async () => {
  relay?.kill();
  bridge?.close();
  await dir.cleanup();
});
const text = (t: string) => ({ content: [{ type: 'text', text: t }] });
const tools = [
  {
    name: 'echo',
    description: 'Say it back.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute: async (_id: string, p: { text: string }) => ({
      ...text(`echo: ${p.text}`),
      details: { n: 1 },
    }),
  },
  {
    name: 'submit',
    description: 'Hand in the work.',
    parameters: {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    },
    execute: async () => ({ ...text('Submitted.'), terminate: true }),
  },
  {
    name: 'wait',
    description: 'Wait until cancelled.',
    parameters: { type: 'object', properties: {} },
    execute: (_id: string, _p: unknown, signal?: AbortSignal) =>
      new Promise((resolve) =>
        signal?.addEventListener('abort', () => resolve(text('cancelled'))),
      ) as never,
  },
] as unknown as BridgeTool[];
/** An MCP answer, as far as these tests read it. */
interface Reply {
  result?: {
    content?: { text?: string }[];
    isError?: boolean;
    serverInfo?: { name: string };
    tools?: { name: string; inputSchema: unknown }[];
  };
}
/** The agent's side: `mypi mcp-relay <socket>` speaking MCP lines. */
function client(socket: string) {
  relay = spawn(MYPI, ['mcp-relay', socket], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map<number, (m: Reply) => void>();
  createInterface({ input: relay.stdout! }).on('line', (line) => {
    const m = JSON.parse(line) as Reply & { id?: number };
    if (typeof m.id === 'number') waiting.get(m.id)?.(m);
  });
  let n = 0;
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Reply>((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      relay!.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const notify = (method: string, params: Record<string, unknown>) =>
    relay!.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  return { call, notify, next: () => n + 1 };
}
const said = (r: Reply) => ({
  text: r.result?.content?.[0]?.text ?? '',
  error: r.result?.isError === true,
});

describe('the tool bridge', () => {
  it('serves the same tools, checks their arguments, and keeps the socket private', async () => {
    const seen: BridgeResult[] = [];
    bridge = await ToolBridge.open({ dir: dir.path, tools, onResult: (r) => seen.push(r) });
    expect(statSync(bridge.socket).mode & 0o777).toBe(0o600);
    const mcp = client(bridge.socket);
    const init = await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    expect(init.result?.serverInfo?.name).toBe('mypi');
    const list = await mcp.call('tools/list');
    expect(list.result?.tools?.map((t) => t.name)).toEqual(['echo', 'submit', 'wait']);
    expect(list.result?.tools?.[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    });
    expect(said(await mcp.call('tools/call', { name: 'echo', arguments: { text: 'hi' } }))).toEqual(
      {
        text: 'echo: hi',
        error: false,
      },
    );
    const bad = said(await mcp.call('tools/call', { name: 'echo', arguments: { text: 3 } }));
    expect(bad.error).toBe(true);
    expect(bad.text).toMatch(/^Invalid arguments for echo/);
    // What ran, with the details MyPi's own pages use.
    expect(seen.map((r) => [r.name, r.error, r.details])).toEqual([
      ['echo', false, { n: 1 }],
      ['echo', true, undefined],
    ]);
    expect(bridge.calls).toBe(2);
  }, 30_000);

  it('notes ride on the next result once; after a submit, every call is refused', async () => {
    bridge = await ToolBridge.open({ dir: dir.path, tools });
    const mcp = client(bridge.socket);
    await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    bridge.steer('Try the cache first.');
    expect(
      said(await mcp.call('tools/call', { name: 'echo', arguments: { text: 'a' } })).text,
    ).toBe('echo: a\n\n[Note for you: Try the cache first.]');
    expect(
      said(await mcp.call('tools/call', { name: 'echo', arguments: { text: 'b' } })).text,
    ).toBe('echo: b');
    expect(
      said(await mcp.call('tools/call', { name: 'submit', arguments: { answer: '42' } })).text,
    ).toBe('Submitted.');
    expect(bridge.ended).toBe(true);
    const late = said(await mcp.call('tools/call', { name: 'echo', arguments: { text: 'c' } }));
    expect(late).toEqual({ text: 'This work was submitted. Stop now.', error: true });
    // A note that found no tool call waits for the driver to send it as a message.
    bridge.steer('Stop now.');
    expect(bridge.takeNotes()).toEqual(['Stop now.']);
  }, 30_000);

  it('stops at the call limit, and a cancelled call stops its tool', async () => {
    bridge = await ToolBridge.open({ dir: dir.path, tools, maxCalls: 2 });
    const mcp = client(bridge.socket);
    await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    const id = mcp.next();
    const waiting = mcp.call('tools/call', { name: 'wait', arguments: {} });
    await new Promise((r) => setTimeout(r, 200));
    expect(bridge.running).toBe(1);
    mcp.notify('notifications/cancelled', { requestId: id });
    await new Promise((r) => setTimeout(r, 200));
    expect(bridge.running).toBe(0);
    void waiting;
    await mcp.call('tools/call', { name: 'echo', arguments: { text: 'x' } });
    const over = said(await mcp.call('tools/call', { name: 'echo', arguments: { text: 'y' } }));
    expect(over).toEqual({ text: 'Too many tool calls for this run. Stop now.', error: true });
  }, 30_000);
});
