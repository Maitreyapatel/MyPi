import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory, type Row } from '@mypi/memory';
import { editedPath, noteCommands, pathWords, ranCommand, surePath } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';
import { claude, writeClaudeSession } from '../helpers/sessions.js';

// 0.24: which recalled notes helped, for agents that rarely cite: the recall that showed a cited
// note gets the credit, and running a note's command or editing its file counts as using it.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let root: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  root = join(dir.path, 'claude');
  memory = Memory.open({
    vault: join(dir.path, 'vault'),
    sessions: join(dir.path, 'pi'),
    agentSessions: { 'claude-code': root, codex: join(dir.path, 'codex') },
  });
  memory.updateSettings({ learnClaudeCode: true } as never);
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const BEFORE = Date.UTC(2026, 10, 15, 9, 0); // the transcript helper writes 10:xx
const recallRow = (session: string, refs: string[], at = BEFORE) =>
  Number(
    memory.db
      .prepare('INSERT INTO recalls(session, at, refs, tokens) VALUES (?, ?, ?, 10)')
      .run(session, at, JSON.stringify(refs)).lastInsertRowid,
  );
const row = (id: number) =>
  memory.db.prepare('SELECT cited, applied FROM recalls WHERE id = ?').get(id) as Row;
const uses = (id: number) =>
  Number((memory.db.prepare('SELECT use_count FROM items WHERE id = ?').get(id) as Row).use_count);

test('paths and commands a note names', () => {
  expect(
    pathWords(
      'Tests live in `tests/memory/`; see packages/memory/src/recall.ts:42, not and/or, @mypi/shared or https://x.io/a/b.',
    ).sort(),
  ).toEqual(['and/or', 'packages/memory/src/recall.ts', 'tests/memory'].sort());
  expect(surePath('and/or')).toBe(false);
  expect(surePath('tests/memory')).toBe(false);
  expect(surePath('src/app.ts')).toBe(true);
  expect(surePath('packages/memory/src')).toBe(false);
  expect(surePath('Browse/Continuity/Processing')).toBe(false);
  expect(surePath('notes/v0.4/v0.5')).toBe(false);
  expect(
    noteCommands('Run `pnpm test:docker` before a release; `pnpm` alone is not enough.'),
  ).toEqual(['pnpm test:docker']);
  expect(noteCommands('Run npm test for unit tests.', 'command')).toEqual(['npm test']);
  expect(noteCommands('Run npm test for unit tests.', 'lesson')).toEqual([]);
  expect(ranCommand('cd api && FOO=1 pnpm test:docker --watch=false', ['pnpm test:docker'])).toBe(
    true,
  );
  expect(ranCommand('pnpm test:dockerize', ['pnpm test:docker'])).toBe(false);
  expect(editedPath('/home/a/repo/src/upload.ts', ['src/upload.ts'])).toBe(true);
  expect(editedPath('/home/a/repo/src/upload.tsx', ['src/upload.ts'])).toBe(false);
});

test('a citation is credited to the recall that showed the note, not the latest one', async () => {
  const cwd = join(dir.path, 'repo');
  const a = memory.remember('Uploads retry three times.', { cwd, kind: 'project', type: 'fact' });
  const b = memory.remember('Logs go to /var/log/app.', { cwd, kind: 'project', type: 'fact' });
  const first = recallRow('claude:c1', [`m:${a.id}`]);
  const latest = recallRow('claude:c1', [`m:${b.id}`]);
  await writeClaudeSession(root, 'c1', cwd, [
    claude.user('why do uploads retry?'),
    claude.assistant([claude.text(`They retry three times [m:${a.id}].`)]),
  ]);
  await memory.index();
  expect(JSON.parse(String(row(first).cited))).toEqual([`m:${a.id}`]);
  expect(JSON.parse(String(row(latest).cited))).toEqual([]);
  expect(uses(a.id)).toBe(1);
});

test('running a note’s command or editing its file counts once; a note shown later does not', async () => {
  const cwd = join(dir.path, 'repo');
  const command = memory.remember('Run `pnpm test:docker` before a release.', {
    cwd,
    kind: 'project',
    type: 'convention',
  });
  const file = memory.remember('Upload retries live in src/upload.ts.', {
    cwd,
    kind: 'project',
    type: 'fact',
  });
  const unrelated = memory.remember('Run `make docs` to build the site.', {
    cwd,
    kind: 'project',
    type: 'command',
  });
  const tooLate = memory.remember('Lint with `pnpm lint:fix` first.', {
    cwd,
    kind: 'project',
    type: 'convention',
  });
  const shown = recallRow('claude:c2', [`m:${command.id}`, `m:${file.id}`, `m:${unrelated.id}`]);
  // Shown after the session's commands ran (an hour after the transcript's lines).
  recallRow('claude:c2', [`m:${tooLate.id}`], Date.UTC(2026, 10, 15, 12, 0));
  await writeClaudeSession(root, 'c2', cwd, [
    claude.user('make the upload retry configurable'),
    claude.assistant([
      claude.tool('Edit', { file_path: join(cwd, 'src/upload.ts') }),
      claude.tool('Bash', { command: 'pnpm lint:fix && pnpm test:docker' }),
      claude.tool('Bash', { command: 'pnpm test:docker' }),
    ]),
  ]);
  await memory.index();
  expect(JSON.parse(String(row(shown).applied)).sort()).toEqual(
    [`m:${command.id}`, `m:${file.id}`].sort(),
  );
  expect(uses(command.id)).toBe(1);
  expect(uses(file.id)).toBe(1);
  expect(uses(unrelated.id)).toBe(0);
  expect(uses(tooLate.id)).toBe(0);
});
