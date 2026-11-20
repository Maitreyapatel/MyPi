import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Stand-in `claude` and `codex` commands (0.23) in `<root>/bin`, scripted per test. Each answers
 * `--version` and the sign-in check from the script; `run` (optional) is the body of a Node
 * function `(args, stdin) => void` for everything else (drivers, one-shot calls).
 */
export interface FakeAgent {
  version?: string;
  signedIn?: boolean;
  run?: string;
}
export function fakeAgents(root: string, agents: { claude?: FakeAgent; codex?: FakeAgent }) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const write = (name: string, body: string) => {
    const file = join(bin, name);
    writeFileSync(file, `#!${process.execPath}\n${body}\n`);
    chmodSync(file, 0o755);
  };
  if (agents.claude) {
    const c = agents.claude;
    write(
      'claude',
      `const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('${c.version ?? '2.1.327'} (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: ${c.signedIn !== false}, authMethod: ${c.signedIn !== false ? "'claude.ai'" : 'null'} }));
  process.exit(${c.signedIn !== false ? 0 : 1});
}
${c.run ? `(${c.run})(args);` : 'process.exit(2);'}`,
    );
  }
  if (agents.codex) {
    const c = agents.codex;
    write(
      'codex',
      `const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli ${c.version ?? '0.163.0'}'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') {
  console.error(${c.signedIn !== false ? "'Logged in using ChatGPT'" : "'Not logged in'"});
  process.exit(${c.signedIn !== false ? 0 : 1});
}
${c.run ? `(${c.run})(args);` : 'process.exit(2);'}`,
    );
  }
  return bin;
}

/**
 * A stand-in research agent's script (FAKE_SCRIPT): per experiment number (from the prompt's
 * "Experiment N of"), the steps it takes; `nudge` for any other message. A step is a tool call
 * through MyPi's MCP relay, or something it says.
 */
export type FakeStep = { tool: string; args: Record<string, unknown> } | { text: string };
export type FakeScript = Record<string, FakeStep[]>;
/** The MCP client both stand-ins use: start the relay from the MCP config, list tools, call. */
const MCP_CLIENT = `
  const fs = require('fs'), cp = require('child_process'), readline = require('readline');
  const script = JSON.parse(process.env.FAKE_SCRIPT || '{}');
  const log = (m) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(m) + '\\n');
  const connect = (command, args) => {
    const mcp = cp.spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    let id = 0; const wait = new Map();
    readline.createInterface({ input: mcp.stdout }).on('line', (l) => {
      const m = JSON.parse(l); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
    });
    const call = (method, params = {}) => new Promise((r) => {
      const n = ++id; wait.set(n, r);
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\\n');
    });
    const ready = (async () => {
      await call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
      return (await call('tools/list')).result.tools.map((t) => t.name);
    })();
    return { call, ready, kill: () => mcp.kill() };
  };
  const stepsFor = (text) => {
    const n = (/Experiment (\\d+) of/.exec(text) || [])[1];
    return n ? script[n] || [{ text: 'done' }] : script.nudge || [{ text: 'Still nothing.' }];
  };
  const runTool = async (mcp, step) => {
    const r = await mcp.call('tools/call', { name: step.tool, arguments: step.args });
    const text = (r.result.content || []).map((c) => c.text).join('');
    log({ tool: step.tool, text, isError: !!r.result.isError });
    return { text, isError: !!r.result.isError };
  };`;
