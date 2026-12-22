import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { addEpisode, Memory, retrieveItems, retrieveSummaries } from '@mypi/memory';
import { HashEmbedder } from '../helpers/hash-embedder.js';
import { tempDir } from '../helpers/tmp.js';

// 0.35 (STEP3 A2): a search inside a set. A teammate's question is searched only in the notes it may
// use, so the set is part of both queries: a filter after their limits would lose a few among many.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({
    vault: dir.path,
    sessions: join(dir.path, 'sessions'),
    embedder: new HashEmbedder(),
  });
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const note = (text: string, project = 'p:api') =>
  memory.items.add({ kind: 'project', type: 'fact', project, text, source: 'user' }, 'test').id;
const search = (only?: Set<number>, query = 'Which port does staging use?') =>
  retrieveItems(memory.db, {
    project: null,
    everywhere: true,
    query,
    ...(only ? { only } : {}),
    embedder: memory.embedder,
    vectors: memory.vectors,
  });
/** Notes that match the question better than any in the set, put in fast. */
function crowd(count: number) {
  const add = memory.db.prepare(
    `INSERT INTO items(kind, type, project, text, source, created, updated)
     VALUES ('project', 'fact', 'p:api', ?, 'user', 1, ?)`,
  );
  memory.db.exec('BEGIN');
  for (let i = 0; i < count; i++) add.run(`staging port upload timeout ${i}`, Date.now());
  memory.db.exec('COMMIT');
}

describe('a search inside a set of notes', () => {
  it('finds 5 notes among 5,000 that match better, by words and by vectors', async () => {
    crowd(5000);
    const five = [
      note('The preview machine for staging listens on port 4310 since the move to the new host'),
      note('Before the move, staging used a port in the 8000 range on the old machine'),
      note('Deploys to staging open the port only after the health check has passed'),
      note('The port of staging is read from STAGING_PORT when the server starts'),
      note('Nobody but the load balancer may reach the port of the staging database'),
    ];
    const without = (await search()).map((s) => s.item.id);
    expect(five.some((id) => without.includes(id))).toBe(false);
    // By words only: nothing has a vector yet.
    const byWords = await search(new Set(five));
    expect(byWords.map((s) => s.item.id).sort()).toEqual([...five].sort());
    expect(byWords.every((s) => s.fts && s.cos === 0)).toBe(true);
    // And by vectors: 5,000 are nearer to this question than the one in the set.
    const near = note('Uploads hit timeouts');
    await memory.embedPending(6000);
    const query = 'staging port upload timeout';
    expect((await search(undefined, query)).map((s) => s.item.id)).not.toContain(near);
    const found = await search(new Set([near]), query);
    expect(found.map((s) => s.item.id)).toEqual([near]);
    expect(found[0]!.cos).toBeGreaterThan(0.32);
  });

  it('an empty set finds nothing, and no other note comes with a set', async () => {
    const one = note('The staging port is 4310');
    const other = note('The staging port was 8080 before');
    await memory.embedPending(10);
    expect(await search(new Set())).toEqual([]);
    expect((await search(new Set([one]))).map((s) => s.item.id)).toEqual([one]);
    expect((await search()).map((s) => s.item.id).sort()).toEqual([one, other]);
  });

  it('a set opens nothing that a search leaves out: a held, hidden or retired note', async () => {
    const ids = ['held = 1', 'hidden = 1', "status = 'retired'"].map((patch, i) => {
      const id = note(`The staging port is 431${i}`);
      memory.db.exec(`UPDATE items SET ${patch} WHERE id = ${id}`);
      return id;
    });
    expect(await search(new Set(ids))).toEqual([]);
  });
});

describe('session summaries inside a set', () => {
  const summary = (n: number, goal: string, text: string) =>
    addEpisode(memory.db, {
      project: 'p:api',
      session: `s${n}`,
      source: 'extract',
      ended: n,
      goal,
      summary: text,
    })!;
  it('finds those about the question, at most the limit, and only from the set', () => {
    for (let i = 0; i < 200; i++) summary(i, 'Move the staging port', 'staging port moved');
    const mine = summary(900, 'Fix uploads', 'Uploads failed when the staging port was closed.');
    const off = summary(901, 'Write the changelog', 'Two lines for the release.');
    const find = (only: Set<number>, query = 'Why did uploads fail on the staging port?') =>
      retrieveSummaries(memory.db, { query, only }).map((e) => e.id);
    expect(find(new Set([mine, off]))).toEqual([mine]);
    expect(find(new Set())).toEqual([]);
    expect(find(new Set([mine]), 'what is it?')).toEqual([]);
    const all = new Set(Array.from({ length: 200 }, (_, i) => i + 1));
    expect(find(all, 'staging port')).toHaveLength(3);
    expect(
      retrieveSummaries(memory.db, { query: 'staging port', only: all, limit: 1 }),
    ).toHaveLength(1);
  });
});
