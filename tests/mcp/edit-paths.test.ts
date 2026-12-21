// The paths of an edit, as the edit hook reads them from Claude Code and Codex (0.34). Only paths:
// a Codex patch is read for its header lines.
import { expect, test } from 'vitest';
import { editPaths, patchPaths } from '../../packages/mcp/src/edit-paths.js';

const PATCH = [
  '*** Begin Patch',
  '*** Add File: tests/b.test.ts',
  '+const secret = "patch body";',
  '*** Update File: src/db.ts',
  '@@ export function open() {',
  '-  return db;',
  '+  return reset(db);',
  '*** Move to: src/database.ts',
  '*** Delete File: tests/old.test.ts',
  '*** End Patch',
].join('\n');

test('Codex: the header lines of a patch, each file once, nothing of its body', () => {
  expect(patchPaths(PATCH)).toEqual([
    'tests/b.test.ts',
    'src/db.ts',
    'src/database.ts',
    'tests/old.test.ts',
  ]);
  const paths = editPaths({ tool_name: 'apply_patch', tool_input: { command: PATCH } });
  expect(paths).toEqual(['tests/b.test.ts', 'src/db.ts', 'src/database.ts', 'tests/old.test.ts']);
  expect(JSON.stringify(paths)).not.toContain('patch body');
  // Windows line ends, and a patch given as the input itself.
  expect(editPaths({ tool_input: PATCH.replace(/\n/g, '\r\n') })).toHaveLength(4);
  // A line in the body that looks like a header but is not one at the line's start stays out.
  expect(patchPaths('+*** Add File: nope.ts\n*** Add File: yes.ts')).toEqual(['yes.ts']);
});

test('Claude Code: the file of Edit, Write and MultiEdit, the notebook of NotebookEdit', () => {
  expect(
    editPaths({
      tool_name: 'Write',
      tool_input: { file_path: '/repo/tests/a.test.ts', content: 'code' },
    }),
  ).toEqual(['/repo/tests/a.test.ts']);
  expect(
    editPaths({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/repo/n.ipynb' } }),
  ).toEqual(['/repo/n.ipynb']);
  expect(editPaths({ tool_name: 'Edit', tool_input: { file_path: 5 } })).toEqual([]);
  expect(editPaths({})).toEqual([]);
});

test('at most 20 paths, none longer than 4,096 characters', () => {
  const many = Array.from({ length: 30 }, (_, i) => `*** Add File: f${i}.ts`).join('\n');
  expect(editPaths({ tool_input: { command: many } })).toHaveLength(20);
  const long = `*** Add File: ${'a/'.repeat(2100)}x.ts\n*** Add File: ok.ts`;
  expect(editPaths({ tool_input: { command: long } })).toEqual(['ok.ts']);
});
