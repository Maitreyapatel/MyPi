import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { consolidateDeterministic, Memory } from '@mypi/memory';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// The daily tidy merges near-duplicate notes. A teammate's note is theirs to tidy (0.24): before,
// MyPi left them the same "suggests a change" comment every day.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let project: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  const repo = await gitRepo(join(dir.path, 'app'), { 'README.md': '# app' });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
  project = memory.project(repo).id;
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const note = (text: string, vector: number[], author?: string) => {
  const item = memory.items.add(
    { kind: 'project', type: 'fact', project, text, source: 'test' },
    'test',
  );
  if (author) memory.db.prepare('UPDATE items SET author = ? WHERE id = ?').run(author, item.id);
  memory.vectors.put('item', item.id, 'test', vector);
  return item;
};

test('near-duplicates merge, unless one of them is a teammate’s note', () => {
  const mine = note('Deploys run from the main branch.', [1, 0, 0]);
  const dup = note('Deploys run from main.', [0.99, 0.05, 0]);
  const theirs = note('Staging lives on port 8081.', [0, 1, 0], 'u_alice');
  const mineToo = note('Staging is on port 8081.', [0, 0.99, 0.05]);
  memory.vectors.invalidate();
  const result = consolidateDeterministic(memory.db, memory.items, memory.vectors, 'test');
  expect(result.merged).toBe(1);
  const statuses = [mine, dup].map((n) => memory.items.get(n.id)!.status).sort();
  expect(statuses).toEqual(['active', 'superseded']);
  expect(memory.items.get(theirs.id)!.status).toBe('active');
  expect(memory.items.get(mineToo.id)!.status).toBe('active');
});
