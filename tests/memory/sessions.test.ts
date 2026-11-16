import { afterEach, beforeEach, expect, test } from 'vitest';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  indexSessions,
  openDb,
  parseCompactionSummary,
  sessionWindow,
  markExtracted,
  type Db,
} from '@mypi/memory';
import { assistantMsg, tempDir, toolResult, userMsg, writeSession } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let db: Db;
beforeEach(async () => {
  dir = await tempDir();
  db = openDb(join(dir.path, 'mypi.sqlite'));
});
afterEach(async () => {
  db.close();
  await dir.cleanup();
});

const SUMMARY = `## Goal
Speed up the data loader.

## Constraints & Preferences
- Keep the public API.

## Progress
### Done
- Profiled collate.
### In Progress
- Rewriting collate in numpy.
### Blocked
- Waiting on GPU box.

## Key Decisions
- **Use numpy**: torch collate was the bottleneck.

## Next Steps
1. Benchmark the numpy collate.
2. Open a PR.
`;

test('parses Pi compaction summaries into episode fields', () => {
  const parsed = parseCompactionSummary(SUMMARY);
  expect(parsed.goal).toBe('Speed up the data loader.');
  expect(parsed.decisions).toEqual(['**Use numpy**: torch collate was the bottleneck.']);
  expect(parsed.openThreads).toEqual(['Rewriting collate in numpy.', 'Waiting on GPU box.']);
  expect(parsed.nextStep).toBe('Benchmark the numpy collate.');
});

test('indexes transcripts and compactions incrementally, ignoring an unfinished last line', async () => {
  const sessions = join(dir.path, 'sessions');
  const file = await writeSession(sessions, 's1', dir.path, [
    userMsg('please use pnpm in this repo'),
    assistantMsg('ok, switching to pnpm', [
      { name: 'bash', arguments: { command: 'pnpm install' } },
    ]),
    toolResult('bash', 'ERR_PNPM_NO_LOCKFILE missing lockfile\nmore', true),
    {
      type: 'compaction',
      id: 'c1',
      timestamp: '2026-11-13T01:00:00.000Z',
      summary: SUMMARY,
      firstKeptEntryId: 'x',
      tokensBefore: 1,
    },
  ]);
  await appendFile(file, '{"type":"message","id":"partial"');
  const roots = [{ agent: 'pi' as const, root: sessions, since: 0 }];
  const first = await indexSessions(db, roots);
  expect(first).toMatchObject({ messages: 2, episodes: 1, sessions: ['s1'] });
  const again = await indexSessions(db, roots);
  expect(again.messages).toBe(0);

  await appendFile(
    file,
    `,"timestamp":"2026-11-13T02:00:00.000Z","message":{"role":"user","content":"and run tests"}}\n`,
  );
  const third = await indexSessions(db, roots);
  expect(third.messages).toBe(1);

  const delta = await sessionWindow(db, 's1');
  expect(delta?.transcript).toContain('user: please use pnpm in this repo');
  expect(delta?.transcript).toContain('$ pnpm install');
  expect(delta?.transcript).toContain('error: ERR_PNPM_NO_LOCKFILE missing lockfile');
  expect(delta?.userTurns).toBe(2);
  markExtracted(db, 's1', delta!.lastEntry, delta!.endOffset);
  expect(await sessionWindow(db, 's1')).toBeUndefined();
});
