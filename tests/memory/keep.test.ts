import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { keptOf, Memory } from '@mypi/memory';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// Whether a note is kept from the team is said in one place, `Items.keep` (0.34.2). It holds for the
// note's whole line, and only an act of its person, or the undo of that act, takes it back.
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
const add = (text: string) =>
  memory.items.add({ kind: 'project', type: 'fact', project, text, source: 'user' }, 'user').id;
const correct = (id: number, text: string) =>
  memory.items.supersede(id, text, 'user correction').id;
const kept = (...ids: number[]) => ids.map((id) => keptOf(memory.items.require(id)));
const batches = (op: string) =>
  memory.items
    .journal(100)
    .filter((entry) => entry.op === op)
    .map((entry) => entry.batch);

describe('keeping a note', () => {
  test('holds for a note that the tidy put its words into, also once it is restored', () => {
    const [mine, into] = [add('QUARTZ is sold in March'), add('MARBLE is grey')];
    const text = 'MARBLE is grey, QUARTZ is sold in March';
    memory.items.update(into, { text }, 'edit', 'tidy: merge', 'tidy-model:1');
    const gone = { status: 'superseded' as const, supersededBy: into };
    memory.items.update(mine, gone, 'supersede', 'tidy: merge', 'tidy-model:1');
    memory.items.update(mine, { status: 'active', supersededBy: null }, 'restore', 'user');
    memory.items.keep(mine, 'me');
    expect(kept(mine, into)).toEqual(['me', 'me']);
    // Once its words are gone from there, that note is another one.
    memory.items.keep(into, null);
    memory.items.update(into, { text: 'BASALT is black' }, 'edit', 'user');
    memory.items.keep(mine, 'here');
    expect(kept(mine, into)).toEqual(['here', null]);
  });
  test('holds for its whole line, and one undo gives all of it back', () => {
    const first = add('Port 8080');
    const second = correct(first, 'Port 8081');
    const third = correct(second, 'Port 8082');
    const other = add('Deploys on Tuesdays');
    memory.items.keep(second, 'me');
    expect(kept(first, second, third, other)).toEqual(['me', 'me', 'me', null]);
    memory.items.keep(first, 'here');
    expect(kept(first, second, third)).toEqual(['here', 'here', 'here']);
    memory.items.undo();
    expect(kept(first, second, third)).toEqual(['me', 'me', 'me']);
    memory.items.undo();
    expect(kept(first, second, third)).toEqual([null, null, null]);
  });
  test('new words of a kept note are kept; sharing them leaves the earlier ones kept', () => {
    const first = add('Port 8080');
    memory.items.keep(first, 'me');
    const second = correct(first, 'Port 8081');
    expect(kept(second)).toEqual(['me']);
    memory.items.keep(second, null);
    expect(kept(first, second)).toEqual(['me', null]);
    // From here it goes on as a shared note.
    expect(kept(correct(second, 'Port 8082'))).toEqual([null]);
  });
  test("is not for a teammate's note", () => {
    const theirs = add('Staging is on 8081');
    memory.db.prepare("UPDATE items SET author = 'u_ben' WHERE id = ?").run(theirs);
    for (const how of ['me', 'here', null] as const)
      expect(() => memory.items.keep(theirs, how)).toThrow("a teammate's note");
  });
});

