import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionFiles } from '../../apps/mypi/src/daemon/session-files.js';
import { tempDir } from '../helpers/tmp.js';

// 0.23: Claude Code and Codex transcripts on the Sessions page. Goldens on recorded, scrubbed
// samples (tests/fixtures/agents), plus synthetic lines for what the samples do not have.
const FIX = join(import.meta.dirname, '..', 'fixtures', 'agents');
const CLAUDE = join(FIX, 'claude-code-2.1.327');
const CODEX = join(FIX, 'codex-0.163.0');
let dir: { path: string; cleanup: () => Promise<void> };
beforeEach(async () => {
  dir = await tempDir('mypi-agent-files-');
});
afterEach(async () => {
  await dir.cleanup();
});
const shape = (items: ReturnType<SessionFiles['history']>['items']) =>
  items.map((i) =>
    i.kind === 'tool'
      ? `tool ${i.label}${i.error ? ' (error)' : ''}${i.output ? ` → ${i.output.head.slice(0, 40)}` : ''}`
      : i.kind === 'marker'
        ? `marker ${i.text}`
        : `${i.kind} ${i.text.slice(0, 40)}`,
  );

describe('Claude Code transcripts', () => {
  it('show what was asked, each tool with its result, and the reply', () => {
    const files = new SessionFiles();
    const file = join(CLAUDE, 'transcript-approvals.jsonl');
    const page = files.history(file);
    expect(files.formatOf(file)).toBe('claude');
    expect(shape(page.items)).toEqual([
      'user Run the shell command `touch first.txt` ',
      'tool Bash: touch first.txt → (Bash completed with no output)',
      'tool Bash: touch second.txt (error) → Blocked in the browser.',
      'assistant Results:\n\n- **`touch first.txt`**: succe',
    ]);
    expect(page.more).toBe(false);
    // A tool's whole output, from the line that holds its result.
    const blocked = page.items.find((i) => i.kind === 'tool' && i.error);
    expect(blocked?.kind === 'tool' && files.output(file, blocked.output!.entry)?.text).toBe(
      'Blocked in the browser.',
    );
  });

  it('a continued copy carries the earlier conversation', () => {
    const files = new SessionFiles();
    const items = shape(files.history(join(CLAUDE, 'transcript-fork.jsonl')).items);
    expect(items.slice(-2)).toEqual([
      'user Which file did you create earlier? Reply',
      'assistant first.txt',
    ]);
    expect(items[0]).toBe('user Run the shell command `touch first.txt` ');
  });

  it('follows a compaction, splits no reply, skips side runs and injected text, and pages', () => {
    const file = join(dir.path, 'c.jsonl');
    const line = (v: Record<string, unknown>) => `${JSON.stringify({ sessionId: 's', ...v })}\n`;
    writeFileSync(
      file,
      [
        line({
          type: 'user',
          uuid: 'u1',
          parentUuid: null,
          message: { role: 'user', content: 'Fix the build' },
        }),
        line({
          type: 'assistant',
          uuid: 'a1',
          parentUuid: 'u1',
          message: { id: 'm1', content: [{ type: 'thinking', thinking: 'Look at make first.' }] },
        }),
        line({
          type: 'assistant',
          uuid: 'a2',
          parentUuid: 'a1',
          message: {
            id: 'm1',
            content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make' } }],
          },
        }),
        line({
          type: 'user',
          uuid: 'r1',
          parentUuid: 'a2',
          isSidechain: true,
          message: { content: 'side' },
        }),
        line({
          type: 'system',
          uuid: 'b1',
          parentUuid: null,
          logicalParentUuid: 'a2',
          subtype: 'compact_boundary',
        }),
        line({
          type: 'user',
          uuid: 's1',
          parentUuid: 'b1',
          isCompactSummary: true,
          message: { content: 'Summary…' },
        }),
        line({
          type: 'user',
          uuid: 'u2',
          parentUuid: 's1',
          message: {
            content: [
              { type: 'text', text: '<system-reminder>Be brief.</system-reminder>' },
              { type: 'tool_result', tool_use_id: 't1', content: 'make: ok' },
              { type: 'text', text: '<mypi-recall>a note</mypi-recall>\nNow run the tests' },
            ],
          },
        }),
      ].join(''),
    );
    const files = new SessionFiles();
    expect(shape(files.history(file).items)).toEqual([
      'user Fix the build',
      'assistant ',
      // The result, saved after the compaction, still joins its call.
      'tool Bash: make → make: ok',
      'marker Earlier messages were summarised to save room.',
      'user Now run the tests',
    ]);
    expect(files.history(file).items[1]).toMatchObject({ thinking: 'Look at make first.' });
    // Paging: the two newest entries, then the rest.
    const last = files.history(file, undefined, 2);
    expect(last.more).toBe(true);
    // Appending: only what came after is new.
    appendFileSync(
      file,
      line({
        type: 'assistant',
        uuid: 'a3',
        parentUuid: 'u2',
        message: { id: 'm2', content: [{ type: 'text', text: 'Tests pass.' }] },
      }),
    );
    const next = files.after(file, 'u2');
    expect(shape(next.items)).toEqual(['assistant Tests pass.']);
    expect(next.leaf).toBe('a3');
  });
});

describe('Codex transcripts', () => {
  it('show messages, commands with their output, and a stop', () => {
    const files = new SessionFiles();
    const file = join(CODEX, 'rollout-approvals.jsonl');
    expect(shape(files.history(file).items)).toEqual([
      'user Run the shell command `touch first.txt`.',
      'assistant I’ll run each command separately and rep',
      'tool bash: touch first.txt → ',
      'assistant - `touch first.txt` succeeded with exit ',
      'user Which file did you create earlier? Then ',
      'user Stop counting at 20 and say steered-ok.',
      'marker Stopped.',
    ]);
    expect(files.formatOf(file)).toBe('codex');
  });

  it('read appended lines, and a failed command, an edit and a tool call', () => {
    const file = join(dir.path, 'rollout.jsonl');
    copyFileSync(join(CODEX, 'rollout-fork.jsonl'), file);
    const files = new SessionFiles();
    const first = files.history(file);
    expect(shape(first.items)).toEqual(['user Reply with exactly: fork-ok', 'assistant fork-ok']);
    const item = (item: Record<string, unknown>) =>
      `${JSON.stringify({ timestamp: '2026-11-20T03:00:00Z', type: 'event_msg', payload: { type: 'item_completed', item } })}\n`;
    appendFileSync(
      file,
      item({
        type: 'CommandExecution',
        command: ['/bin/bash', '-lc', 'make test'],
        aggregated_output: 'FAIL: 1 test\n',
        exit_code: 1,
      }) +
        item({
          type: 'FileChange',
          changes: { 'src/a.ts': { type: 'update', unified_diff: '-a\n+b' } },
        }) +
        item({
          type: 'McpToolCall',
          server: 'mypi',
          tool: 'memory_search',
          arguments: { query: 'deploy' },
          result: { content: [{ type: 'text', text: '2 notes' }] },
        }) +
        '{"not json\n',
    );
    const next = files.after(file, first.leaf);
    expect(shape(next.items)).toEqual([
      'tool bash: make test (error) → FAIL: 1 test\n',
      'tool edit: src/a.ts → src/a.ts (update)\n-a\n+b',
      'tool mypi: memory_search: deploy → 2 notes',
    ]);
    const failed = next.items[0]!;
    expect(failed.kind === 'tool' && files.output(file, failed.entry)?.text).toBe('FAIL: 1 test\n');
  });
});
