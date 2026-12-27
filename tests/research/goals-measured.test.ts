// The goals of a repository, measured in a copy: what is offered, and what stands in the way of a goal.
import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tooOldForHelpers, tooOldForTests, parseSpec, type GoalProgress } from '@mypi/research';
import { exec, ROOT, dir, repoWith, PASSING } from '../helpers/goals.js';
import { STEADY, toy, find, QUICK } from '../helpers/goals-clock.js';

describe('measuring the goals in a copy', () => {
  it('measures each goal three times and gives back ready specs, best first', async () => {
    const repo = await toy();
    // 0.32: each goal is told as it starts, the tests first.
    const progress: GoalProgress[] = [];
    const report = await find(repo, (p) => progress.push(p));
    expect(progress).toEqual([
      { title: 'Make the tests pass', n: 1, of: 3 },
      { title: 'Make the benchmark faster', n: 2, of: 3 },
      { title: 'Make the tests faster', n: 3, of: 3 },
    ]);
    expect(report.problems).toEqual([]);
    // The tests pass: their goal was measured, so it is listed with why (0.32).
    expect(report.dropped).toEqual([PASSING]);
    expect(report.goals.map((g) => g.name)).toEqual(['bench-time', 'test-time']);
    for (const goal of report.goals) {
      expect(goal).toMatchObject({ kind: 'optimize', unit: 's', direction: 'minimize' });
      // The last three: a benchmark's first run only warms it up.
      expect(goal.runs).toEqual(STEADY[goal.name as keyof typeof STEADY].slice(-3));
      expect(goal.sd).toBeCloseTo(0.01);
      // How long a run of it took by this computer's own clock: each sleeps for more than that.
      expect(goal.seconds).toBeGreaterThan(0.5);
      // The timeouts suit the measured time: two minutes is the least.
      expect(parseSpec(goal.text, `${goal.name}.md`).budget).toMatchObject({
        metricTimeoutMs: 2 * 60_000,
        experimentTimeoutMs: 10 * 60_000,
      });
    }
    expect(report.goals.map((g) => g.value.toFixed(3))).toEqual(['0.610', '1.210']);
    expect(report.goals[0]!.why).toMatch(/about 0\.61 s/);
    expect(report.goals[1]!.why).toMatch(/about 1\.21 s/);
    expect(report.line).toMatch(/^Found 2 goals in \d+ s\.$/);
    // The copy is gone, and nothing was written to the repository.
    expect(readdirSync(join(dir.path, 'worktrees'))).toEqual([]);
    expect(existsSync(join(repo, '.mypi'))).toBe(false);
  }, 60_000);

  it('an old `node` first on the PATH is named, not "exited 1" (0.32)', async () => {
    // Ubuntu 20.04's node is 10.19: the helper scripts (modules with top-level await) fail on it.
    expect(tooOldForHelpers('v10.19.0\n')).toBe('v10.19.0');
    expect(tooOldForHelpers('v14.7.0')).toBe('v14.7.0');
    expect(tooOldForHelpers('v14.8.0')).toBeNull();
    expect(tooOldForHelpers('v24.24.0')).toBeNull();
    expect(tooOldForHelpers('')).toBeNull();
    // A `node` that says it is 10.19 and runs the tests with this one.
    const bin = join(dir.path, 'old-node');
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, 'node'),
      `#!/bin/sh\n[ "$1" = --version ] && { echo v10.19.0; exit 0; }\nexec '${process.execPath}' "$@"\n`,
    );
    await chmod(join(bin, 'node'), 0o755);
    const repo = await toy();
    const path = process.env.PATH ?? '';
    vi.stubEnv('PATH', `${bin}:${path}`);
    const report = await find(repo).finally(() => vi.stubEnv('PATH', path));
    const why = 'It needs Node 14.8 or newer first on your PATH; `node` there is v10.19.0.';
    expect(report.goals).toEqual([]);
    expect(report.dropped).toEqual([
      PASSING,
      { title: 'Make the benchmark faster', reason: why },
      { title: 'Make the tests faster', reason: why },
    ]);
  }, 60_000);

  it('tests that do not start on an old `node` name it in the fix (0.32.1)', async () => {
    expect(tooOldForTests('v10.19.0\n')).toBe('v10.19.0');
    expect(tooOldForTests('v12.22.9')).toBe('v12.22.9');
    expect(tooOldForTests('v18.0.0')).toBeNull();
    expect(tooOldForTests('nonsense')).toBeNull();
    // `node --test` on Node 10 says only "bad option": a runner that stops before any test.
    const repo = await toy({
      'package.json': JSON.stringify({
        type: 'module',
        scripts: { test: 'node --no-such-option' },
      }),
    });
    const newer = await find(repo);
    expect(newer.problems).toEqual([
      {
        message: 'The tests did not start: node: bad option: --no-such-option.',
        fix: 'Run `npm test` yourself to see why, then try again.',
      },
    ]);
    const bin = join(dir.path, 'old-node-10');
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, 'node'),
      `#!/bin/sh\n[ "$1" = --version ] && { echo v10.19.0; exit 0; }\nexec '${process.execPath}' "$@"\n`,
    );
    await chmod(join(bin, 'node'), 0o755);
    const path = process.env.PATH ?? '';
    vi.stubEnv('PATH', `${bin}:${path}`);
    const old = await find(repo).finally(() => vi.stubEnv('PATH', path));
    expect(old.goals).toEqual([]);
    expect(old.problems).toEqual([
      {
        // The stand-in runs this Node by its full path.
        message: expect.stringMatching(
          /^The tests did not start: \S*node: bad option: --no-such-option\.$/,
        ),
        fix: '`node` first on your PATH is v10.19.0, older than most tests need: put Node 18 or newer first, then try again.',
      },
    ]);
  }, 60_000);

  it('failing tests leave only the Build; a missing package is a problem with its fix', async () => {
    const failing = await toy({
      'test/sum.test.js':
        "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('adds', () => assert.equal(1 + 1, 3));\n",
    });
    const report = await find(failing);
    expect(report.goals).toMatchObject([
      { name: 'tests-pass', kind: 'build', title: 'Make the tests pass', value: 0 },
    ]);
    expect(parseSpec(report.goals[0]!.text, 'tests-pass.md').kind).toBe('build');
    expect(report.dropped).toEqual([
      { title: 'Make the benchmark faster', reason: 'It needs passing tests.' },
      { title: 'Make the tests faster', reason: 'It needs passing tests.' },
    ]);
    const missing = await toy({
      'test/sum.test.js': "import 'left-pad-not-here';\n",
    });
    const blocked = await find(missing);
    expect(blocked.goals).toEqual([]);
    expect(blocked.problems).toEqual([
      {
        message: 'The tests could not load `left-pad-not-here`.',
        fix: 'Install its packages first: `npm install`.',
      },
    ]);
    expect(blocked.line).toBe('Found no goal yet: fix the problem below, then try again.');
    // rustup without a default Rust: a problem to fix, not tests to make pass.
    const noRust = await toy({
      'package.json': JSON.stringify({
        type: 'module',
        scripts: { test: 'node no-rust.mjs' },
      }),
      'no-rust.mjs':
        'console.error("error: rustup could not choose a version of cargo to run, because one wasn\'t specified explicitly, and no default is configured.");\nprocess.exit(1);\n',
    });
    expect((await find(noRust)).problems).toEqual([
      {
        message: 'Rust is installed without a default version, so `cargo` cannot run.',
        fix: 'Run `rustup default stable`, then try again.',
      },
    ]);
    const oldRust = await toy({
      'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node old-rust.mjs' } }),
      'old-rust.mjs':
        "console.error('The package requires the Cargo feature called `edition2024`, but that feature is not stabilized in this version of Cargo (1.75.0).');\nprocess.exit(101);\n",
    });
    expect((await find(oldRust)).problems).toEqual([
      {
        message: 'The repository needs a newer Rust than the one MyPi found (1.75.0).',
        fix: 'Update Rust with `rustup update`, or put a newer `cargo` first on your PATH, then try again.',
      },
    ]);
  }, 60_000);

  // 0.32: the Build only when tests ran and failed; a runner that crashed first is a problem.
  it('a runner that crashes before any test is a problem, not a Build', async () => {
    const crash = await toy({
      'package.json': JSON.stringify({
        type: 'module',
        scripts: { test: `node -e "throw new SyntaxError('x')"` },
      }),
    });
    const report = await find(crash);
    expect(report.goals).toEqual([]);
    expect(report.problems).toEqual([
      {
        message: 'The tests did not start: SyntaxError: x.',
        fix: 'Run `npm test` yourself to see why, then try again.',
      },
    ]);
  }, 60_000);

  it('crates not downloaded yet are a problem; a failing cargo test is still a Build', async () => {
    // What `cargo test` printed in a run of a crate whose packages were not fetched.
    const notFetched = [
      '    Updating crates.io index',
      'warning: failed to write cache, path: /home/me/.cargo/registry/index/index.crates.io-1949cf8c6b5b557f/.cache/nu/m_/num_cpus, error: Read-only file system (os error 30)',
      '     Locking 62 packages to latest compatible versions',
      ' Downloading crates ...',
      '  Downloaded getrandom v0.4.4',
      'error: failed to open `/home/me/.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f/getrandom-0.4.4.crate`',
      '',
      'Caused by:',
      '  Read-only file system (os error 30)',
    ];
    const printing = (lines: string[], code: number) =>
      toy({
        'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node cargo.mjs' } }),
        'cargo.mjs': `console.error(${JSON.stringify(lines.join('\n'))});\nprocess.exit(${code});\n`,
      });
    expect((await find(await printing(notFetched, 101))).problems).toEqual([
      {
        message: 'Its Rust packages are not downloaded yet.',
        fix: 'Run `cargo fetch` in the repository, then try again.',
      },
    ]);
    // The index's cache warning alone, then a test that fails: the tests ran.
    const failing = await find(
      await printing(
        [
          ...notFetched.slice(0, 3),
          'test tests::one ... FAILED',
          'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out',
        ],
        101,
      ),
    );
    expect(failing.problems).toEqual([]);
    expect(failing.goals.map((g) => g.name)).toEqual(['tests-pass']);
  }, 60_000);

  // The package manager the lockfile names is not installed: say how to get it.
  const lacking = (name: string) =>
    ['/usr/bin', '/bin', dirname(process.execPath)].some((d) => existsSync(join(d, name)));
  it.skipIf(lacking('bun'))(
    'a missing bun, pnpm or yarn: the fix says how to get it',
    async () => {
      const repo = await toy({ 'bun.lock': '{}\n' });
      const path = process.env.PATH ?? '';
      vi.stubEnv('PATH', '/usr/bin:/bin');
      const report = await find(repo).finally(() => vi.stubEnv('PATH', path));
      expect(report.problems).toEqual([
        {
          message: 'The tests need `bun`, which MyPi could not find.',
          fix: 'Install bun (see bun.sh), then try again.',
        },
      ]);
    },
    60_000,
  );

  // 0.32: mime-types and escape-html had a lint goal with nothing to fix.
  it('a lint goal already at no problems is left out, with the reason', async () => {
    const lint = async (errors: number) => {
      const repo = await repoWith({
        '.gitignore': 'node_modules/\n',
        'package.json': JSON.stringify({
          type: 'module',
          scripts: { test: 'node --test' },
          devDependencies: { eslint: '^9.0.0' },
        }),
        'eslint.config.js': 'export default [];\n',
        'src/one.js': 'export const one = 1;\n',
        'test/one.test.js':
          "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { one } from '../src/one.js';\ntest('one', () => assert.equal(one, 1));\n",
      });
      // An installed ESLint that finds this many problems, in its JSON format.
      const report = JSON.stringify([
        { filePath: 'src/one.js', errorCount: errors, warningCount: 0 },
      ]);
      await mkdir(join(repo, 'node_modules', '.bin'), { recursive: true });
      await writeFile(
        join(repo, 'node_modules', '.bin', 'eslint'),
        `#!/bin/sh\necho '${report}'\nexit ${errors ? 1 : 0}\n`,
        { mode: 0o755 },
      );
      return find(repo);
    };
    const clean = await lint(0);
    expect(clean.problems).toEqual([]);
    expect(clean.goals.map((g) => g.name)).not.toContain('lint');
    expect(clean.dropped).toContainEqual({
      title: 'Fix lint problems',
      reason: 'It already has no lint problems.',
    });
    const messy = await lint(2);
    expect(messy.goals.find((g) => g.name === 'lint')).toMatchObject({
      value: 2,
      unit: 'problems',
    });
    expect(messy.dropped.map((d) => d.title)).not.toContain('Fix lint problems');
    // Lint with problems is a goal of its own, and no other goal's check runs it.
    for (const goal of messy.goals) {
      expect(parseSpec(goal.text, `${goal.name}.md`).check).toBe('npm test');
      expect(goal.why).not.toContain('Lint must stay clean.');
    }
  }, 60_000);

  // 0.32: on escape-html, a kept change failed the repository's own ESLint, which the goal finder
  // had just measured clean; and nyc was installed, yet coverage was never measured.
  it('escape-html: with lint clean, every goal keeps it so; coverage through nyc', async () => {
    const layout = async (lines: number) => {
      const repo = await repoWith({
        '.gitignore': 'node_modules/\n.nyc_output\ncoverage\n',
        'package.json': JSON.stringify({
          type: 'module',
          scripts: {
            bench: 'node benchmark/index.js',
            lint: 'eslint .',
            test: 'node --test',
            'test-cov': 'nyc --reporter=html --reporter=text npm test',
          },
          devDependencies: { benchmark: '2.1.4', eslint: '9.0.0', nyc: '13.1.0' },
        }),
        // A flat config ignores no dot folder, and this one does not ignore .mypi/: MyPi leaves its
        // helper files out of the count and the check itself.
        'eslint.config.js': "export default [{ rules: { 'no-unused-vars': 'error' } }];\n",
        // A helper file of an earlier run, with a name it never uses: not this repository's code.
        '.mypi/research/old/helper.mjs': "import { join } from 'node:path';\nconsole.log(1);\n",
        'index.js':
          "const matchHtmlRegExp = /[\"'&<>]/;\nexport const escape = (s) => (matchHtmlRegExp.test(s) ? s.replace(/&/g, '&amp;') : s);\n",
        'test/index.test.js':
          "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { escape } from '../index.js';\ntest('escapes', () => assert.equal(escape('&'), '&amp;'));\n",
        'benchmark/index.js':
          "console.log('  no special characters x 14,000,000 ops/sec ±0.50% (90 runs sampled)');\n",
      });
      const bin = join(repo, 'node_modules', '.bin');
      await mkdir(bin, { recursive: true });
      // The real ESLint, as the repository installs its own.
      await writeFile(
        join(bin, 'eslint'),
        `#!/bin/sh\nexec '${process.execPath}' '${join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js')}' "$@"\n`,
        { mode: 0o755 },
      );
      // nyc runs the tests, then prints istanbul's text table.
      const table = [
        '----------|---------|----------|---------|---------|-------------------',
        'File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s ',
        '----------|---------|----------|---------|---------|-------------------',
        `All files |     ${lines} |      100 |     100 |     ${lines} |                   `,
        ` index.js |     ${lines} |      100 |     100 |     ${lines} | 2                 `,
        '----------|---------|----------|---------|---------|-------------------',
      ].join('\n');
      await writeFile(
        join(bin, 'nyc'),
        `#!/bin/sh\n[ "$1" = --reporter=text ] || exit 9\nshift\n"$@" || exit $?\ncat <<'TABLE'\n${table}\nTABLE\n`,
        { mode: 0o755 },
      );
      return repo;
    };
    const repo = await layout(85);
    const progress: GoalProgress[] = [];
    const report = await find(repo, (p) => progress.push(p), QUICK);
    expect(report.problems).toEqual([]);
    expect(progress.map((p) => p.title)).toEqual([
      'Make the tests pass',
      'Make the benchmark faster',
      'Make the tests faster',
      'Raise test coverage',
      'Fix lint problems',
    ]);
    // Every measured goal is offered or left out, with why.
    expect(report.goals.map((g) => g.name)).toEqual(['bench-ops', 'coverage']);
    expect(report.dropped).toEqual([
      PASSING,
      { title: 'Fix lint problems', reason: 'It already has no lint problems.' },
      {
        title: 'Make the tests faster',
        reason: 'Its tests already take under a second: little time to win.',
      },
    ]);
    const coverage = report.goals[1]!;
    expect(coverage).toMatchObject({ value: 85, unit: '%' });
    const gate =
      'npm test && node_modules/.bin/eslint --no-inline-config --ignore-pattern .mypi/ --max-warnings 0 .';
    for (const goal of report.goals) {
      const spec = parseSpec(goal.text, `${goal.name}.md`);
      expect(spec.check).toBe(gate);
      expect(spec.goal.endsWith(' Lint must stay clean.')).toBe(true);
      expect(goal.why.endsWith(' Lint must stay clean.')).toBe(true);
    }
    expect(parseSpec(coverage.text, 'coverage.md').metric.command).toBe(
      'node .mypi/research/coverage/coverage.mjs -- node_modules/.bin/nyc --reporter=text npm test',
    );
    // The check passes on the code as it is, and fails once a change adds a lint problem: such a
    // change is not kept.
    const check = (cwd: string) =>
      exec('/bin/bash', ['-c', gate], { cwd }).then(
        () => 0,
        (e: { code?: number }) => e.code ?? 1,
      );
    expect(await check(repo)).toBe(0);
    await writeFile(
      join(repo, 'index.js'),
      "const matchHtmlRegExp = /[\"'&<>]/;\nexport const escape = (s) => s.replace(/&/g, '&amp;');\n",
    );
    expect(await check(repo)).toBe(1);
    // Every line already run: coverage is left out, with why.
    const full = await find(await layout(100), undefined, QUICK);
    expect(full.goals.map((g) => g.name)).toEqual(['bench-ops']);
    expect(full.dropped).toContainEqual({
      title: 'Raise test coverage',
      reason: 'Its tests already run every line.',
    });
  }, 90_000);
});
