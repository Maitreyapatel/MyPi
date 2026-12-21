// macOS does not tell `Evidence.tsx` from `evidence.ts` when one is imported as `./Evidence.js`:
// 0.33.0 had that pair, and its Mac build failed while everything passed on Linux. No two files may
// differ only in case, and no two modules either.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

const MODULE = /\.(?:d\.ts|[cm]?[jt]sx?)$/;
/** The names a Mac would take for one file or one module, a line each. */
export function clashes(files) {
  const names = new Map();
  for (const file of files) {
    const module = file.replace(MODULE, '');
    const kinds = module === file ? [file] : [file, `module ${module}`];
    for (const name of kinds) {
      const key = name.toLowerCase();
      names.set(key, (names.get(key) ?? new Set()).add(name));
    }
  }
  return [...names.values()].filter((same) => same.size > 1).map((same) => [...same].join(' / '));
}

test('names that differ only in case are found', () => {
  assert.deepEqual(clashes(['a/Evidence.tsx', 'a/evidence.ts']), [
    'module a/Evidence / module a/evidence',
  ]);
  assert.equal(clashes(['a/README.md', 'a/readme.md']).length, 1);
  assert.deepEqual(clashes(['a/Chat.tsx', 'a/chat.css', 'b/chat.ts', 'b/chat.d.ts']), []);
});

test('no two files or modules of this repository differ only in case', () => {
  const root = new URL('../..', import.meta.url);
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  assert.deepEqual(clashes(files.split('\0').filter(Boolean)), []);
});
