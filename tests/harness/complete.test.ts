import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentLlm, ALONE_BASE, forgetDetected, parseFeatures } from '@mypi/harness';
import { fakeAgents } from '../helpers/fake-agents.js';
import { tempDir } from '../helpers/tmp.js';

// 0.23: one-shot answers (learning, critic, summaries) through Claude Code or Codex, isolated: no
// tools of theirs, none of the person's settings or hooks, nothing saved in their history.
let dir: { path: string; cleanup: () => Promise<void> };
let log: string;
beforeEach(async () => {
  dir = await tempDir('mypi-complete-');
  log = join(dir.path, 'calls.jsonl');
  forgetDetected();
});
afterEach(async () => {
  await dir.cleanup();
});
/** One line the stand-in logged: how it was started, or what thread it was asked for. */
interface Call {
  args: string[];
  cwd: string;
  system: string | null;
  harness: string | null;
  claudecode: string | null;
  mentions: string | null;
  thread: Record<string, unknown> & { model?: string };
}
const calls = () =>
  readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Call);
const CLAUDE = `(args) => {
  const fs = require('fs');
  const i = args.indexOf('--system-prompt-file');
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(),
    system: i >= 0 ? fs.readFileSync(args[i + 1], 'utf8') : null,
    harness: process.env.MYPI_HARNESS ?? null, claudecode: process.env.CLAUDECODE ?? null,
    mentions: process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS ?? null }) + '\\n');
  const rl = require('readline').createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const m = JSON.parse(line);
    if (m.type !== 'user') return;
    const fail = process.env.FAKE_FAIL;
    process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', tools: [] }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: !!fail,
      result: fail || 'answer to: ' + m.message.content,
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, total_cost_usd: 0.01 }) + '\\n');
  });
  rl.on('close', () => process.exit(0));
}`;
const CODEX = `(args) => {
  const fs = require('fs');
  if (args[0] === 'features') {
    console.log(['apps  stable  true', 'shell_tool  stable  true', 'code_mode_host  stable  true',
      'hooks  stable  true', 'memories  stable  false', 'collaboration_modes  removed  true',
      'fast_mode  stable  true'].join('\\n'));
    process.exit(0);
  }
  if (args[0] !== 'app-server') process.exit(2);
  const write = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  const note = (m) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(m) + '\\n');
  note({ args, cwd: process.cwd(), harness: process.env.MYPI_HARNESS ?? null });
  require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const m = JSON.parse(line);
    const fail = process.env.FAKE_FAIL;
    if (m.method === 'initialize') write({ id: m.id, result: {} });
    if (m.method === 'thread/start') { note({ thread: m.params }); write({ id: m.id, result: { thread: { id: 't1' } } }); }
    if (m.method === 'turn/start') {
      write({ id: m.id, result: { turn: { id: 'u1' } } });
      if (!fail) write({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'answer to: ' + m.params.input[0].text } } });
      write({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 20, outputTokens: 7 } } } });
      write({ method: 'turn/completed', params: { turn: { id: 'u1', status: fail ? 'failed' : 'completed', error: fail ? { message: fail } : null } } });
    }
  });
}`;
const env = (bin: string, extra: Record<string, string> = {}) => ({
  PATH: `${bin}:/usr/bin:/bin`,
  HOME: join(dir.path, 'home'),
  FAKE_LOG: log,
  CLAUDECODE: '1',
  CLAUDE_CODE_SESSION_ID: 'outer',
  ...extra,
});

describe('one-shot answers through another agent', () => {
  it('Claude Code: no tools, settings or history of its own, in a scratch folder', async () => {
    const bin = fakeAgents(dir.path, { claude: { run: CLAUDE } });
    const llm = (await agentLlm('claude-code/haiku', env(bin)))!;
    expect(llm.label).toBe('claude-code/haiku');
    const answer = await llm.complete('You extract notes.', 'The session text');
    expect(answer).toEqual({
      text: 'answer to: The session text',
      usage: { input: 110, output: 5, cost: 0.01 },
    });
    const [call] = calls();
    expect(call!.args).toEqual(
      expect.arrayContaining([
        '-p',
        '--tools',
        '',
        '--strict-mcp-config',
        '--setting-sources',
        '',
        '--no-session-persistence',
        '--model',
        'haiku',
      ]),
    );
    expect(call!.args).not.toContain('--mcp-config');
    expect(call!.system).toBe('You extract notes.');
    // MyPi's own hooks stay out; the outer Claude Code session's variables are not passed on.
    // An `@/path` in the text brings no file into the call (0.35).
    expect(call).toMatchObject({ harness: '1', claudecode: null, mentions: '1' });
    expect(call!.cwd).not.toBe(process.cwd());
    expect(existsSync(call!.cwd)).toBe(false);
  }, 30_000);

  it('Codex: every feature that adds a tool off, read-only, ephemeral, no MCP servers', async () => {
    const bin = fakeAgents(dir.path, { codex: { run: CODEX } });
    const llm = (await agentLlm('codex/default', env(bin)))!;
    const answer = await llm.complete('You extract notes.', 'The session text');
    expect(answer).toEqual({
      text: 'answer to: The session text',
      usage: { input: 20, output: 7, cost: 0 },
    });
    const [start, thread] = calls();
    expect(start!.args).toEqual([
      'app-server',
      '--disable',
      'apps',
      '--disable',
      'shell_tool',
      '--disable',
      'hooks',
      '-c',
      'web_search="disabled"',
      '-c',
      'mcp_servers={}',
      '-c',
      'skills.include_instructions=false',
    ]);
    expect(start!.harness).toBe('1');
    expect(thread!.thread).toMatchObject({
      ephemeral: true,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions: 'You extract notes.',
    });
    expect(thread!.thread.model).toBeUndefined();
    expect(thread!.thread).not.toHaveProperty('baseInstructions');
  }, 30_000);

  it('Codex, for an answer nobody reads first: MyPi’s base instructions, not config.toml’s', async () => {
    const bin = fakeAgents(dir.path, { codex: { run: CODEX } });
    const llm = (await agentLlm('codex/default', env(bin), { alone: true }))!;
    await llm.complete('You answer.', 'A question');
    expect(calls()[1]!.thread).toMatchObject({
      baseInstructions: ALONE_BASE,
      developerInstructions: 'You answer.',
    });
  }, 30_000);

  it('a failure says what the agent said; a Pi model or an agent that cannot run gives none', async () => {
    const bin = fakeAgents(dir.path, {
      claude: { run: CLAUDE },
      codex: { run: CODEX, version: '0.100.0' },
    });
    const claude = (await agentLlm(
      'claude-code/default',
      env(bin, { FAKE_FAIL: 'Usage limit reached' }),
    ))!;
    await expect(claude.complete('s', 'u')).rejects.toThrow('Claude Code: Usage limit reached');
    expect(await agentLlm('anthropic/claude-opus-5-5', env(bin))).toBeNull();
    expect(await agentLlm('codex/default', env(bin))).toBeNull();
  }, 30_000);

  it('reads the feature table Codex prints', () => {
    expect(
      parseFeatures('apps   stable   true\nunder_dev   under development   false\n\n'),
    ).toEqual([
      { name: 'apps', stage: 'stable', on: true },
      { name: 'under_dev', stage: 'under development', on: false },
    ]);
  });
});
