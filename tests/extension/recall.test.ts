import { expect, test } from 'vitest';
import {
  citedRefs,
  contentWords,
  liveText,
  materialize,
  newestUserTimestamp,
  type RecallBlock,
} from '../../packages/extension/src/recall.js';

const block: RecallBlock = {
  anchor: 2,
  text: 'Header\n- [m:1] a\n- [m:2] b',
  refs: ['m:1', 'm:2'],
  lines: [
    { ref: 'm:1', label: 'fact', text: '[m:1] a' },
    { ref: 'm:2', label: 'fact', text: '[m:2] b' },
  ],
};
const messages = [
  { role: 'user', timestamp: 1, content: 'one' },
  { role: 'assistant', timestamp: 1.5, content: 'ok' },
  { role: 'user', timestamp: 2, content: 'two' },
];

test('blocks are inserted after their anchor message and track visible refs', () => {
  const result = materialize(messages, new Map([[2, block]]), new Set());
  expect(result.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'custom']);
  expect([...result.visible]).toEqual(['m:1', 'm:2']);
  expect(messages).toHaveLength(3);
});
test('dropped notes disappear from re-materialized blocks; empty blocks vanish', () => {
  expect(liveText(block, new Set(['m:1']))).toBe('Header\n- [m:2] b');
  const result = materialize(messages, new Map([[2, block]]), new Set(['m:1', 'm:2']));
  expect(result.messages).toHaveLength(3);
  expect(result.visible.size).toBe(0);
});
test('team rules from edits come after the recall of their turn, and go when forgotten (0.34)', () => {
  const rule: RecallBlock = {
    anchor: 2,
    text: 'Team rules for tests/a.ts: [m:7] Reset the database (Ann).',
    refs: ['m:7'],
    lines: [{ ref: 'm:7', label: 'convention · Ann', text: '[m:7] Reset the database (Ann).' }],
  };
  const result = materialize(messages, new Map([[2, block]]), new Set(), [rule]);
  expect(result.messages.map((m) => (m as { customType?: string }).customType ?? m.role)).toEqual([
    'user',
    'assistant',
    'user',
    'mypi.recall',
    'mypi.rules',
  ]);
  expect([...result.visible]).toEqual(['m:1', 'm:2', 'm:7']);
  // Only rules, and the rule's note forgotten since: nothing is added.
  expect(materialize(messages, new Map(), new Set(), [rule]).messages).toHaveLength(4);
  expect(materialize(messages, new Map(), new Set(['m:7']), [rule]).messages).toHaveLength(3);
});
test('anchors that were compacted away are skipped', () => {
  const result = materialize([{ role: 'user', timestamp: 9 }], new Map([[2, block]]), new Set());
  expect(result.messages).toHaveLength(1);
});
test('helpers', () => {
  expect(newestUserTimestamp(messages)).toBe(2);
  expect(citedRefs('Use pnpm [m:12] and [m:3], again [m:12]')).toEqual(['m:12', 'm:3']);
  expect(contentWords('thanks!')).toBe(0);
  expect(contentWords('switch the loader to numpy arrays')).toBeGreaterThanOrEqual(3);
});
