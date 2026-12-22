// Which notes name which files, for one question (0.34): the work is limited for the whole
// question and shared out evenly, so patterns made to be slow cost their own note only.
import { describe, expect, it } from 'vitest';
import { notesNaming, patternParts, PLACES_WORK, placesWork } from '@mypi/memory';
import { pathsProblem } from '@mypi/shared';

const note = (id: string, ...paths: string[]) => ({ id, paths });
/** Eight patterns a rule may have, each as slow to match on `aaa…` and `a/a/…` as one can be. */
const slow = (i: number) =>
  note(
    `slow ${i}`,
    ...Array.from({ length: 8 }, (_, k) => {
      const own = (i * 8 + k).toString(36).padStart(3, 'b');
      return k % 2 ? `**/*${'a'.repeat(180)}${own}` : `**/${'a/'.repeat(90)}${own}`;
    }),
  );
const names = (i: number) => `${'a'.repeat(140)}/${'a'.repeat(150)}${i}`;
const folders = (i: number) => `${'a/'.repeat(145)}${i}`;
const files = (count: number, make: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => make(i));

describe('notes for places', () => {
  it('says which places a note names, and how specific the note is there', () => {
    const notes = [
      note('tests', 'tests/**', 'tests/db/*.ts'),
      note('sql', '*.sql'),
      { id: 'everywhere', paths: null },
      note('src', 'src/'),
    ];
    const { found } = notesNaming(notes, ['db/a.sql', 'tests/a.ts', 'tests/db/b.ts']);
    expect(found.map((f) => [f.item.id, f.parts, f.named])).toEqual([
      ['tests', 3, ['tests/a.ts', 'tests/db/b.ts']],
      ['sql', 1, ['db/a.sql']],
    ]);
    const any = notesNaming(notes, ['db/a.sql', 'tests/a.ts', 'tests/db/b.ts'], { any: true });
    expect(any.found.map((f) => [f.item.id, f.parts, f.named])).toEqual([
      ['tests', 3, ['tests/db/b.ts']],
      ['sql', 1, ['db/a.sql']],
    ]);
    const inFolder = notesNaming(notes, ['src', 'tests'], { folders: true, limit: 1 });
    expect(inFolder.found.map((f) => [f.item.id, f.parts, f.named])).toEqual([
      ['tests', 3, ['tests']],
    ]);
    expect(notesNaming(notes, [])).toEqual({ found: [], work: 0 });
  });

  it('skips a pattern with too many wildcards, not the note’s others', () => {
    const many = '*/*/*/*/*/*/*/*/*';
    const notes = [note('both', many, 'a/**'), note('only', many)];
    const { found, work } = notesNaming(notes, ['a/b/c/d/e/f/g/h/i']);
    expect(found.map((f) => f.item.id)).toEqual(['both']);
    expect(work).toBeLessThan(50);
  });

  it('keeps to its work for 500 rules of 8 slow patterns, and still finds the others', () => {
    for (const pattern of slow(499).paths) expect(pathsProblem([pattern])).toBeNull();
    const rules = [
      ...Array.from({ length: 250 }, (_, i) => slow(i)),
      note('real', '**/a*0', 'nowhere/**'),
      ...Array.from({ length: 249 }, (_, i) => slow(250 + i)),
    ];
    for (const count of [1, 20, 30, 200])
      for (const make of [names, folders]) {
        const { found, work } = notesNaming(rules, files(count, make));
        // Counted, not timed: the limit is what holds the background service's one thread.
        expect(work).toBeLessThanOrEqual(placesWork(count));
        expect(work).toBeLessThanOrEqual(PLACES_WORK.most);
        expect(found.map((f) => f.item.id)).toEqual(make === names ? ['real'] : []);
      }
    expect(placesWork(1)).toBe(4_000_000);
    expect(placesWork(200)).toBe(PLACES_WORK.most);
    expect(placesWork(5000)).toBe(PLACES_WORK.most);
  });

  it('takes a small part of its work for ordinary rules', () => {
    const rules = Array.from({ length: 500 }, (_, i) =>
      note(`rule ${i}`, `packages/p${i}/**`, `tests/p${i}/*.ts`, '**/*.sql'),
    );
    const { work } = notesNaming(
      rules,
      files(200, (i) => `packages/platform/src/features/accounts/settings/link-${i}.test.tsx`),
    );
    expect(work).toBeLessThan(placesWork(200) / 4);
  });

  it('counts the parts of a pattern, not **', () => {
    expect(patternParts('tests/**')).toBe(1);
    expect(patternParts('tests/')).toBe(1);
    expect(patternParts('src/db/*.ts')).toBe(3);
    expect(patternParts('*.sql')).toBe(1);
  });
});
