import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  goalsTable,
  installSteps,
  milestones,
  minutes,
  parseRepos,
} from '../../evals/first-run/lib.mjs';

test('the first-run eval reads its repository list and names each after its URL', () => {
  assert.deepEqual(
    parseRepos(
      '[{"url":"https://example.com/a/left-pad.git","commit":"abc"},{"url":"https://example.com/b/x/","commit":"def","name":"x-2"}]',
    ),
    [
      { url: 'https://example.com/a/left-pad.git', commit: 'abc', name: 'left-pad' },
      { url: 'https://example.com/b/x/', commit: 'def', name: 'x-2' },
    ],
  );
  assert.throws(() => parseRepos('{}'), /JSON array/);
  assert.throws(() => parseRepos('[{"url":"u"}]'), /Entry 1 needs a "url" and a "commit"/);
});

test('it installs a repository the usual way, from the files at its top', () => {
  assert.deepEqual(installSteps(['package.json', 'pnpm-lock.yaml']), [
    'pnpm install --frozen-lockfile',
  ]);
  assert.deepEqual(installSteps(['package.json', 'package-lock.json']), ['npm ci']);
  assert.deepEqual(installSteps(['package.json']), ['npm install']);
  const python = installSteps(['pyproject.toml', 'requirements-dev.txt', 'README.md']);
  assert.equal(python[0], 'python3 -m venv .venv');
  assert.match(python[1], /-r requirements-dev\.txt$/);
  assert.match(python[2], /-e '\.\[test\]'/);
  assert.deepEqual(installSteps(['Cargo.toml']), ['cargo fetch']);
  assert.deepEqual(installSteps(['go.mod', 'go.sum']), ['go mod download']);
  assert.deepEqual(installSteps(['Makefile']), []);
});

test('it prints the goals found as a table, and times a first run from its lines', () => {
  const table = goalsTable([
    {
      name: 'tiny',
      goals: [{ title: 'Make the tests faster', value: 1.87, unit: 's' }],
      dropped: [{ title: 'Fix lint problems', reason: 'It printed no number.' }],
      problems: [],
      seconds: 31,
    },
    { name: 'gone', error: 'could not check it out: no such commit in this repository' },
  ]).split('\n');
  assert.match(table[0], /^Repository\s+Goals\s+Left out\s+Problems\s+Seconds$/);
  assert.match(
    table[2],
    /^tiny\s+Make the tests faster \(1\.87 s\)\s+Fix lint problems: It printed no number\.\s+-\s+31$/,
  );
  assert.match(table[3], /^gone\s+error: could not check it out: no such commit i…\s+-\s+-\s+-$/);
  const seen = milestones([
    { ms: 1000, text: 'Pi will do the work.' },
    { ms: 2000, text: 'Measuring goals in /r … (this takes a few minutes)' },
    { ms: 95_000, text: 'Found 2 goals in 1 min 33 s.' },
    { ms: 99_000, text: 'Started "test-time": make the tests faster, with Pi.' },
    { ms: 600_000, text: 'Kept a change: test seconds 1.87 → 1.2 (-35.8%).' },
  ]);
  assert.deepEqual(seen, { measuring: 2000, goals: 95_000, run: 'test-time', kept: 600_000 });
  assert.equal(minutes(seen.goals), 1.6);
  assert.equal(minutes(null), null);
});
