import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionFiles } from '../../apps/mypi/src/daemon/session-files.js';

// A Pi session file as the Sessions page reads it: the branch ending at the last entry, tool calls
// joined with their results, long text cut with a way to the rest, and a file that grows or is
// rewritten read correctly.
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'mypi-files-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let at = Date.parse('2026-11-18T10:00:00Z');
const t = () => new Date((at += 1000)).toISOString();
const header = { type: 'session', version: 3, id: 'sess-1', timestamp: t(), cwd: '/work/api' };
const message = (id: string, parentId: string | null, m: Record<string, unknown>) => ({
  type: 'message',
  id,
  parentId,
  timestamp: t(),
  message: { timestamp: at, ...m },
});
const user = (id: string, parent: string | null, text: string) =>
  message(id, parent, { role: 'user', content: [{ type: 'text', text }] });
const assistant = (
  id: string,
  parent: string | null,
  text: string,
  calls: Record<string, unknown>[] = [],
) =>
  message(id, parent, {
    role: 'assistant',
    content: [
      ...(text ? [{ type: 'text', text }] : []),
      ...calls.map((c) => ({ type: 'toolCall', ...c })),
    ],
    stopReason: calls.length ? 'toolUse' : 'stop',
  });
const result = (id: string, parent: string, call: string, text: string, isError = false) =>
  message(id, parent, {
    role: 'toolResult',
    toolCallId: call,
    toolName: 'bash',
    content: [{ type: 'text', text }],
    isError,
  });
const write = (name: string, lines: unknown[]) => {
  const file = join(dir, name);
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
};

describe('session files', () => {
  it('shows the current branch, with each tool call and its result together', () => {
    const file = write('branch.jsonl', [
      header,
      user('u1', null, '<mypi-context>\nnotes\n</mypi-context>\n\nRun the tests'),
      assistant('a1', 'u1', 'Running them.', [
        { id: 'c1', name: 'bash', arguments: { command: 'npm test' } },
      ]),
      result('r1', 'a1', 'c1', 'ok 12 tests'),
      assistant('a2', 'r1', 'All pass.'),
      // An abandoned branch from u1, then the branch the session is on now.
      user('u2', 'u1', 'Old idea'),
      assistant('a3', 'r1', 'Back on the first branch.'),
    ]);
    const files = new SessionFiles();
    const { items, leaf, more } = files.history(file);
    expect(leaf).toBe('a3');
    expect(more).toBe(false);
    expect(items.map((i) => [i.kind, i.id])).toEqual([
      ['user', 'u1'],
      ['assistant', 'a1'],
      ['tool', 'c1'],
      ['assistant', 'a3'],
    ]);
    expect(items[0]).toMatchObject({ text: 'Run the tests' });
    expect(items[2]).toMatchObject({
      label: 'bash: npm test',
      output: { head: 'ok 12 tests', cut: false },
    });
  });

  it('reads what was appended, waits for a half-written line, and reads a rewritten file again', () => {
    const file = write('grow.jsonl', [header, user('u1', null, 'Hello')]);
    const files = new SessionFiles();
    expect(files.after(file, 'u1')).toEqual({ items: [], leaf: 'u1', reset: false });
    appendFileSync(file, JSON.stringify(assistant('a1', 'u1', 'Hi there.')) + '\n');
    const half = JSON.stringify(user('u2', 'a1', 'More'));
    appendFileSync(file, half.slice(0, 20));
    expect(files.after(file, 'u1').items.map((i) => i.id)).toEqual(['a1']);
    appendFileSync(file, half.slice(20) + '\n');
    expect(files.after(file, 'a1').items.map((i) => i.id)).toEqual(['u2']);
    // Rewritten (Pi does that): the old leaf is gone, so the page starts again.
    write('grow.jsonl', [header, user('x1', null, 'Fresh start')]);
    expect(files.after(file, 'u2')).toMatchObject({ reset: true, leaf: 'x1' });
  });

  it('cuts long text and output, and gives the whole output in parts', () => {
    const big = Array.from({ length: 40_000 }, (_, i) => `line ${i} — résumé`).join('\n');
    const file = write('big.jsonl', [
      header,
      user('u1', null, 'go'),
      assistant('a1', 'u1', '', [
        { id: 'c1', name: 'bash', arguments: { command: 'cat big.log' } },
      ]),
      result('r1', 'a1', 'c1', big),
      {
        type: 'compaction',
        id: 'k1',
        parentId: 'r1',
        timestamp: t(),
        summary: 'x',
        firstKeptEntryId: 'r1',
        tokensBefore: 1,
      },
    ]);
    const files = new SessionFiles();
    const { items } = files.history(file);
    const tool = items.find((i) => i.kind === 'tool')!;
    expect(tool.kind === 'tool' && tool.output?.cut).toBe(true);
    expect(tool.kind === 'tool' && Buffer.byteLength(tool.output!.head)).toBeLessThanOrEqual(2048);
    expect(tool.kind === 'tool' && tool.output!.tail.endsWith('line 39999 — résumé')).toBe(true);
    expect(items.at(-1)).toMatchObject({
      kind: 'marker',
      text: 'Earlier messages were summarised to save room.',
    });
    // The whole output, a megabyte at a time, ending each part at a line.
    let offset: number | null = 0;
    let all = '';
    while (offset !== null) {
      const part: { text: string; next: number | null } = files.output(file, 'r1', offset)!;
      if (part.next !== null) expect(part.text.endsWith('\n')).toBe(true);
      all += part.text;
      offset = part.next;
    }
    expect(all).toBe(big);
  });

  it('pages history from the end', () => {
    const lines: unknown[] = [header];
    let parent: string | null = null;
    for (let i = 0; i < 250; i++) {
      lines.push(user(`u${i}`, parent, `message ${i}`));
      parent = `u${i}`;
    }
    const file = write('long.jsonl', lines);
    const files = new SessionFiles();
    const last = files.history(file, undefined, 200);
    expect(last.items).toHaveLength(200);
    expect(last.more).toBe(true);
    expect(last.items[0]).toMatchObject({ id: 'u50' });
    const earlier = files.history(file, 'u50', 200);
    expect(earlier.items.map((i) => i.id)).toEqual(Array.from({ length: 50 }, (_, i) => `u${i}`));
    expect(earlier.more).toBe(false);
  });
});

describe('session alerts', () => {
  it('say what happened, never what the session said', async () => {
    const { messageFor } = await import('../../apps/mypi/src/daemon/notify.js');
    const settings = { notifyKept: true, notifyDone: true } as never;
    const done = messageFor(
      { type: 'sessions.alert', at: 1, kind: 'done', project: 'api' } as never,
      settings,
    );
    expect(done).toMatchObject({
      title: 'MyPi · session done',
      body: 'Your session in api finished its turn.',
      priority: 'default',
    });
    const waiting = messageFor(
      { type: 'sessions.alert', at: 1, kind: 'waiting', waiting: 'approval', project: '' } as never,
      settings,
    );
    expect(waiting).toMatchObject({
      title: 'MyPi · a session needs you',
      body: 'A session asks before running something.',
      priority: 'high',
    });
    const failed = messageFor(
      { type: 'sessions.alert', at: 1, kind: 'failed', project: 'api' } as never,
      settings,
    );
    expect(failed).toMatchObject({
      title: 'MyPi · session stopped',
      body: 'Your session in api stopped with an error.',
      priority: 'high',
    });
  });
});
