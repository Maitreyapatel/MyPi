import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SESSION_SOURCES as SOURCES,
  type ParsedCall,
  type ParsedLine,
  type ParsedResult,
} from '@mypi/memory';
import type { Agent } from '@mypi/shared';
import { claude, codex } from '../helpers/sessions.js';

// 0.33 (STEP1 E5): the parsers keep each shell command and edit with its call's id, how it
// ended, and the branch. The recorded samples under tests/fixtures/agents show what the agents
// write; the `synthetic-*` files beside them are hand-made lines in the same format, for the
// cases no sample has. Everything in them is made up.
const FIX = fileURLToPath(new URL('../fixtures/agents/', import.meta.url));
const lines = async (file: string) =>
  (await readFile(join(FIX, file), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
/** Everything a file's lines say of calls, results and the branch. */
async function read(agent: Agent, file: string) {
  const parsed: ParsedLine[] = (await lines(file)).map((line) => SOURCES[agent].parse(line));
  return {
    parsed,
    calls: parsed.flatMap((p) => p.calls ?? []),
    results: parsed.flatMap((p) => p.results ?? []),
    branches: [...new Set(parsed.flatMap((p) => (p.branch ? [p.branch] : [])))],
    entries: parsed.flatMap((p) => p.entries ?? []),
  };
}
const call = (c: ParsedCall) => [
  c.call,
  c.tool,
  c.command ?? c.paths,
  ...(c.ok !== undefined ? [c.ok, c.why ?? null] : []),
];
const result = (r: ParsedResult) => [r.call, r.ok, r.why ?? null];

describe('Claude Code: the parser keeps each call, its result and the branch', () => {
  it('reads the recorded sample: one command ran, one was refused', async () => {
    const { calls, results, branches, parsed } = await read(
      'claude-code',
      'claude-code-2.1.327/transcript-approvals.jsonl',
    );
    expect(calls.map(call)).toEqual([
      ['toolu_012BBBtBZZzFKPKB3GmUaqEo', 'shell', 'touch first.txt'],
      ['toolu_016TGE5bgR584jNouqPM1n1p', 'shell', 'touch second.txt'],
    ]);
    // The refused one is neither a pass nor a failure, though Claude Code marks it an error.
    expect(results.map(result)).toEqual([
      ['toolu_012BBBtBZZzFKPKB3GmUaqEo', true, null],
      ['toolu_016TGE5bgR584jNouqPM1n1p', null, 'refused'],
    ]);
    expect(branches).toEqual(['master']);
    expect(new Set(parsed.flatMap((p) => (p.cwd ? [p.cwd] : [])))).toEqual(new Set(['/work/repo']));
  });

  it('reads every way a call can end', async () => {
    const { calls, results, branches } = await read(
      'claude-code',
      'claude-code-2.1.327/synthetic-transcript-checks.jsonl',
    );
    expect(calls.map(call)).toEqual([
      ['toolu_edit1', 'edit', ['/work/api/src/due.ts']],
      ['toolu_test1', 'shell', 'pnpm test'],
      ['toolu_lint1', 'shell', 'pnpm lint | tail -5'],
      ['toolu_types1', 'shell', 'pnpm typecheck'],
      ['toolu_build1', 'shell', 'pnpm build'],
      ['toolu_bench1', 'shell', 'pnpm bench'],
      ['toolu_sleep1', 'shell', 'sleep 40; pnpm test'],
      ['toolu_e2e1', 'shell', 'pnpm test:e2e'],
      ['toolu_edit2', 'edit', ['/work/api/src/zone.ts']],
      ['toolu_edit3', 'edit', ['/work/api/tests/due.test.ts']],
      ['toolu_chain1', 'shell', 'pnpm lint && pnpm test'],
    ]);
    expect(results.map(result)).toEqual([
      ['toolu_edit1', true, null],
      ['toolu_test1', true, null],
      ['toolu_lint1', true, null],
      // A check that failed: an error with an exit code.
      ['toolu_types1', false, null],
      // A permission the person refused.
      ['toolu_build1', null, 'refused'],
      // Left running in the background: nobody can know how it ended.
      ['toolu_bench1', null, null],
      // Claude Code did not run it.
      ['toolu_sleep1', null, 'refused'],
      // The person stopped it while it ran, and interrupted the edit after it.
      ['toolu_e2e1', null, 'refused'],
      ['toolu_edit2', null, 'refused'],
      ['toolu_edit3', true, null],
      ['toolu_chain1', true, null],
    ]);
    expect(branches).toEqual(['fix/due-dates']);
  });

  it('gives no branch for a detached HEAD, and reads a result of any tool', () => {
    const parse = (line: Record<string, unknown>) => SOURCES['claude-code'].parse(line);
    expect(parse({ ...claude.user('hello'), cwd: '/work/api', gitBranch: 'HEAD' }).branch).toBe(
      undefined,
    );
    // A stateless parser cannot know which tool a result is for: the index matches it by id.
    expect(parse(claude.error('ENOENT: no such file')).results).toEqual([
      { call: 'x', at: expect.any(Number), ok: false, printed: 'ENOENT: no such file' },
    ]);
    // Several results in one line: what the line says of "its" result is not read for any.
    const two = parse({
      type: 'user',
      uuid: 'u-two',
      timestamp: '2026-11-21T09:00:00.000Z',
      toolDenialKind: 'permission-rule',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'ok' },
          { type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'Exit code 1' },
        ],
      },
    });
    expect((two.results ?? []).map(result)).toEqual([
      ['a', true, null],
      ['b', false, null],
    ]);
  });
});