describe('what sync says of a note', () => {
  test('never opens one that is kept', () => {
    const [mine, here, open] = [add('one'), add('two'), add('three')];
    memory.items.keep(mine, 'me');
    memory.items.keep(here, 'here');
    for (const state of ['local', 'pending', 'shared', 'blocked'] as const) {
      for (const id of [mine, here, open]) memory.items.mark(id, state);
      expect(kept(mine, here, open)).toEqual(['me', 'here', null]);
    }
    expect(memory.items.get(open)?.share).toBe('blocked');
    const note = { project, type: 'fact', status: 'pinned', supersededBy: null } as const;
    const remote = { ...note, held: false, author: null, created: 1 };
    memory.items.applyRemote(memory.items.get(mine)!.uid!, { ...remote, text: 'one' }, 'team:1');
    expect(memory.items.get(mine)).toMatchObject({ status: 'pinned', privateTo: 'me' });
  });
  test('leaves out a note of the line that its person shared by itself', () => {
    const first = add('Port 8080');
    const second = correct(first, 'Port 8081');
    const third = correct(second, 'Port 8082');
    memory.items.keep(second, null);
    memory.items.keep(first, 'here', { by: 'sync' });
    expect(kept(first, second, third)).toEqual(['here', null, 'here']);
    // The person's own act is for all of them.
    memory.items.keep(first, 'me');
    expect(kept(first, second, third)).toEqual(['me', 'me', 'me']);
  });
  test('is no change to undo', () => {
    const id = add('Port 8080');
    memory.items.pin(id, true, 'user');
    memory.items.keep(id, 'me', { by: 'sync' });
    memory.items.undo();
    expect(memory.items.get(id)).toMatchObject({ status: 'active', privateTo: 'me' });
  });
});

