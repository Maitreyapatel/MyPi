import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { flagForReview, keepReviewed, Memory } from '@mypi/memory';
import type { ItemType } from '@mypi/shared';
import { gitRepo, tempDir } from '../helpers/tmp.js';

const DAY = 86_400_000;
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
const note = (text: string, type: ItemType = 'convention', vector?: number[]) => {
  const item = memory.items.add({ kind: 'project', type, project, text, source: 'test' }, 'test');
  if (vector) memory.vectors.put('item', item.id, 'test', vector);
  return item;
};
const age = (id: number, days: number) =>
  memory.db.prepare('UPDATE items SET updated = ? WHERE id = ?').run(Date.now() - days * DAY, id);
/** Shown unasked this many times, with these uses. */
const recalled = (id: number, injected: number, uses: Record<string, number> = {}) =>
  memory.db
    .prepare(
      `UPDATE items SET injected = ?${Object.keys(uses)
        .map((k) => `, ${k} = ?`)
        .join('')} WHERE id = ?`,
    )
    .run(injected, ...Object.values(uses), id);

test('flags the older of two similar notes and long-unused facts, without changing them', () => {
  const older = note('Deploy with the staging script first.', 'convention', [1, 0, 0]);
  age(older.id, 3);
  const newer = note('Deploy with the release script now.', 'convention', [0.8, 0.6, 0]);
  const unrelated = note('Tabs, not spaces.', 'convention', [0, 0, 1]);
  // A near-identical pair (another type): the daily merge handles those, not review.
  age(note('Run lint with pnpm lint.', 'command', [0, 1, 0]).id, 5);
  note('Run lint with: pnpm lint', 'command', [0, 1, 0.3]);
  const fact = note('The API lives on port 8080.', 'fact');
  age(fact.id, 61);
  const lesson = note('Old lesson that nobody used.', 'lesson');
  age(lesson.id, 90); // only facts and decisions go stale
  memory.vectors.invalidate();
  const result = flagForReview(memory.db, memory.vectors, 'test');
  expect(result).toEqual({ conflict: 1, stale: 1, unused: 0 });
  const flagged = memory.items.list({ review: true });
  expect(flagged.map((i) => i.id).sort()).toEqual([older.id, fact.id].sort());
  const o = memory.items.get(older.id)!;
  expect(o.review).toMatchObject({ reason: 'conflict', with: newer.id });
  expect(o.updated).toBe(memory.items.get(older.id)!.updated);
  expect(memory.items.get(fact.id)!.review).toMatchObject({ reason: 'stale' });
  expect(memory.items.get(unrelated.id)!.review).toBeNull();
  expect(memory.items.get(newer.id)!.review).toBeNull();
  // Flags are not changes: the journal has only the adds.
  const journal = memory.db.prepare("SELECT count(*) AS n FROM journal WHERE op != 'add'").get();
  expect(journal).toEqual({ n: 0 });
});

test('pinned notes are skipped; "still true" stops re-flagging; a correction clears the flag', () => {
  const pinned = note('The API lives on port 9090.', 'fact');
  memory.items.pin(pinned.id, true, 'user');
  age(pinned.id, 70);
  const kept = note('The queue drains every hour.', 'fact');
  age(kept.id, 70);
  const fixed = note('Builds take ten minutes.', 'decision');
  age(fixed.id, 70);
  expect(flagForReview(memory.db, memory.vectors, undefined)).toMatchObject({ stale: 2 });
  keepReviewed(memory.db, kept.id);
  memory.items.update(fixed.id, { text: 'Builds take four minutes.' }, 'edit', 'user');
  expect(memory.items.get(kept.id)!.review).toBeNull();
  expect(memory.items.get(fixed.id)!.review).toBeNull();
  age(fixed.id, 70);
  expect(flagForReview(memory.db, memory.vectors, undefined)).toMatchObject({ stale: 1 });
  expect(memory.items.get(kept.id)!.review).toBeNull();
  expect(memory.items.get(fixed.id)!.review).toMatchObject({ reason: 'stale' });
});

test('at most 20 flags a day', () => {
  for (let i = 0; i < 25; i++) age(note(`Old fact number ${i} about the build.`, 'fact').id, 65);
  expect(flagForReview(memory.db, memory.vectors, undefined).stale).toBe(20);
  expect(flagForReview(memory.db, memory.vectors, undefined).stale).toBe(5);
});

test('recalled often, never used: flagged after 60 idle days, never deleted (0.30)', () => {
  const idle = (text: string, type: ItemType = 'lesson', injected = 10) => {
    const item = note(text, type);
    recalled(item.id, injected);
    age(item.id, 61);
    return item;
  };
  const lesson = idle('Retry the flaky upload test once before you look into it.');
  const command = idle('Rebuild the icons with make icons.', 'command', 40);
  const fewer = idle('Nine recalls are not often enough.', 'lesson', 9);
  const fresh = note('Recalled often but changed this month.', 'lesson');
  recalled(fresh.id, 30);
  age(fresh.id, 20);
  // Any use at all keeps a note off the list: cited, acted on, marked helpful, a team's vote, or a
  // use counted before 0.30 split them.
  const uses = ['cited', 'applied', 'helpful', 'votes', 'use_count'].map((column) => {
    const item = idle(`Used once, by ${column}.`);
    recalled(item.id, 10, { [column]: 1 });
    return item;
  });
  // The brief brings these unasked; they shape answers without being cited.
  const standing = [idle('Prefer small commits.', 'preference', 50), idle('Tabs.', 'convention')];
  const about = memory.items.add(
    { kind: 'profile', type: 'fact', project: null, text: 'Works in Lisbon.', source: 'test' },
    'test',
  );
  recalled(about.id, 50);
  age(about.id, 61);
  const pinned = idle('A pinned lesson.');
  memory.items.pin(pinned.id, true, 'user');
  age(pinned.id, 61);
  const kept = idle('Kept by the person last month.');
  keepReviewed(memory.db, kept.id);

  expect(flagForReview(memory.db, memory.vectors, undefined)).toEqual({
    conflict: 0,
    stale: 1, // the profile fact: facts go stale first, as before
    unused: 2,
  });
  expect(memory.items.list({ review: true }).map((i) => [i.id, i.review?.reason])).toEqual(
    expect.arrayContaining([
      [lesson.id, 'unused'],
      [command.id, 'unused'],
    ]),
  );
  for (const item of [fewer, fresh, ...uses, ...standing, pinned, kept])
    expect(memory.items.get(item.id)!.review, item.text).toBeNull();
  expect(memory.items.get(lesson.id)).toMatchObject({ status: 'active' });
  // Still true: not flagged again for 90 days.
  keepReviewed(memory.db, lesson.id);
  expect(flagForReview(memory.db, memory.vectors, undefined)).toMatchObject({ unused: 0 });
});

test('the daily cap of 20 holds across reasons; conflicts and stale notes come first', () => {
  for (let i = 0; i < 15; i++) age(note(`Old fact number ${i} about the build.`, 'fact').id, 65);
  for (let i = 0; i < 10; i++) {
    const item = note(`Lesson number ${i} that nobody used.`, 'lesson');
    recalled(item.id, 12);
    age(item.id, 65);
  }
  expect(flagForReview(memory.db, memory.vectors, undefined)).toEqual({
    conflict: 0,
    stale: 15,
    unused: 5,
  });
  expect(flagForReview(memory.db, memory.vectors, undefined)).toEqual({
    conflict: 0,
    stale: 0,
    unused: 5,
  });
});