describe('Codex: a call carries its own result', () => {
  it('reads the recorded sample: the declined command left no item in the rollout', async () => {
    const { calls, results, branches } = await read(
      'codex',
      'codex-0.163.0/rollout-approvals.jsonl',
    );
    expect(calls).toEqual([
      {
        call: 'exec-c3a17f50-1f39-4eb6-828c-a357f27b3897',
        at: Date.parse('2026-11-20T02:31:36.269Z'),
        tool: 'shell',
        command: 'touch first.txt',
        cwd: '/work/repo',
        ok: true,
      },
    ]);
    expect(results).toEqual([]);
    // This sample's header names no git state.
    expect(branches).toEqual([]);
  });

  it('reads the exit code, a declined call, a failure with no exit code, and the branch', async () => {
    const { calls, branches, entries } = await read(
      'codex',
      'codex-0.163.0/synthetic-rollout-checks.jsonl',
    );
    expect(calls.map(call)).toEqual([
      ['patch-1', 'edit', ['/work/api/src/due.ts'], true, null],
      ['exec-test1', 'shell', 'pnpm test', true, null],
      ['exec-lint1', 'shell', 'pnpm lint', false, null],
      ['exec-test2', 'shell', 'pnpm test', null, 'refused'],
      ['exec-bench1', 'shell', 'pnpm bench', false, null],
      ['patch-2', 'edit', ['/work/api/src/zone.ts'], null, 'refused'],
      ['exec-chain1', 'shell', 'pnpm lint && pnpm test', true, null],
      ['exec-hidden1', 'shell', 'pnpm typecheck 2>&1 | tail -3', true, null],
    ]);
    expect(new Set(calls.map((c) => c.cwd))).toEqual(new Set(['/work/api', undefined]));
    expect(branches).toEqual(['fix/due-dates']);
    // The bug this fixes: a declined command read as one that ran and passed. It now reads as
    // every other command that did not succeed does: the command, then why.
    const said = entries.map((e) => `${e.kind}: ${e.text}`);
    const at = said.indexOf('error: Declined: the command did not run.');
    expect(said[at - 1]).toBe('tool: $ pnpm test');
    expect(said).toContain('error: src/due.ts');
    expect(said).toContain('error: The command failed.');
    // A command that passed has no error after it.
    expect(said.filter((line) => line.startsWith('error: '))).toHaveLength(3);
  });

  it('reads an exit code written as text, and an item with no word on its end', () => {
    const parse = (item: Record<string, unknown>) =>
      SOURCES.codex.parse(codex.item({ type: 'CommandExecution', ...item })).calls?.[0];
    expect(parse({ command: ['bash', '-lc', 'pnpm test'], exit_code: '2' })).toMatchObject({
      ok: false,
    });
    expect(parse({ command: 'pnpm test', exitCode: 0 })).toMatchObject({ ok: true });
    // What it printed comes along, to read a code from that the line printed itself (0.36).
    const line = {
      command: 'pnpm test; echo "exit=$?"',
      aggregated_output: 'exit=1',
      exit_code: 0,
    };
    expect(parse(line)).toMatchObject({ ok: true, printed: 'exit=1' });
    const open = parse({ command: 'pnpm test' });
    expect(open).toMatchObject({ command: 'pnpm test', ok: null });
    expect(open?.why).toBeUndefined();
    // An edit with no status is taken as made.
    expect(
      SOURCES.codex.parse(codex.item({ type: 'FileChange', changes: { 'a.py': {}, 'b.py': {} } }))
        .calls,
    ).toEqual([
      {
        call: expect.any(String),
        at: expect.any(Number),
        tool: 'edit',
        paths: ['a.py', 'b.py'],
        ok: true,
      },
    ]);
  });
  // Codex until late 2025 wrote what was said as `user_message` and `agent_message` events (codex-rs/core/src/rollout/
  // policy.rs and protocol.rs at rust-v0.46.0). An import reads such old sessions too (0.40).
  it('reads what was said in the older events, and leaves out the context Codex added', () => {
    const line = (payload: Record<string, unknown>) => ({
      timestamp: '2025-10-02T09:00:00.000Z',
      type: 'event_msg',
      payload,
    });
    const at = Date.parse('2025-10-02T09:00:00.000Z');
    const read = (payload: Record<string, unknown>) => SOURCES.codex.parse(line(payload)).entries;
    expect(read({ type: 'user_message', message: 'Use pnpm here.' })).toEqual([
      { id: expect.any(String), at, kind: 'user', text: 'Use pnpm here.' },
    ]);
    expect(read({ type: 'user_message', message: 'Fix it.', kind: 'plain' })?.[0]?.text).toBe(
      'Fix it.',
    );
    expect(read({ type: 'agent_message', message: 'Done.' })).toEqual([
      { id: expect.any(String), at, kind: 'assistant', text: 'Done.' },
    ]);
    for (const kind of ['environment_context', 'user_instructions'])
      expect(read({ type: 'user_message', message: '<cwd>/work</cwd>', kind })).toBeUndefined();
    expect(read({ type: 'user_message', message: '  ' })).toBeUndefined();
    // Two lines of the same second are two entries.
    const a = read({ type: 'user_message', message: 'One.' })![0]!.id;
    const b = read({ type: 'user_message', message: 'Two.' })![0]!.id;
    expect(a).not.toBe(b);
  });
});

