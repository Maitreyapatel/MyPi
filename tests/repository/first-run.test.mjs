import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_USAGE,
  firstLine,
  firstOptions,
  firstResult,
  goalsShown,
  goalsTable,
  installSteps,
  milestones,
  minutes,
  options,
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
  assert.match(python[0], /^"\$\(python3 -c .*realpath\(sys\.executable\).*\)" -m venv \.venv$/);
  assert.match(python[1], /-r requirements-dev\.txt$/);
  assert.match(python[2], /-e '\.\[test,tests,testing,dev\]' \|\| .* -e \.$/);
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

test('the first mode takes a repository or the sample, and --install', () => {
  const base = ['--home', '/h', '--download', '/d', '--agent', 'pi'];
  assert.deepEqual(firstOptions([...base, '--repo', 'https://example.com/a/x.git', '--install']), {
    home: '/h',
    download: '/d',
    repo: 'https://example.com/a/x.git',
    sample: false,
    agent: 'pi',
    model: null,
    install: true,
    minutes: 90,
    out: null,
    agentDir: null,
  });
  const sample = firstOptions([...base, '--sample', '--minutes', '30', '--out', 'r.json']);
  assert.equal(sample.sample, true);
  assert.equal(sample.repo, null);
  assert.equal(sample.install, false);
  assert.equal(sample.minutes, 30);
  assert.equal(sample.out, 'r.json');
  // A model (0.32) names its agent, and is passed through; --agent, if given, agrees with it.
  const home = ['--home', '/h', '--download', '/d', '--sample'];
  for (const [model, agent] of [
    ['codex/gpt-6-luna', 'codex'],
    ['claude-code/sonnet', 'claude-code'],
    ['openai/gpt-6', 'pi'],
    ['codex', 'codex'],
  ])
    assert.deepEqual(
      [
        firstOptions([...home, '--model', model]).agent,
        firstOptions([...home, '--model', model]).model,
      ],
      [agent, model],
    );
  assert.equal(
    firstOptions([...home, '--agent', 'codex', '--model', 'codex/gpt-6-luna']).agent,
    'codex',
  );
  // One of --repo and --sample, a known agent, and the folders.
  for (const bad of [
    base,
    [...base, '--repo', 'x', '--sample'],
    ['--home', '/h', '--download', '/d', '--agent', 'gpt', '--sample'],
    [...home, '--agent', 'pi', '--model', 'codex/gpt-6-luna'],
    ['--home', '/h', '--download', '/d', '--sample'],
    ['--download', '/d', '--agent', 'pi', '--sample'],
    [...base, '--sample', '--minutes', 'soon'],
  ])
    assert.throws(() => firstOptions(bad), { message: FIRST_USAGE });
  // A value that looks like a flag is no value.
  const { opt, has } = options(['--repo', '--sample']);
  assert.equal(opt('repo', null), null);
  assert.equal(has('sample'), true);
});

test("the first mode's result: the minutes of each step, the packages and the goals shown", () => {
  const o = firstOptions([
    '--home',
    '/h',
    '--download',
    '/d',
    '--agent',
    'claude-code',
    '--repo',
    'https://example.com/a/left-pad.git',
    '--install',
  ]);
  const result = firstResult(o, 'mypi-0.32.0-linux-x64.tar.gz');
  assert.deepEqual(result, {
    agent: 'claude-code',
    model: null,
    repo: 'https://example.com/a/left-pad.git',
    archive: 'mypi-0.32.0-linux-x64.tar.gz',
    minutes: { installed: null, packages: null, goals: null, kept: null, end: null },
    packages: null,
    goalsShown: [],
    state: null,
    headline: null,
  });
  const lines = [
    { ms: 1, text: 'Found 2 goals in 1 min 3 s.' },
    { ms: 2, text: '  1. Make the tests faster: 1.87 s, noise ± 0.004 s, 2 s per measure' },
    { ms: 3, text: '     Your tests take about 1.87 s; faster tests mean faster work.' },
    { ms: 4, text: '  2. Fix lint problems: 12 problems, 3 s per measure' },
    { ms: 5, text: 'Started "test-time": make the tests faster, with Claude Code.' },
  ];
  result.goalsShown = goalsShown(lines);
  assert.deepEqual(result.goalsShown, [
    '1. Make the tests faster: 1.87 s, noise ± 0.004 s, 2 s per measure',
    '2. Fix lint problems: 12 problems, 3 s per measure',
  ]);
  result.packages = { steps: ['npm ci'], failed: null };
  Object.assign(result.minutes, { installed: 0.4, packages: 1.1, goals: 2.5, kept: 9, end: 31 });
  result.state = 'done';
  assert.equal(
    firstLine(result),
    'claude-code on left-pad: installed 0.4 min, packages 1.1 min, goals 2.5 min (2 shown), first kept 9 min, end 31 min (done)',
  );
  const plain = firstResult(
    firstOptions(['--home', '/h', '--download', '/d', '--agent', 'pi', '--sample']),
    'a.tar.gz',
  );
  assert.equal(plain.repo, 'sample');
  assert.equal(
    firstLine(plain),
    'pi on the sample: installed - min, goals - min (0 shown), first kept - min, end - min (no run)',
  );
  const model = firstResult(
    firstOptions(['--home', '/h', '--download', '/d', '--model', 'codex/gpt-6-luna', '--sample']),
    'a.tar.gz',
  );
  assert.equal(model.agent, 'codex');
  assert.match(firstLine(model), /^codex\/gpt-6-luna on the sample: /);
});
