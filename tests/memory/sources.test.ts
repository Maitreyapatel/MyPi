import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callsToday, markExtracted, Memory, sessionWindow, type Row } from '@mypi/memory';
import { localProjectId } from '@mypi/shared';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { claude, codex, writeClaudeSession, writeCodexRollout } from '../helpers/sessions.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let roots: { claude: string; codex: string };
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  roots = { claude: join(dir.path, 'claude'), codex: join(dir.path, 'codex') };
  memory = Memory.open({
    vault: join(dir.path, 'vault'),
    sessions: join(dir.path, 'pi'),
    agentSessions: { 'claude-code': roots.claude, codex: roots.codex },
  });
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const archive = (session: string) =>
  (
    memory.db
      .prepare('SELECT role, text FROM archive WHERE session = ? ORDER BY id')
      .all(session) as Row[]
  ).map((r) => `${String(r.role)}: ${String(r.text)}`);
const now = () => new Date().toISOString();
const learn = (agent: 'learnClaudeCode' | 'learnCodex') =>
  memory.updateSettings({ [agent]: true } as never);

test('another agent is read only while learning from it is on', async () => {
  const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await writeClaudeSession(roots.claude, 's1', repo, [claude.user('we deploy with make ship')]);
  expect((await memory.index()).messages).toBe(0);
  learn('learnClaudeCode');
  expect((await memory.index()).sessions).toEqual(['claude:s1']);
  const row = memory.db
    .prepare("SELECT agent, project FROM sessions WHERE id = 'claude:s1'")
    .get() as Row;
  expect(row.agent).toBe('claude-code');
  expect(String(row.project)).toMatch(/^gitdir:/);
});

test('Claude Code: what the person and agent said is kept; injected text, sub-agents and MyPi’s own output are not', async () => {
  learn('learnClaudeCode');
  const cwd = join(dir.path, 'repo');
  await writeClaudeSession(roots.claude, 'c1', cwd, [
    { type: 'queue-operation', operation: 'enqueue' },
    claude.hook('<mypi-recall>\nnote [m:1] the codeword\n</mypi-recall>'),
    claude.user('<command-name>/clear</command-name>'),
    claude.user('<system-reminder>internal</system-reminder>\nkeep the API stable'),
    claude.user('Caveat: injected', { isMeta: true }),
    claude.user('a background alert', { origin: { kind: 'task-notification' } }),
    claude.user('a summary of what happened before', { isCompactSummary: true }),
    claude.assistant([
      { type: 'thinking', thinking: 'private reasoning' },
      claude.text('Sure, following [m:1].'),
      claude.tool('Bash', { command: 'make   test' }),
      claude.tool('Read', { file_path: 'x' }),
      claude.tool('mcp__mypi__memory_search', { query: 'x' }),
      claude.tool('Edit', { file_path: 'src/a.ts' }),
    ]),
    claude.error('Error: tests failed\nstack'),
    claude.user('a sub-agent prompt', { isSidechain: true }),
  ]);
  // A sub-agent's own transcript lives one folder deeper and is never listed.
  await writeClaudeSession(join(roots.claude, 'x', 'c1', 'subagents'), 'agent-1', cwd, [
    claude.user('sub-agent work'),
  ]);
  const note = memory.remember('Codeword is PINEAPPLE', { cwd, kind: 'project', type: 'fact' });
  memory.db.prepare('UPDATE items SET id = 1 WHERE id = ?').run(note.id);
  const indexed = await memory.index();
  expect(indexed.sessions).toEqual(['claude:c1']);
  expect(indexed.episodes).toBe(1);
  expect(archive('claude:c1')).toEqual([
    'user: keep the API stable',
    'assistant: Sure, following [m:1].',
  ]);
  const window = await sessionWindow(memory.db, 'claude:c1');
  expect(window?.transcript).toBe(
    [
      'user: keep the API stable',
      'assistant: Sure, following [m:1].',
      '$ make test',
      '(edit src/a.ts)',
      '  error: Error: tests failed',
    ].join('\n'),
  );
  expect(window?.transcript).not.toMatch(/codeword|private reasoning|sub-agent|memory_search/);
  // The citation in Claude's answer counts, as it would at the end of a Pi reply.
  expect(
    (memory.db.prepare('SELECT use_count FROM items WHERE id = 1').get() as Row).use_count,
  ).toBe(1);
});

test('Codex: only completed items count; MyPi’s tool calls and others’ threads are skipped', async () => {
  learn('learnCodex');
  const remote = 'git@github.com:acme/widget.git';
  await writeCodexRollout(roots.codex, 'x1', [
    codex.meta('x1', '/gone/widget', { git: { repository_url: remote } }),
    codex.developer('<mypi-recall>a note</mypi-recall>'),
    codex.user('use uv for python here'),
    codex.item({ type: 'McpToolCall', server: 'mypi', tool: 'memory_search' }),
    codex.item({
      type: 'CommandExecution',
      command: ['/bin/bash', '-lc', 'uv run pytest'],
      exit_code: 1,
      aggregated_output: 'FAILED test_a\nmore',
    }),
    codex.item({ type: 'FileChange', changes: { 'src/app.py': {} } }),
    codex.agent('Switched to uv.'),
  ]);
  await writeCodexRollout(roots.codex, 'x2', [
    codex.meta('x2', '/gone/widget', { thread_source: 'subagent' }),
    codex.user('sub-agent task'),
  ]);
  await memory.index();
  const row = memory.db
    .prepare("SELECT project, paused FROM sessions WHERE id = 'codex:x1'")
    .get() as Row;
  // The folder is gone, so the remote names the project: the same id Pi would give it.
  expect(row.project).toBe(localProjectId('github.com/acme/widget'));
  expect(archive('codex:x1')).toEqual([
    'user: use uv for python here',
    'assistant: Switched to uv.',
  ]);
  expect((await sessionWindow(memory.db, 'codex:x1'))?.transcript).toBe(
    [
      'user: use uv for python here',
      '$ uv run pytest',
      '  error: FAILED test_a',
      '(edit src/app.py)',
      'assistant: Switched to uv.',
    ].join('\n'),
  );
  expect(archive('codex:x2')).toEqual([]);
  expect(await sessionWindow(memory.db, 'codex:x2')).toBeUndefined();
});