describe('undo', () => {
  test('of anything but the keep leaves a note kept', () => {
    const id = add('Port 8080');
    memory.items.pin(id, true, 'user');
    memory.items.update(id, { text: 'Port 8081' }, 'update', 'extract');
    memory.items.keep(id, 'here');
    for (const op of ['update', 'pin']) {
      memory.items.undo(batches(op)[0]);
      expect(kept(id)).toEqual(['here']);
    }
    expect(memory.items.get(id)).toMatchObject({ text: 'Port 8080', status: 'active' });
  });
  test('of an earlier keep leaves the later one', () => {
    const id = add('Port 8080');
    memory.items.keep(id, 'me');
    memory.items.keep(id, 'here');
    memory.items.undo(batches('private')[0]);
    expect(kept(id)).toEqual(['here']);
  });
  test('of the keep does not share words that came after it', () => {
    const first = add('Port 8080');
    memory.items.keep(first, 'me');
    const second = correct(first, 'Port 8081');
    expect(() => memory.items.undo(batches('private')[0])).toThrow('has new words');
    expect(kept(first, second)).toEqual(['me', 'me']);
    const rewritten = add('Deploys on Tuesdays');
    memory.items.keep(rewritten, 'me');
    memory.items.update(rewritten, { text: 'Deploys on Fridays' }, 'update', 'extract');
    expect(() => memory.items.undo(batches('private')[0])).toThrow('has new words');
    expect(kept(rewritten)).toEqual(['me']);
  });
  test('of a share keeps the note again, and what it became', () => {
    const first = add('Port 8080');
    memory.items.keep(first, 'here');
    memory.items.keep(first, null);
    const second = correct(first, 'Port 8081');
    memory.items.undo(batches('share')[0]);
    expect(kept(first, second)).toEqual(['here', 'here']);
  });
  test('that brings back words of a kept time keeps them, though the note is shared now', () => {
    const id = add('Port 8080');
    memory.items.keep(id, 'me');
    memory.items.update(id, { text: 'Port 8081' }, 'update', 'extract');
    memory.items.keep(id, null);
    memory.items.undo(batches('update')[0]);
    expect(memory.items.get(id)).toMatchObject({ text: 'Port 8080', privateTo: 'me' });
  });
  test('brings a forgotten note back as it was kept, or as its line is kept since', () => {
    const [mine, here, old] = [add('one'), add('two'), add('three')];
    memory.items.keep(mine, 'me');
    memory.items.keep(here, 'here');
    for (const id of [mine, here]) {
      memory.items.forget(id, 'user');
      memory.items.undo();
    }
    expect(kept(mine, here)).toEqual(['me', 'here']);
    const next = correct(old, 'four');
    memory.items.forget(old, 'user');
    memory.items.keep(next, 'here');
    memory.items.undo(batches('forget')[0]);
    expect(kept(old)).toEqual(['here']);
  });
  test('of an older change of a note that was kept and then forgotten brings it back kept', () => {
    const id = add('Port 8080');
    memory.items.pin(id, true, 'user');
    memory.items.keep(id, 'me');
    memory.items.forget(id, 'user');
    memory.items.undo(batches('pin')[0]);
    expect(memory.items.get(id)).toMatchObject({ status: 'active', privateTo: 'me' });
  });
  test('brings words that were kept back as kept, though the note was shared with others since', () => {
    const id = add('QUARTZ is sold in March');
    memory.items.pin(id, true, 'user');
    memory.items.keep(id, 'me');
    memory.items.update(id, { text: 'BASALT is black' }, 'edit', 'user');
    memory.items.keep(id, null);
    const batch = (op: string) =>
      memory.items.journal(50).find((entry) => entry.op === op && entry.item === id)!.batch;
    memory.items.undo(batch('add'));
    expect(memory.items.get(id)).toBeUndefined();
    // The copy is from before it was kept, with the words that she then kept.
    memory.items.undo(batch('pin'));
    expect(memory.items.get(id)).toMatchObject({ text: 'QUARTZ is sold in March' });
    expect(kept(id)).toEqual(['me']);
  });
  test('of one act takes back that act, and leaves the words and links there are now', () => {
    const id = add('QUARTZ is sold in March');
    memory.items.pin(id, true, 'user');
    memory.items.update(id, { text: 'BASALT is sold in May' }, 'edit', 'user');
    const next = add('MARBLE is sold in June');
    memory.items.update(id, { status: 'superseded', supersededBy: next }, 'supersede', 'tidy');
    const batches = (op: string) =>
      memory.items
        .journal(50)
        .filter((entry) => entry.op === op && entry.item === id)
        .map((entry) => entry.batch);
    // The text was changed after the pin: undoing the pin is not about it.
    memory.items.undo(batches('pin')[0]);
    expect(memory.items.get(id)).toMatchObject({ text: 'BASALT is sold in May', status: 'active' });
    memory.items.undo(batches('edit')[0]);
    expect(memory.items.get(id)).toMatchObject({ text: 'QUARTZ is sold in March' });
  });
  test('cannot bring back the words of a note its author took back', () => {
    const theirs = add('Staging is on 8081');
    memory.db.prepare("UPDATE items SET author = 'u_ben' WHERE id = ?").run(theirs);
    memory.items.pin(theirs, true, 'user');
    memory.items.applyRemote(memory.items.get(theirs)!.uid!, null, 'team:1');
    memory.items.forgetWords([theirs]);
    expect(JSON.stringify(memory.items.journal(100))).not.toContain('8081');
    expect(() => memory.items.undo()).toThrow('Nothing to undo');
  });
});

/** Every source of MyPi, without what is built from them. */
async function sources(folder: string): Promise<string[]> {
  const found = await Promise.all(
    (await readdir(folder, { withFileTypes: true })).map((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory())
        return ['dist', 'node_modules'].includes(entry.name) ? [] : sources(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    }),
  );
  return found.flat();
}
test('nothing but `keep` and `mark` writes whether a note is kept', async () => {
  const writers: string[] = [];
  for (const file of [...(await sources('packages')), ...(await sources('apps'))]) {
    const text = await readFile(file, 'utf8');
    // `share` and `private_to` after a SET of the notes' table; summaries have a `share` of their own.
    for (const [sql] of text.matchAll(/UPDATE items SET[^`"']*/g))
      if (/\b(share|private_to)\s*=/.test(sql.split(/\bWHERE\b/)[0]!))
        writers.push(`${file}: ${sql.replace(/\s+/g, ' ').trim().slice(0, 50)}`);
  }
  expect(writers).toEqual([
    'packages/memory/src/items.ts: UPDATE items SET share = ?, private_to = ? WHERE i',
    'packages/memory/src/items.ts: UPDATE items SET share = ? WHERE id = ? AND author',
  ]);
});
