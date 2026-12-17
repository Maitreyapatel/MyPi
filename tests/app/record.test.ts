// A note's track record on its row (apps/web/src/memories/record.ts, 0.30): only what is there.
import { expect, test } from 'vitest';
import { confirmed, noteRecord as rowRecord } from '../../apps/web/src/memories/record.js';

const DAY = 86_400_000;
const none = { injected: 0, cited: 0, applied: 0, helpful: 0, votes: 0, lastUsed: null };
/** The row's line, with its no-break spaces read as spaces. */
const noteRecord = (...args: Parameters<typeof rowRecord>) =>
  rowRecord(...args)?.replace(/\u00a0/g, ' ') ?? null;

test('the line says only what is there, and nothing for a note never recalled or used', () => {
  expect(noteRecord(none)).toBeNull();
  expect(
    noteRecord({
      injected: 12,
      cited: 3,
      applied: 1,
      helpful: 2,
      votes: 0,
      lastUsed: Date.now() - 3 * DAY,
    }),
  ).toBe('Recalled 12× · cited 3 · acted on 1 · confirmed 2 · last used 3d ago');
  expect(noteRecord({ ...none, injected: 4 })).toBe('Recalled 4×');
  // Found by an agent's own search and cited: never shown unasked, still used.
  expect(noteRecord({ ...none, cited: 1, lastUsed: Date.now() - DAY })).toBe(
    'Cited 1 · last used 1d ago',
  );
  // A service older than 0.30 sends no split.
  const { cited: _c, applied: _a, ...older } = { ...none, injected: 5 };
  expect(noteRecord(older)).toBe('Recalled 5×');
});

test('a long line wraps only after a dot', () => {
  expect(rowRecord({ ...none, injected: 2, applied: 1 })).toBe(
    'Recalled\u00a02×\u00a0· acted\u00a0on\u00a01',
  );
});

test('confirmed counts one "Useful" once, though a team note also counts it as a vote', () => {
  expect(confirmed({ ...none, helpful: 1, votes: 1 })).toBe(1);
  expect(confirmed({ ...none, helpful: 1, votes: 3 })).toBe(3);
  expect(confirmed({ ...none, helpful: 2 })).toBe(2);
  expect(confirmed({ ...none, votes: -2 })).toBe(0);
  expect(noteRecord({ ...none, injected: 3, votes: -1 })).toBe('Recalled 3×');
});
