// The goals of a repository, measured in a copy: numbers that are too noisy, too short or not there.
import { describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repoWith, PASSING } from '../helpers/goals.js';
import { toy, find, QUICK } from '../helpers/goals-clock.js';

describe('measuring the goals in a copy', () => {
  it('a metric too noisy to see a gain is dropped, with the reason', async () => {
    // Each run takes longer or shorter than the one before.
    const report = await find(await toy(), undefined, { 'bench-time': [0.3, 0.9, 0.2, 1] });
    expect(report.goals.map((g) => g.name)).toEqual(['test-time']);
    expect(report.dropped).toEqual([
      PASSING,
      {
        title: 'Make the benchmark faster',
        reason: 'It varies by 62% between identical runs, too much to see a gain.',
      },
    ]);
  }, 60_000);

  // 0.32: a harness that runs for a set time is measured by its throughput, or left out.
  it('a benchmark that runs for a set time: its ops/sec, or left out when it prints none', async () => {
    const harness = async (bench: string) => {
      const repo = await toy({
        'package.json': JSON.stringify({
          type: 'module',
          scripts: { test: 'node --test', bench: 'node bench.mjs' },
          devDependencies: { benchmark: '2.1.4' },
        }),
        '.gitignore': 'node_modules/\n',
        'bench.mjs': bench,
      });
      await mkdir(join(repo, 'node_modules'), { recursive: true });
      return find(repo);
    };
    const said = await harness(
      [
        "console.log('  fast x 4,000,000 ops/sec ±0.50% (90 runs sampled)');",
        "console.log('  slow x 1,000,000 ops/sec ±0.80% (88 runs sampled)');",
        '',
      ].join('\n'),
    );
    expect(said.problems).toEqual([]);
    expect(said.goals.map((g) => g.name)).toEqual(['bench-ops', 'test-time']);
    expect(said.goals[0]).toMatchObject({
      title: 'Make the benchmark faster',
      value: 2_000_000,
      sd: 0,
      unit: 'ops/sec',
      direction: 'maximize',
      why: '`npm run bench` measures about 2,000,000 ops/sec; it is the speed your repository already measures.',
    });
    expect(said.goals[0]!.runs).toHaveLength(3);
    const silent = await harness("console.log('3 tests completed.');\n");
    expect(silent.goals.map((g) => g.name)).toEqual(['test-time']);
    expect(silent.dropped).toEqual([
      PASSING,
      {
        title: 'Make the benchmark faster',
        reason: 'Its benchmark runs for a set time, so its total time cannot show a gain.',
      },
    ]);
  }, 60_000);

  // 0.32: mime-types' tests took 0.4 s, mostly Node starting; every attempt was withdrawn.
  it('tests under a second are left out beside another goal, and kept, saying so, when alone', async () => {
    const quick = "import { test } from 'node:test';\ntest('one', () => {});\n";
    const beside = await find(await toy({ 'test/sum.test.js': quick }), undefined, QUICK);
    expect(beside.goals.map((g) => g.name)).toEqual(['bench-time']);
    expect(beside.dropped).toEqual([
      PASSING,
      {
        title: 'Make the tests faster',
        reason: 'Its tests already take under a second: little time to win.',
      },
    ]);
    const onlyTests = () =>
      toy({
        'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
        'test/sum.test.js': quick,
      });
    const alone = await find(await onlyTests(), undefined, QUICK);
    expect(alone.dropped).toEqual([PASSING]);
    expect(alone.goals).toMatchObject([
      {
        name: 'test-time',
        unit: 's',
        why: 'Your tests already take under a second (about 0.41 s): little time to win, but it is the only goal found.',
      },
    ]);
    // Alone and too noisy, as a test this short is on a busy machine: left out, with that reason.
    const noisy = await find(await onlyTests(), undefined, { 'test-time': [0.4, 0.6, 0.5] });
    expect(noisy.goals).toEqual([]);
    expect(noisy.dropped).toEqual([
      PASSING,
      {
        title: 'Make the tests faster',
        reason: 'It varies by 20% between identical runs, too much to see a gain.',
      },
    ]);
  }, 60_000);

  // 0.32: on jshttp/cookie, npm skipped rolldown's binding on a Node older than rolldown wants,
  // and MyPi said "npm install" again and again.
  it('a native package npm skipped names the Node it needs, not npm install again', async () => {
    const repo = await toy({
      '.gitignore': 'node_modules\n',
      'package.json': JSON.stringify({
        type: 'module',
        scripts: { test: `node -e "require('fakebundler')"` },
      }),
    });
    const pkg = join(repo, 'node_modules', 'fakebundler');
    await mkdir(pkg, { recursive: true });
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({
        name: 'fakebundler',
        main: 'index.cjs',
        engines: { node: '>=999' },
        optionalDependencies: { '@fakebundler/binding-linux-x64-gnu': '1.0.0' },
      }),
    );
    await writeFile(join(pkg, 'index.cjs'), "require('@fakebundler/binding-linux-x64-gnu');\n");
    const report = await find(repo);
    expect(report.goals).toEqual([]);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]!.message).toMatch(
      /^npm skipped `@fakebundler\/binding-linux-x64-gnu`: this Node \(\d+\.\d+\.\d+\) is older than `fakebundler` needs \(>=999\)\.$/,
    );
    expect(report.problems[0]!.fix).toBe('Install a newer Node, then run `npm install` again.');
  }, 60_000);

  it('no tests, no goal: the line says what to do instead', async () => {
    const repo = await repoWith({ 'notes.txt': 'hello\n' });
    const report = await find(repo);
    expect(report).toMatchObject({ goals: [], dropped: [], problems: [] });
    expect(report.line).toBe(
      'Found no goal MyPi can measure here. Describe your goal, or try the sample.',
    );
  });
});
