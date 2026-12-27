// Goals measured in a copy (tests/research/goals-measured*.test.ts): the real scripts, on a made-up clock.
import { afterAll, beforeAll, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findGoals, type GoalProgress, type SandboxConfig, type Spec } from '@mypi/research';
import { dir, repoWith } from './goals.js';

/**
 * What the timing script reads on its clock, goal by goal, the warm-up of a benchmark first. The times of
 * this computer would say how busy it is, not what MyPi makes of a time: the same tests took 0.4 s
 * here and over a second on a loaded one. Every command runs all the same, through the real script.
 */
export const STEADY = { 'bench-time': [0.7, 0.61, 0.6, 0.62], 'test-time': [1.21, 1.2, 1.22] };
export const clock = () => join(dir.path, 'clock');
export const path = process.env.PATH ?? '';
beforeAll(async () => {
  await mkdir(clock(), { recursive: true });
  await writeFile(
    join(clock(), 'read.mjs'),
    [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      'const [goal, said] = process.argv.slice(2);',
      // The real script printed its seconds, and nothing else.
      'if (!/^\\d+\\.\\d{3}$/.test(said)) throw new Error(`the timing script said ${said}`);',
      "const file = new URL('times.json', import.meta.url);",
      "const times = JSON.parse(readFileSync(file, 'utf8'));",
      'console.log(times[goal].shift().toFixed(3));',
      'writeFileSync(file, JSON.stringify(times));',
      '',
    ].join('\n'),
  );
  await writeFile(
    join(clock(), 'node'),
    [
      '#!/bin/bash',
      `real='${process.execPath}'`,
      'case "$1" in */time.mjs)',
      '  said=$("$real" "$@") || exit $?',
      `  exec "$real" '${join(clock(), 'read.mjs')}' "$(basename "$(dirname "$1")")" "$said";;`,
      'esac',
      // By its own name: what Node says of itself is in what people read.
      'exec -a node "$real" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  vi.stubEnv('PATH', `${clock()}:${path}`);
});
afterAll(() => void vi.stubEnv('PATH', path));
/** A tiny Node project whose test is `node --test` and whose bench prints a number. */
export const toy = (extra: Record<string, string> = {}) =>
  repoWith({
    'package.json': JSON.stringify({
      type: 'module',
      scripts: { test: 'node --test', bench: 'node bench.mjs' },
    }),
    'src/sum.js': 'export const sum = (a, b) => a + b;\n',
    'test/sum.test.js': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { sum } from '../src/sum.js';",
      "test('adds', async () => {",
      '  await new Promise((done) => setTimeout(done, 1200));',
      '  assert.equal(sum(1, 2), 3);',
      '});',
      '',
    ].join('\n'),
    'bench.mjs':
      'await new Promise((done) => setTimeout(done, 600));\nconsole.log(Math.random() * 100);\n',
    ...extra,
  });
export const sandbox = (copy: string, spec: Spec): SandboxConfig => ({
  isolation: 'worktree',
  worktree: copy,
  readOnly: [],
  data: spec.scope.data,
  path: spec.scope.path,
  network: spec.scope.network,
  cache: join(dir.path, 'cache'),
  protect: [],
});
export const find = async (
  repo: string,
  onProgress?: (p: GoalProgress) => void,
  times: Partial<typeof STEADY> = {},
) => {
  await writeFile(join(clock(), 'times.json'), JSON.stringify({ ...STEADY, ...times }));
  return findGoals({
    repo,
    sandbox,
    worktrees: join(dir.path, 'worktrees'),
    ...(onProgress ? { onProgress } : {}),
  });
};
/** Tests that are mostly Node starting. */
export const QUICK = { 'test-time': [0.41, 0.4, 0.42] };
