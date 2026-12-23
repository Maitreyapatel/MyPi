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
  log({ args, harness: process.env.MYPI_HARNESS || null, cwd: process.cwd(), mentions: process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS });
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

/**
 * Stand-in interactive sessions (0.23), run from a browser through MyPi's session host. Each
 * keeps its own transcript where the real program does (recorded formats), answers "You said:
 * <text>", asks before "make a file" (and makes it only when allowed), and takes its time on
 * "slowly" (a stop ends that turn).
 */
export const CLAUDE_SESSION = `(args) => {
  const fs = require('fs'), path = require('path'), readline = require('readline'), crypto = require('crypto');
  const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, host: process.env.MYPI_SESSION_HOST || null }) + '\\n');
  const resume = val('--resume'), fork = args.includes('--fork-session');
  const id = val('--session-id') || resume;
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
  const dir = path.join(home, 'projects', process.cwd().replace(/[\\/.]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, id + '.jsonl');
  let parent = null;
  if (resume) {
    const old = fs.readFileSync(path.join(dir, resume + '.jsonl'), 'utf8');
    if (fork) fs.writeFileSync(file, old);
    const last = old.trim().split('\\n').map((l) => JSON.parse(l)).filter((l) => l.uuid).at(-1);
    parent = last ? last.uuid : null;
  }
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  const save = (type, message) => {
    const uuid = crypto.randomUUID();
    const parentUuid = parent;
    // Claude Code writes a moment after it says so.
    setTimeout(() => fs.appendFileSync(file, JSON.stringify({ type, uuid, parentUuid, sessionId: id, timestamp: new Date().toISOString(), cwd: process.cwd(), message }) + '\\n'), 30);
    parent = uuid;
  };
  let n = 0; const waiting = new Map(); let stop = null;
  const ask = (tool, input) => new Promise((resolve) => {
    const rid = 'r' + ++n; waiting.set(rid, resolve);
    out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: tool, input, description: 'Create a file', tool_use_id: 'tu' + n } });
  });
  const turn = async (text) => {
    save('user', { role: 'user', content: text });
    if (/make a file/.test(text)) {
      const input = { command: 'touch made.txt', description: 'Create a file' };
      out({ type: 'assistant', message: { id: 'a' + n, content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input }] } });
      save('assistant', { id: 'a' + n, role: 'assistant', content: [{ type: 'tool_use', id: 'tu' + n, name: 'Bash', input }] });
      const call = 'tu' + n;
      const r = await ask('Bash', input);
      const ok = r.behavior === 'allow';
      if (ok) fs.writeFileSync(path.join(process.cwd(), 'made.txt'), '');
      const result = { type: 'tool_result', tool_use_id: call, content: ok ? 'done' : r.message, is_error: !ok };
      out({ type: 'user', message: { role: 'user', content: [result] } });
      save('user', { role: 'user', content: [result] });
    }
    if (/slowly/.test(text)) await new Promise((r) => { stop = r; setTimeout(r, 8000); });
    const stopped = stop === 'stopped';
    stop = null;
    if (!stopped) {
      const reply = 'You said: ' + text.slice(0, 40);
      out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm' + n } } });
      out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: reply } } });
      out({ type: 'assistant', message: { id: 'm' + n, content: [{ type: 'text', text: reply }] } });
      save('assistant', { id: 'm' + n, role: 'assistant', content: [{ type: 'text', text: reply }] });
    }
    out({ type: 'result', subtype: stopped ? 'error_during_execution' : 'success', is_error: false, result: '', usage: {} });
  };
  const queue = []; let busy = false, closed = false;
  const pump = async () => {
    if (busy) return; busy = true;
    while (queue.length) await turn(queue.shift());
    busy = false; if (closed) setTimeout(() => process.exit(0), 100);
  };
  readline.createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.type === 'user') { queue.push(m.message.content); void pump(); }
    if (m.type === 'control_response') { const w = waiting.get(m.response.request_id); waiting.delete(m.response.request_id); if (w) w(m.response.response); }
    if (m.type === 'control_request') {
      if (m.request.subtype === 'interrupt' && stop) { const s = stop; stop = 'stopped'; s(); }
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    }
  }).on('close', () => { closed = true; if (!busy) process.exit(0); });
}`;
export const CODEX_SESSION = `(args) => {
  const fs = require('fs'), path = require('path'), readline = require('readline'), crypto = require('crypto');
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, host: process.env.MYPI_SESSION_HOST || null }) + '\\n');
  const write = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  const home = process.env.CODEX_HOME || path.join(process.env.HOME, '.codex');
  const today = new Date().toISOString().slice(0, 10);
  const day = path.join(home, 'sessions', ...today.split('-'));
  fs.mkdirSync(day, { recursive: true });
  let thread = null, file = null, n = 0, req = 100;
  const line = (type, payload) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\\n');
  const open = (id, from) => {
    thread = id; file = path.join(day, 'rollout-' + today + 'T03-00-00-' + id + '.jsonl');
    if (from) fs.copyFileSync(from, file);
    else line('session_meta', { id, cwd: process.cwd(), thread_source: 'user' });
  };
  const fileOf = (id) => fs.readdirSync(day).map((f) => path.join(day, f)).find((f) => f.includes(id));
  const answers = new Map(); let stop = null;
  readline.createInterface({ input: process.stdin }).on('line', async (l) => {
    const m = JSON.parse(l);
    if (m.id !== undefined && !m.method) { const a = answers.get(m.id); answers.delete(m.id); if (a) a(m.result); return; }
    if (m.method === 'initialize') write({ id: m.id, result: {} });
    if (m.method === 'thread/start') { open(crypto.randomUUID()); write({ id: m.id, result: { thread: { id: thread, path: file } } }); }
    if (m.method === 'thread/resume') { thread = m.params.threadId; file = fileOf(thread); write({ id: m.id, result: { thread: { id: thread, path: file } } }); }
    if (m.method === 'thread/fork') { open(crypto.randomUUID(), fileOf(m.params.threadId)); write({ id: m.id, result: { thread: { id: thread, path: file } } }); }
    if (m.method === 'turn/interrupt') { if (stop) { const s = stop; stop = 'stopped'; s(); } write({ id: m.id, result: {} }); }
    if (m.method === 'turn/start') {
      const id = 'u' + ++n; const text = m.params.input[0].text;
      write({ id: m.id, result: { turn: { id } } });
      write({ method: 'turn/started', params: { turn: { id } } });
      line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } });
      write({ method: 'item/completed', params: { item: { type: 'userMessage', id: 'um' + n } } });
      if (/make a file/.test(text)) {
        write({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'c' + n, command: "/bin/bash -lc 'touch made.txt'" } } });
        const r = req++;
        const answer = new Promise((resolve) => answers.set(r, resolve));
        write({ id: r, method: 'item/commandExecution/requestApproval', params: { itemId: 'c' + n, command: "/bin/bash -lc 'touch made.txt'", cwd: process.cwd() } });
        const { decision } = await answer;
        const ok = decision === 'accept';
        if (ok) fs.writeFileSync(path.join(process.cwd(), 'made.txt'), '');
        if (ok) line('event_msg', { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/bash', '-lc', 'touch made.txt'], aggregated_output: '', exit_code: 0 } });
        write({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c' + n, status: ok ? 'completed' : 'declined' } } });
      }
      if (/slowly/.test(text)) await new Promise((r) => { stop = r; setTimeout(r, 8000); });
      const stopped = stop === 'stopped'; stop = null;
      if (stopped) line('event_msg', { type: 'turn_aborted' });
      else {
        const reply = 'You said: ' + text.slice(0, 40);
        write({ method: 'item/started', params: { item: { type: 'agentMessage' } } });
        write({ method: 'item/agentMessage/delta', params: { delta: reply } });
        line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: reply }] } });
        write({ method: 'item/completed', params: { item: { type: 'agentMessage', text: reply } } });
      }
      write({ method: 'turn/completed', params: { turn: { id, status: stopped ? 'interrupted' : 'completed' } } });
    }
  }).on('close', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
}`;