/** `claude -p` with stream-json, its tools from --mcp-config only (MyPi's relay). */
export const CLAUDE_RESEARCHER = `(args) => {${MCP_CLIENT}
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  log({ args, harness: process.env.MYPI_HARNESS || null, cwd: process.cwd() });
  const server = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.mypi;
  const mcp = connect(server.command, server.args);
  const queue = []; let busy = false, closed = false, turns = 0;
  const finish = () => { mcp.kill(); process.exit(0); };
  const turn = async (text) => {
    const tools = await mcp.ready;
    if (!turns++) out({ type: 'system', subtype: 'init', tools: tools.map((t) => 'mcp__mypi__' + t) });
    for (const step of stepsFor(text)) {
      if (step.text) { out({ type: 'assistant', message: { content: [{ type: 'text', text: step.text }] } }); continue; }
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'mcp__mypi__' + step.tool, input: step.args }] } });
      const r = await runTool(mcp, step);
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: r.text, is_error: r.isError }] } });
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 100, output_tokens: 20 }, total_cost_usd: 0.002 });
  };
  const pump = async () => {
    if (busy) return; busy = true;
    while (queue.length) await turn(queue.shift());
    busy = false; if (closed) finish();
  };
  readline.createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.type === 'user') { queue.push(m.message.content); void pump(); }
    if (m.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  }).on('close', () => { closed = true; if (!busy) finish(); });
}`;
/** `codex app-server`, its tools from the mcp_servers table only (MyPi's relay). */
export const CODEX_RESEARCHER = `(args) => {${MCP_CLIENT}
  if (args[0] === 'features') { console.log('shell_tool  stable  true\\napps  stable  true\\ncode_mode_host  stable  true'); process.exit(0); }
  const write = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  log({ args, harness: process.env.MYPI_HARNESS || null, cwd: process.cwd() });
  const table = args[args.findIndex((a) => a.startsWith('mcp_servers='))];
  const command = JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/.exec(table)[1]);
  const rest = JSON.parse('[' + /args=\\[(.*?)\\],tool_timeout_sec/.exec(table)[1] + ']');
  const mcp = connect(command, rest);
  const turn = async (id, text) => {
    for (const step of stepsFor(text)) {
      if (step.text) { write({ method: 'item/completed', params: { item: { type: 'agentMessage', text: step.text } } }); continue; }
      const r = await runTool(mcp, step);
      write({ method: 'item/completed', params: { item: { type: 'mcpToolCall', server: 'mypi', tool: step.tool, status: r.isError ? 'failed' : 'completed' } } });
    }
    write({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 300, outputTokens: 40 } } } });
    write({ method: 'turn/completed', params: { turn: { id, status: 'completed' } } });
  };
  let n = 0;
  readline.createInterface({ input: process.stdin }).on('line', async (l) => {
    const m = JSON.parse(l);
    if (m.method === 'initialize') write({ id: m.id, result: {} });
    if (m.method === 'thread/start') { log({ thread: m.params }); write({ id: m.id, result: { thread: { id: 'th1' } } }); }
    if (m.method === 'turn/start') {
      const id = 'u' + ++n; write({ id: m.id, result: { turn: { id } } });
      await mcp.ready; await turn(id, m.params.input[0].text);
    }
  }).on('close', () => { mcp.kill(); process.exit(0); });
  process.on('SIGTERM', () => { mcp.kill(); process.exit(0); });
}`;

/**
 * Stand-in chat agents (0.23): turn N takes the steps of FAKE_SCRIPT[`turn${N}`] (from 1), or of
 * `reopened` for a chat MyPi opened again (its first message carries the chat so far). Replies
 * stream in chunks the way each program streams. Each message it gets is logged.
 */
export const CLAUDE_CHATTER = `(args) => {${MCP_CLIENT}
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  const server = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.mypi;
  const mcp = connect(server.command, server.args);
  let n = 0;
  const queue = []; let busy = false;
  const turn = async (text) => {
    await mcp.ready;
    log({ message: text });
    const steps = (/^Earlier in this chat/.test(text) && script.reopened) || script['turn' + ++n] || [{ text: 'ok' }];
    for (const step of steps) {
      if (step.tool) { await runTool(mcp, step); continue; }
      out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm' + n + step.text.length } } });
      for (const chunk of step.text.match(/.{1,5}/g)) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: chunk } } });
      out({ type: 'assistant', message: { content: [{ type: 'text', text: step.text }] } });
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 50, output_tokens: 10 }, total_cost_usd: 0.001 });
  };
  const pump = async () => { if (busy) return; busy = true; while (queue.length) await turn(queue.shift()); busy = false; };
  readline.createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.type === 'user') { queue.push(m.message.content); void pump(); }
    if (m.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  }).on('close', () => { mcp.kill(); process.exit(0); });
}`;
export const CODEX_CHATTER = `(args) => {${MCP_CLIENT}
  if (args[0] === 'features') { console.log('shell_tool  stable  true'); process.exit(0); }
  const write = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  const table = args[args.findIndex((a) => a.startsWith('mcp_servers='))];
  const command = JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/.exec(table)[1]);
  const rest = JSON.parse('[' + /args=\\[(.*?)\\],tool_timeout_sec/.exec(table)[1] + ']');
  const mcp = connect(command, rest);
  let n = 0;
  readline.createInterface({ input: process.stdin }).on('line', async (l) => {
    const m = JSON.parse(l);
    if (m.method === 'initialize') write({ id: m.id, result: {} });
    if (m.method === 'thread/start') write({ id: m.id, result: { thread: { id: 'th1' } } });
    if (m.method === 'turn/start') {
      const id = 'u' + ++n; write({ id: m.id, result: { turn: { id } } });
      await mcp.ready;
      log({ message: m.params.input[0].text });
      const text = m.params.input[0].text;
      for (const step of (/^Earlier in this chat/.test(text) && script.reopened) || script['turn' + n] || [{ text: 'ok' }]) {
        if (step.tool) { await runTool(mcp, step); continue; }
        write({ method: 'item/started', params: { item: { type: 'agentMessage' } } });
        for (const chunk of step.text.match(/.{1,5}/g)) write({ method: 'item/agentMessage/delta', params: { delta: chunk } });
        write({ method: 'item/completed', params: { item: { type: 'agentMessage', text: step.text } } });
      }
      write({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 60, outputTokens: 12 } } } });
      write({ method: 'turn/completed', params: { turn: { id, status: 'completed' } } });
    }
  }).on('close', () => { mcp.kill(); process.exit(0); });
  process.on('SIGTERM', () => { mcp.kill(); process.exit(0); });
}`;
