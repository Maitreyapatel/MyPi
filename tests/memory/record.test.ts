import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory, retrieveItems } from '@mypi/memory';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.30: recall leans on a note's track record. A note built from what a run measured starts as if
// used once; the edge fades as it is recalled without a use. Made-up notes only.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let project: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  const repo = await gitRepo(join(dir.path, 'repo'), { 'README.md': '# r' });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
  project = memory.project(repo).id;
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const NOW = Date.now() + 60_000;
const note = (text: string) =>
  memory.items.add({ kind: 'project', type: 'lesson', project, text, source: 'test' }, 'test');
const set = (id: number, counts: Record<string, number | string | null>) =>
  memory.db
    .prepare(
      `UPDATE items SET ${Object.keys(counts)
        .map((k) => `${k} = ?`)
        .join(', ')} WHERE id = ?`,
    )
    .run(...Object.values(counts), id);
/** The note's score for a question it answers, all else equal. */
const score = async (id: number) => {
  const scored = await retrieveItems(memory.db, {
    project,
    query: 'how many workers should the build cache use',
    now: NOW,
    all: true,
  });
  return scored.find((s) => s.item.id === id)!.score;
};

test('a measured note ranks as a note used once; the edge fades as recalls without use add up', async () => {
  const id = note('The build cache with 8 workers cut the build from 90 s to 61 s.').id;
  await memory.embedPending(10);
  const plain = await score(id);
  set(id, { measured: 1 });
  const measured = await score(id);
  set(id, { measured: 0, use_count: 1 });
  const usedOnce = await score(id);
  // useful: 1.0 for a note never recalled, 1.2 for one used once or measured.
  expect(measured / plain).toBeCloseTo(1.2, 6);
  expect(measured).toBeCloseTo(usedOnce, 9);
  // Recalled 8 times and never used: 0.88 against 0.84.
  set(id, { measured: 1, use_count: 0, injected: 8 });
  const measuredIdle = await score(id);
  set(id, { measured: 0 });
  expect(measuredIdle / (await score(id))).toBeCloseTo(0.88 / 0.84, 6);
  // The clamp still holds: a measured note used often ranks no higher than 1.4 allows.
  set(id, { measured: 1, use_count: 20, injected: 0, helpful: 3 });
  const top = await score(id);
  set(id, { measured: 0 });
  expect(top).toBeCloseTo(await score(id), 9);
});