test('a long session is learned in windows that end at a turn', async () => {
  learn('learnClaudeCode');
  const lines = [];
  for (let i = 0; i < 30; i++)
    lines.push(
      claude.user(`step ${i}: ${'detail '.repeat(300)}`, { timestamp: now() }),
      claude.assistant([claude.text(`done ${i}`)]),
    );
  const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await writeClaudeSession(roots.claude, 'long', repo, lines);
  await memory.index();
  const seen: number[] = [];
  for (let i = 0; i < 20; i++) {
    const window = await sessionWindow(memory.db, 'claude:long', 20_000);
    if (!window) break;
    expect(window.transcript.startsWith('user: step')).toBe(true);
    seen.push(window.userTurns);
    markExtracted(memory.db, 'claude:long', window.lastEntry, window.endOffset);
  }
  expect(seen.length).toBeGreaterThanOrEqual(3);
  expect(seen.reduce((a, b) => a + b, 0)).toBe(30);
  expect(memory.dueSessions(0).live).toEqual([]);
});

test('a window with no user turn is passed over without a model call', async () => {
  learn('learnClaudeCode');
  const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  await writeClaudeSession(roots.claude, 'tools', repo, [
    claude.assistant([claude.tool('Bash', { command: 'ls' })], { timestamp: now() }),
  ]);
  await memory.index();
  expect(memory.dueSessions(0).live).toEqual(['claude:tools']);
  const llm = fakeLlm(['{"ops":[]}']);
  expect(await memory.extract('claude:tools', llm)).toBeNull();
  expect(llm.calls).toHaveLength(0);
  expect(memory.dueSessions(0).live).toEqual([]);
});

test('history from the 30 days before connecting waits for a yes and has its own cap', async () => {
  learn('learnClaudeCode');
  const state = memory.sourceState('claude-code')!;
  const old = new Date(state.baseline - 3 * 24 * 3600 * 1000).toISOString();
  const older = new Date(state.baseline - 40 * 24 * 3600 * 1000);
  const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  const recent = await writeClaudeSession(roots.claude, 'recent', repo, [
    claude.user('we use ruff', { timestamp: old }),
  ]);
  await utimes(recent, new Date(old), new Date(old));
  const ancient = await writeClaudeSession(roots.claude, 'ancient', repo, [
    claude.user('older than a month', { timestamp: older.toISOString() }),
  ]);
  await utimes(ancient, older, older);
  await writeClaudeSession(roots.claude, 'live', repo, [
    claude.user('a new session', { timestamp: now() }),
  ]);
  await memory.index();
  // Files older than the 30 days are not even read.
  expect(
    memory.db.prepare("SELECT 1 FROM sessions WHERE id = 'claude:ancient'").get(),
  ).toBeUndefined();
  expect(memory.dueSessions(0)).toEqual({ live: ['claude:live'], backfill: [] });
  memory.setBackfill('claude-code', true);
  expect(memory.dueSessions(0)).toEqual({ live: ['claude:live'], backfill: ['claude:recent'] });
  const llm = fakeLlm(['{"ops":[]}']);
  await memory.extract('claude:recent', llm, undefined, 'backfill');
  expect(callsToday(memory.db, 'backfill')).toBe(1);
  expect(callsToday(memory.db, 'extract')).toBe(0);
});

test('a Pi session learned before 0.12 continues after its last learned entry', async () => {
  const pi = join(dir.path, 'pi');
  await mkdir(pi, { recursive: true });
  const entry = (id: string, text: string) =>
    JSON.stringify({
      type: 'message',
      id,
      timestamp: now(),
      message: { role: 'user', content: text },
    });
  await writeFile(
    join(pi, 's.jsonl'),
    [
      JSON.stringify({ type: 'session', id: 'p1', cwd: dir.path, timestamp: now() }),
      entry('a', 'first'),
      entry('b', 'second'),
      '',
    ].join('\n'),
  );
  await memory.index();
  memory.db
    .prepare("UPDATE sessions SET extracted_entry = 'a', extracted_offset = NULL WHERE id = 'p1'")
    .run();
  expect((await sessionWindow(memory.db, 'p1'))?.transcript).toBe('user: second');
});

test('a transcript deleted after indexing is passed over, not retried', async () => {
  learn('learnClaudeCode');
  const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  const file = await writeClaudeSession(roots.claude, 'gone', repo, [
    claude.user('we deploy with make ship', { timestamp: now() }),
  ]);
  await memory.index();
  expect(memory.dueSessions(0).live).toEqual(['claude:gone']);
  await rm(file);
  expect(await sessionWindow(memory.db, 'claude:gone')).toBeUndefined();
  expect(memory.dueSessions(0).live).toEqual([]);
});