describe('Pi: calls, results, and the person’s own commands', () => {
  it('reads every way a call can end', async () => {
    const { calls, results, entries } = await read('pi', 'pi-1.3.0/synthetic-session-checks.jsonl');
    expect(calls.map(call)).toEqual([
      ['call_write1', 'edit', ['src/zone.ts']],
      ['call_edit1', 'edit', ['src/due.ts']],
      ['call_test1', 'shell', 'pnpm test'],
      ['call_lint1', 'shell', 'pnpm lint'],
      ['call_types1', 'shell', 'pnpm typecheck'],
      ['call_e2e1', 'shell', 'pnpm test:e2e'],
      ['call_build1', 'shell', 'pnpm build'],
      ['call_build2', 'shell', 'pnpm build'],
      ['call_build3', 'shell', 'pnpm build'],
      ['call_build4', 'shell', 'pnpm build'],
      ['call_bench1', 'shell', 'pnpm bench'],
      // `!pnpm test` and `!pnpm lint` typed by the person, and one they cancelled.
      ['e24', 'shell', 'pnpm test', true, null],
      ['e25', 'shell', 'pnpm lint', false, null],
      ['e26', 'shell', 'pnpm bench', null, 'refused'],
    ]);
    expect(results.map(result)).toEqual([
      ['call_write1', true, null],
      ['call_edit1', true, null],
      ['call_test1', true, null],
      ['call_lint1', false, null],
      // Stopped before it ran; stopped while it ran.
      ['call_types1', null, 'refused'],
      ['call_e2e1', null, 'refused'],
      // Blocked at the terminal, from a browser, by silence, and by an extension with no word.
      ['call_build1', null, 'refused'],
      ['call_build2', null, 'refused'],
      ['call_build3', null, 'refused'],
      ['call_build4', null, 'refused'],
      // A command that ran out of time did not pass.
      ['call_bench1', false, null],
    ]);
    // The bug this fixes: a file Pi wrote whole read `(write path)`, which nothing looked for.
    expect(entries.filter((e) => e.kind === 'tool').map((e) => e.text)).toEqual([
      '(edit src/zone.ts)',
      '(edit src/due.ts)',
      '$ pnpm test',
      '$ pnpm lint',
      '$ pnpm typecheck',
      '$ pnpm test:e2e',
      '$ pnpm build',
      '$ pnpm build',
      '$ pnpm build',
      '$ pnpm build',
      '$ pnpm bench',
    ]);
  });

  it('takes a failure that only looks like a refusal as a failure', () => {
    const answer = (text: string, isError = true) =>
      SOURCES.pi.parse({
        type: 'message',
        id: 'r1',
        timestamp: '2026-11-21T09:00:00.000Z',
        message: {
          role: 'toolResult',
          toolCallId: 'c1',
          toolName: 'bash',
          content: [{ type: 'text', text }],
          isError,
        },
      }).results?.[0];
    for (const text of [
      'error: Operation aborted by the server\n\nCommand exited with code 1',
      'Stopped. The build is broken.\n\nCommand exited with code 2',
      'Blocked at the terminal is what the test expected\n\nCommand exited with code 1',
      'Command terminated without an exit code',
    ])
      expect(answer(text), text).toMatchObject({ ok: false });
    // The same words in a result that is no error say nothing.
    expect(answer('Operation aborted', false)).toMatchObject({ ok: true });
  });
});
