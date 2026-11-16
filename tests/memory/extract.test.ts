import { expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory, checkExtractOutput, quoteGrounded } from '@mypi/memory';
import { assistantMsg, gitRepo, tempDir, userMsg, writeSession } from '../helpers/tmp.js';
import { fakeLlm } from '../helpers/fake-llm.js';

test('validates model output: drops bad ops, clamps profile kinds', () => {
  const out = checkExtractOutput({
    ops: [
      { op: 'add', kind: 'profile', type: 'decision', text: 'x', quote: 'y' },
      { op: 'add', kind: 'project', type: 'nonsense', text: 'x', quote: 'y' },
      { op: 'update', id: 'abc', text: 'x', quote: 'y' },
      { op: 'retire', id: 3, quote: 'q' },
    ],
    episode: { summary: 'Did things', next_step: 'Do more' },
  });
  expect(out.ops).toEqual([
    { op: 'add', kind: 'project', type: 'decision', text: 'x', quote: 'y', confidence: 0.7 },
    { op: 'retire', id: 3, quote: 'q' },
  ]);
  expect(out.episode?.next_step).toBe('Do more');
  expect(quoteGrounded('use  PNPM here', 'user: please Use pnpm here.')).toBe(true);
  expect(quoteGrounded('invented quote', 'user: hello')).toBe(false);
});

test('extracts a session delta, applies grounded ops in one undoable batch, and skips duplicates', async () => {
  const dir = await tempDir();
  try {
    await mkdir(join(dir.path, 'vault'));
    const repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
    const sessions = join(dir.path, 'sessions');
    await writeSession(sessions, 'sx', repo, [
      userMsg('In this repo we use pnpm, never npm. Also I like short answers.'),
      assistantMsg('Understood.'),
      userMsg('Correction: tests run with pnpm vitest run'),
    ]);
    const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions });
    await memory.index();
    const old = memory.remember('Tests run with npm test', {
      cwd: repo,
      type: 'command',
      kind: 'project',
    });
    const llm = fakeLlm([
      (_s, user) => {
        expect(user).toContain(`${old.id} · project · command · Tests run with npm test`);
        return JSON.stringify({
          ops: [
            {
              op: 'add',
              kind: 'project',
              type: 'convention',
              text: 'Use pnpm, never npm.',
              quote: 'we use pnpm, never npm',
              confidence: 0.9,
            },
            {
              op: 'add',
              kind: 'profile',
              type: 'preference',
              text: 'Prefers short answers.',
              quote: 'I like short answers',
            },
            {
              op: 'supersede',
              id: old.id,
              text: 'Tests run with pnpm vitest run.',
              quote: 'tests run with pnpm vitest run',
            },
            {
              op: 'add',
              kind: 'project',
              type: 'fact',
              text: 'Made up.',
              quote: 'this was never said',
            },
            { op: 'retire', id: 99999, quote: 'In this repo' },
          ],
          episode: {
            goal: 'Set conventions',
            summary: 'Agreed on pnpm and test command.',
            next_step: 'Run tests',
          },
        });
      },
    ]);
    const result = await memory.extract('sx', llm);
    expect(result).toMatchObject({ added: 2, updated: 1, skipped: 2 });
    expect(memory.items.get(old.id)?.status).toBe('superseded');
    expect(
      memory.items
        .list({ project: memory.project(repo).id })
        .map((i) => i.text)
        .sort(),
    ).toEqual([
      'Prefers short answers.',
      'Tests run with pnpm vitest run.',
      'Use pnpm, never npm.',
    ]);
    expect(await memory.extract('sx', llm)).toBeNull();
    memory.items.undo(result!.batch!);
    expect(memory.items.get(old.id)?.status).toBe('active');
    memory.close();
  } finally {
    await dir.cleanup();
  }
});
