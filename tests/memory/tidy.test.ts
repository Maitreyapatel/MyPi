import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { consolidateDeterministic, consolidateWithModel, Memory, type Llm } from '@mypi/memory';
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

// A note you kept from the team is never made into one with a note the team has: its words would go.
const keep = (id: number, privateTo: 'me' | null) =>
  memory.items.update(id, { share: 'private', privateTo }, 'private', 'user');
test('near-duplicates stay apart when one is kept from the team', () => {
  const open = note('Deploys run from the main branch.', [1, 0, 0]);
  const mine = note('Deploys run from main.', [0.99, 0.05, 0]);
  const here = note('Deploys run from main, by hand.', [0.98, 0.06, 0]);
  keep(mine.id, 'me');
  keep(here.id, null);
  memory.vectors.invalidate();
  expect(consolidateDeterministic(memory.db, memory.items, memory.vectors, 'test').merged).toBe(0);
  for (const { id } of [open, mine, here]) expect(memory.items.get(id)!.status).toBe('active');
});

test('the tidy with a model never reads a kept note beside a shared one, nor merges the two', async () => {
  const open = note('Deploys run from the main branch.', [1, 0, 0]);
  const mine = note('Deploys fail when Dana is away.', [0, 1, 0]);
  const here = note('Deploys need my own key.', [0, 0, 1]);
  keep(mine.id, 'me');
  keep(here.id, null);
  const asked: string[] = [];
  const all = { action: 'merge', ids: [open.id, mine.id, here.id], text: 'Merged.' };
  const llm = {
    label: 'stand-in',
    complete: (_system: string, user: string) => {
      asked.push(user);
      return Promise.resolve({
        text: JSON.stringify({ actions: [all] }),
        usage: { input: 1, output: 1, cost: 0 },
      });
    },
  } as unknown as Llm;
  await consolidateWithModel(memory.db, memory.items, llm);
  const texts = [open, mine, here].map((n) => n.text);
  expect(asked.map((user) => texts.filter((text) => user.includes(text))).sort()).toEqual(
    texts.map((text) => [text]).sort(),
  );
  for (const n of [open, mine, here])
    expect(memory.items.get(n.id)).toMatchObject({ text: n.text, status: 'active' });
});
