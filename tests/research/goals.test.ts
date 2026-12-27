// The goal finder (0.32, STEP6 R2 and R3): goals read from a repository's own tooling, each a
// ready spec, measured in a fresh copy before they are shown; its helper scripts; the sample.
// The goals as they are measured: goals-measured.test.ts and goals-measured-more.test.ts.
import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CARGO_BENCH_SCRIPT,
  COUNT_SCRIPT,
  COVERAGE_SCRIPT,
  createSample,
  detectGoals,
  goalsLine,
  lastError,
  nativeModule,
  nodeFits,
  notStarted,
  OPS_SCRIPT,
  parseSpec,
  SAMPLE_FILES,
  skippedNative,
  testsFailed,
  TIME_SCRIPT,
  type Spec,
} from '@mypi/research';
import { exec, dir, repoWith, names, specs } from '../helpers/goals.js';

describe('detecting goals from the repository’s own files', () => {
  it('npm: a Build first, then the benchmark, the tests, coverage and lint, each a spec', async () => {
    const repo = await repoWith({
      'package.json': JSON.stringify({
        scripts: {
          test: 'node --test',
          bench: 'node bench.mjs',
          coverage: 'c8 node --test',
          lint: 'eslint .',
        },
        devDependencies: { eslint: '^9.0.0', c8: '^10.0.0' },
      }),
      'eslint.config.js': 'export default [];\n',
      'src/index.js': 'export const one = 1;\n',
    });
    await mkdir(join(repo, 'node_modules'), { recursive: true });
    const found = await detectGoals(repo);
    expect(found).toMatchObject({ tool: 'node', test: 'npm test', problems: [] });
    expect(names(found)).toEqual(['tests-pass', 'bench-time', 'test-time', 'coverage', 'lint']);
    const [build, bench, tests, coverage, lint] = specs(found) as Spec[];
    expect(build).toMatchObject({
      kind: 'build',
      metric: { command: 'npm test', parse: { kind: 'exit-code' } },
      check: null,
    });
    expect(bench!.metric).toMatchObject({
      command: 'node .mypi/research/bench-time/time.mjs -- npm run bench',
      direction: 'minimize',
    });
    expect(bench!.scope.readOnly).toEqual(expect.arrayContaining(['bench.*', 'test/**']));
    expect(tests).toMatchObject({
      check: 'npm test',
      scope: { editable: ['src/**'], network: true },
      budget: { experiments: 10, hours: 0.5, agents: 2, plateau: 6 },
    });
    // The tests, their settings and the helper files cannot change in a speed or count goal.
    expect(tests!.scope.readOnly).toEqual(
      expect.arrayContaining([
        'test/**',
        'tests/**',
        '**/*.test.*',
        '**/*_test.*',
        '**/test_*.py',
        'spec/**',
        'package.json',
        '.mypi/research/test-time/**',
      ]),
    );
    expect(tests!.ideas.split('\n')).toHaveLength(3);
    // Coverage rises by adding tests: only tests change.
    expect(coverage!.metric).toMatchObject({
      command: 'node .mypi/research/coverage/coverage.mjs -- npm run coverage',
      direction: 'maximize',
    });
    expect(coverage!.scope.editable).toContain('test/**');
    expect(lint!.metric.command).toBe(
      'node .mypi/research/lint/count.mjs -- node_modules/.bin/eslint --no-inline-config --ignore-pattern .mypi/ --format json .',
    );
    expect(found.candidates[1]).toMatchObject({
      title: 'Make the benchmark faster',
      metric: { unit: 's', direction: 'minimize' },
      files: [{ path: '.mypi/research/bench-time/time.mjs', content: TIME_SCRIPT }],
    });
    expect(found.candidates.map((c) => c.why).every((w) => w.length > 0)).toBe(true);
  });

  // 0.32: escape-html has nyc and no coverage script.
  it('coverage through nyc or c8 when there is no coverage script, as istanbul prints it', async () => {
    const coverage = async (scripts: Record<string, string>, tool: string) => {
      const repo = await repoWith({
        'package.json': JSON.stringify({ scripts, devDependencies: { [tool]: '1.0.0' } }),
        'index.js': 'module.exports = 1;\n',
      });
      await mkdir(join(repo, 'node_modules'), { recursive: true });
      const found = await detectGoals(repo);
      const spec = specs(found)[names(found).indexOf('coverage')];
      return spec?.metric.command;
    };
    const wrapped = (command: string) => `node .mypi/research/coverage/coverage.mjs -- ${command}`;
    expect(await coverage({ test: 'mocha test/' }, 'nyc')).toBe(
      wrapped('node_modules/.bin/nyc --reporter=text npm test'),
    );
    expect(await coverage({ test: 'node --test' }, 'c8')).toBe(
      wrapped('node_modules/.bin/c8 --reporter=text npm test'),
    );
    // Tests that already run under c8 print its table themselves.
    expect(await coverage({ test: 'c8 node --test' }, 'c8')).toBe(wrapped('npm test'));
    // A coverage script of the repository's own wins.
    expect(await coverage({ test: 'mocha', coverage: 'nyc mocha' }, 'nyc')).toBe(
      wrapped('npm run coverage'),
    );
    // Neither installed: no coverage goal.
    expect(await coverage({ test: 'mocha' }, 'mocha')).toBeUndefined();
  });

  it('pnpm and yarn run their own way; packages listed but not installed are a problem', async () => {
    // A pnpm on PATH: only the packages are missing.
    const path = process.env.PATH ?? '';
    const bin = join(dir.path, 'pnpm-bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'pnpm'), '#!/bin/sh\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
    const pnpm = await repoWith({
      'package.json': JSON.stringify({
        scripts: { test: 'vitest run', benchmark: 'node bench.js' },
        devDependencies: { vitest: '^4.0.0' },
      }),
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    });
    const found = await detectGoals(pnpm).finally(() => vi.stubEnv('PATH', path));
    expect(found.test).toBe('pnpm test');
    expect(names(found)).toEqual(['tests-pass', 'bench-time', 'test-time']);
    expect(specs(found)[1]!.metric.command).toContain('-- pnpm benchmark');
    expect(found.problems).toEqual([
      {
        message: 'Its packages are not installed.',
        fix: 'Install its packages first: `pnpm install`.',
      },
    ]);
    const yarn = await repoWith({
      'package.json': JSON.stringify({
        scripts: { test: 'jest', 'test:coverage': 'jest --coverage' },
      }),
      'yarn.lock': '\n',
      'lib/index.js': 'module.exports = 1;\n',
    });
    const y = await detectGoals(yarn);
    expect(y).toMatchObject({ test: 'yarn test', problems: [] });
    expect(names(y)).toEqual(['tests-pass', 'test-time', 'coverage']);
    expect(specs(y)[2]!.metric.command).toContain('-- yarn test:coverage');
    expect(specs(y)[1]!.scope.editable).toEqual(['lib/**']);
  });

  // A run's PATH ends with MyPi's own Node folder, where `corepack enable` may have put a pnpm.
  it.skipIf(existsSync(join(dirname(process.execPath), 'pnpm')))(
    'no pnpm either: the fix says how to get it before installing (0.32)',
    async () => {
      const repo = await repoWith({
        'package.json': JSON.stringify({
          scripts: { test: 'vitest run' },
          devDependencies: { vitest: '^4.0.0' },
        }),
        'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
      });
      const path = process.env.PATH ?? '';
      vi.stubEnv('PATH', join(dir.path, 'empty'));
      const found = await detectGoals(repo).finally(() => vi.stubEnv('PATH', path));
      expect(found.problems).toEqual([
        {
          message: 'The tests need `pnpm`, which MyPi could not find.',
          fix: 'Install pnpm with `corepack enable`, or `npm install -g pnpm`, then install its packages: `pnpm install`.',
        },
      ]);
    },
  );

  it('the placeholder test script of npm init is no test at all', async () => {
    const repo = await repoWith({
      'package.json': JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1', bench: 'node b.js' },
      }),
    });
    expect(await detectGoals(repo)).toEqual({
      tool: 'node',
      test: null,
      candidates: [],
      problems: [],
    });
  });

  it('pytest: the benchmark, the tests, coverage and Ruff, from the project’s .venv', async () => {
    const repo = await repoWith({
      'pyproject.toml': [
        '[project]',
        'name = "toy"',
        '[project.optional-dependencies]',
        'test = ["pytest", "pytest-cov", "pytest-benchmark"]',
        '[tool.pytest.ini_options]',
        'testpaths = ["tests"]',
        '[tool.ruff]',
        'line-length = 100',
        '',
      ].join('\n'),
      'toy/__init__.py': '',
      'toy/core.py': 'def one():\n    return 1\n',
      'tests/test_core.py': 'from toy.core import one\n\ndef test_one():\n    assert one() == 1\n',
    });
    // The project's virtual environment (not committed, as usual): its folder goes on PATH. Its
    // Python imports pytest-cov, and Ruff is installed there.
    await mkdir(join(repo, '.venv', 'bin'), { recursive: true });
    for (const name of ['pytest', 'python3', 'ruff']) {
      await writeFile(join(repo, '.venv', 'bin', name), '#!/bin/sh\nexit 0\n');
      await chmod(join(repo, '.venv', 'bin', name), 0o755);
    }
    const found = await detectGoals(repo);
    expect(found).toMatchObject({ tool: 'python', test: 'python3 -m pytest', problems: [] });
    expect(names(found)).toEqual(['tests-pass', 'bench', 'test-time', 'coverage', 'lint']);
    const [, bench, tests, coverage, lint] = specs(found) as Spec[];
    expect(tests!.scope).toMatchObject({
      editable: ['toy/**'],
      path: [join(repo, '.venv', 'bin')],
    });
    expect(tests!.scope.readOnly).toEqual(
      expect.arrayContaining(['pyproject.toml', '**/conftest.py']),
    );
    expect(bench!.metric.command).toBe(
      'node .mypi/research/bench/bench.mjs -- python3 -m pytest --benchmark-only',
    );
    expect(coverage!.metric).toMatchObject({
      command: 'python3 -m pytest --cov --cov-report=term',
      parse: { kind: 'regex' },
      direction: 'maximize',
    });
    expect(lint!.metric.command).toContain(
      'ruff check --ignore-noqa --extend-exclude .mypi --output-format json .',
    );
    // Without a .venv it runs the pytest module of python3.
    const plain = await repoWith({
      'pytest.ini': '[pytest]\n',
      'test_a.py': 'def test_a():\n    pass\n',
    });
    const p = await detectGoals(plain);
    expect(p.test).toBe('python3 -m pytest');
    expect(specs(p)[1]!.scope).toMatchObject({ editable: ['**'], path: [] });
    // A src layout: the copy's src folder comes first, before an editable install of the
    // checkout, which a run cannot see (0.32).
    const layout = await repoWith({
      'pyproject.toml':
        '[project]\nname = "toy"\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
      'src/toy/__init__.py': '',
      'tests/test_toy.py': 'import toy\n\ndef test_toy():\n    assert toy\n',
    });
    const l = await detectGoals(layout);
    expect(l.test).toBe('PYTHONPATH=src python3 -m pytest');
    expect(specs(l)[1]).toMatchObject({
      check: 'PYTHONPATH=src python3 -m pytest',
      metric: {
        command: 'node .mypi/research/test-time/time.mjs -- PYTHONPATH=src python3 -m pytest',
      },
      scope: { editable: ['src/**'] },
    });
  });

  // 0.32: proposed without them, each failed to measure ("exited 127", "exited 4").
  it('Ruff and pytest-cov are proposed only when installed, and left out quietly', async () => {
    const repo = await repoWith({
      'pyproject.toml': [
        '[project]',
        'name = "toy"',
        '[project.optional-dependencies]',
        'test = ["pytest", "pytest-cov"]',
        '[tool.ruff]',
        'line-length = 100',
        '',
      ].join('\n'),
      'toy/__init__.py': '',
      'tests/test_toy.py': 'import toy\n\ndef test_toy():\n    assert toy\n',
    });
    const venv = join(repo, '.venv', 'bin');
    await mkdir(venv, { recursive: true });
    const program = async (path: string, script: string) => {
      await writeFile(path, `#!/bin/sh\n${script}\n`);
      await chmod(path, 0o755);
    };
    // The project's Python cannot import pytest_cov, and no ruff anywhere.
    await program(join(venv, 'python3'), '[ "$2" = "import pytest_cov" ] && exit 1; exit 0');
    const path = process.env.PATH ?? '';
    const empty = join(dir.path, 'no-ruff');
    await mkdir(empty, { recursive: true });
    vi.stubEnv('PATH', empty);
    try {
      const none = await detectGoals(repo);
      expect(names(none)).toEqual(['tests-pass', 'test-time']);
      expect(none.problems).toEqual([]);
      // Ruff on the PATH a run gets.
      await program(join(empty, 'ruff'), 'exit 0');
      expect(names(await detectGoals(repo))).toEqual(['tests-pass', 'test-time', 'lint']);
      // And pytest-cov in the .venv's Python.
      await program(join(venv, 'python3'), 'exit 0');
      expect(names(await detectGoals(repo))).toEqual([
        'tests-pass',
        'test-time',
        'coverage',
        'lint',
      ]);
    } finally {
      vi.stubEnv('PATH', path);
    }
  });

  it('cargo and go: the tests, and a benchmark where the repository has one', async () => {
    const cargo = await repoWith({
      'Cargo.toml': '[package]\nname = "toy"\n[dev-dependencies]\ncriterion = "0.5"\n',
      'src/lib.rs': 'pub fn one() -> u32 { 1 }\n',
      'benches/one.rs': 'fn main() {}\n',
    });
    const c = await detectGoals(cargo);
    expect(c).toMatchObject({ tool: 'rust', test: 'cargo test' });
    expect(names(c)).toEqual(['tests-pass', 'bench', 'test-time']);
    expect(specs(c)[1]!.metric.command).toBe(
      "node .mypi/research/bench/bench.mjs -- cargo bench --bench '*' -- --warm-up-time 1 --measurement-time 3",
    );
    expect(specs(c)[1]!.scope.readOnly).toContain('benches/**');
    const golang = await repoWith({
      'go.mod': 'module example.com/toy\n',
      'fib/fib.go': 'package fib\n',
      'fib/fib_test.go':
        'package fib\n\nimport "testing"\n\nfunc BenchmarkFib(b *testing.B) {\n\tfor i := 0; i < b.N; i++ {\n\t}\n}\n',
    });
    const g = await detectGoals(golang);
    expect(g).toMatchObject({ tool: 'go', test: 'go test ./...' });
    expect(names(g)).toEqual(['tests-pass', 'bench', 'test-time']);
    expect(specs(g)[1]!.metric).toMatchObject({
      command: "go test -run '^$' -bench '^BenchmarkFib$' -count 1 ./fib",
      parse: { kind: 'regex', pattern: String.raw`([\d.]+) ns/op` },
    });
    expect(specs(g)[2]!.scope.editable).toEqual(['**']);
  });

  // 0.32: escape-html's benchmark.js ran 32.6 s however fast its code was.
  it('a benchmark that runs for a set time is measured by its throughput, not its time', async () => {
    const bench = async (script: string, devDependencies: Record<string, string>) => {
      const repo = await repoWith({
        'package.json': JSON.stringify({
          scripts: { test: 'node --test', bench: script },
          devDependencies,
        }),
        'src/index.js': 'export const one = 1;\n',
      });
      await mkdir(join(repo, 'node_modules'), { recursive: true });
      return detectGoals(repo);
    };
    for (const [script, deps] of [
      ['node benchmark/index.js', { benchmark: '2.1.4', 'beautify-benchmark': '0.2.4' }],
      ['node bench.mjs', { tinybench: '^2.9.0' }],
      ['node bench.mjs', { mitata: '^1.0.0' }],
      ['vitest bench --run', { vitest: '^4.0.0' }],
    ] as const) {
      const found = await bench(script, deps);
      expect(names(found), script).toEqual(['tests-pass', 'bench-ops', 'test-time']);
      expect(found.candidates[1]).toMatchObject({
        title: 'Make the benchmark faster',
        metric: { unit: 'ops/sec', direction: 'maximize' },
        files: [{ path: '.mypi/research/bench-ops/ops.mjs', content: OPS_SCRIPT }],
      });
      expect(specs(found)[1]!.metric).toMatchObject({
        command: `node .mypi/research/bench-ops/ops.mjs -- npm run bench`,
        direction: 'maximize',
        name: 'bench ops/sec',
      });
      expect(specs(found)[1]!.scope.readOnly).toEqual(expect.arrayContaining(['benchmark/**']));
    }
    // Vitest as the test runner only, and a bench of no known harness: timed as before.
    expect(names(await bench('node bench.mjs', { vitest: '^4.0.0' }))).toContain('bench-time');
    expect(names(await bench('node bench.mjs', {}))).toContain('bench-time');
  });

  it('a Makefile counts when nothing else has tests; an empty repository has no goal', async () => {
    const make = await repoWith({
      Makefile: 'test:\n\t./run-tests.sh\n\nbench:\n\t./bench.sh\n',
      'src/main.c': 'int main(void) { return 0; }\n',
    });
    const m = await detectGoals(make);
    expect(m).toMatchObject({ tool: 'make', test: 'make test' });
    expect(names(m)).toEqual(['tests-pass', 'bench-time', 'test-time']);
    expect(specs(m)[1]!.metric.command).toBe(
      'node .mypi/research/bench-time/time.mjs -- make bench',
    );
    const empty = await repoWith({ 'README.md': '# Nothing here\n' });
    expect(await detectGoals(empty)).toEqual({
      tool: null,
      test: null,
      candidates: [],
      problems: [],
    });
  });
});

describe('the helper scripts', () => {
  const script = async (name: string, content: string) => {
    const path = join(dir.path, 'scripts', name);
    await mkdir(join(dir.path, 'scripts'), { recursive: true });
    await writeFile(path, content);
    return path;
  };
  const node = (path: string, ...args: string[]) =>
    exec(process.execPath, [path, '--', ...args]).then(
      (r) => ({ code: 0, ...r }),
      (e: { code: number; stdout: string; stderr: string }) => e,
    );
  it('the timing script prints the seconds last, and passes a failure’s exit code through', async () => {
    const time = await script('time.mjs', TIME_SCRIPT);
    const ok = await node(time, 'sleep 0.2; echo done');
    expect(ok.code).toBe(0);
    expect(ok.stdout.trim()).toMatch(/^\d+\.\d{3}$/);
    expect(Number(ok.stdout)).toBeGreaterThanOrEqual(0.2);
    // What the command printed goes to stderr, so the number stands alone.
    expect(ok.stderr).toContain('done');
    const failed = await node(time, 'echo broken >&2; exit 3');
    expect(failed.code).toBe(3);
    expect(failed.stdout).toBe('');
    expect(failed.stderr).toContain('broken');
    // Several words are one command again, with their quotes.
    const words = await node(time, process.execPath, '-e', 'process.exit(4)');
    expect(words.code).toBe(4);
    // Only the last 50 lines of a long output are kept.
    const long = await node(time, 'seq 1 500');
    expect(long.stderr.trim().split('\n')).toHaveLength(50);
  });
  it('the count script counts ESLint’s problems and Ruff’s, and says when there is no list', async () => {
    const count = await script('count.mjs', COUNT_SCRIPT);
    const eslint = JSON.stringify([
      { filePath: 'a.js', errorCount: 2, warningCount: 1, messages: [] },
      { filePath: 'b.js', errorCount: 0, warningCount: 0, messages: [] },
    ]);
    expect((await node(count, `echo '${eslint}'; exit 1`)).stdout.trim()).toBe('3');
    expect((await node(count, `echo '[{"code":"F401"},{"code":"E501"}]'`)).stdout.trim()).toBe('2');
    expect((await node(count, 'echo not json')).stdout.trim()).toBe('');
    expect((await node(count, 'exit 2')).code).toBe(2);
  });
  it('the coverage script reads the lines column of a table, or the text summary', async () => {
    const coverage = await script('coverage.mjs', COVERAGE_SCRIPT);
    const table = (...lines: string[]) => `printf '%s\\n' ${lines.map((l) => `'${l}'`).join(' ')}`;
    const istanbul = table(
      'File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s',
      'All files |   81.25 |       50 |     100 |   86.66 |',
    );
    expect((await node(coverage, istanbul)).stdout.trim()).toBe('86.66');
    const nodeTest = table(
      '# file      | line % | branch % | funcs % | uncovered lines',
      '# all files |  92.31 |    75.00 |  100.00 |',
    );
    expect((await node(coverage, nodeTest)).stdout.trim()).toBe('92.31');
    expect((await node(coverage, "echo 'Lines        : 71.5% ( 143/200 )'")).stdout.trim()).toBe(
      '71.5',
    );
    expect((await node(coverage, 'echo nothing')).stdout.trim()).toBe('');
  });
  it('the throughput script prints the geometric mean of ops/sec over the cases', async () => {
    const ops = await script('ops.mjs', OPS_SCRIPT);
    /** Real output (tests/fixtures/bench-runs), printed again by `cat`. */
    const printed = (name: string) =>
      node(ops, 'cat', join(import.meta.dirname, '..', 'fixtures', 'bench-runs', `${name}.txt`));
    const geomean = (...values: number[]) =>
      String(
        Number(
          Math.exp(values.reduce((a, v) => a + Math.log(v), 0) / values.length).toPrecision(6),
        ),
      );
    // escape-html's benchmark.js, in beautify-benchmark's coloured layout.
    const escape = await printed('escape-html');
    expect(escape.code).toBe(0);
    expect(escape.stdout.trim()).toBe(geomean(39_391_887, 12_917_741, 5_521_226));
    expect(escape.stdout.trim()).toBe('14110500');
    expect(escape.stderr).toContain('ops/sec');
    // Vitest 4's bench rows (hz), and tinybench 2's table (ops/sec).
    expect((await printed('vitest-bench')).stdout.trim()).toBe(geomean(6_523_031.31, 1_094_593.79));
    expect((await printed('tinybench')).stdout.trim()).toBe(geomean(6_445_644, 1_111_887));
    // benchmark.js's own line, a case printed twice counted once with its last value, and
    // mitata's time per iteration.
    const lines = (...text: string[]) => `printf '%s\\n' ${text.map((l) => `'${l}'`).join(' ')}`;
    expect(
      (
        await node(
          ops,
          lines(
            'fast x 1,000 ops/sec ±0.50% (90 runs sampled)',
            'slow x 10 ops/sec ±1.20% (12 runs sampled)',
            'fast x 4,000 ops/sec ±0.50% (90 runs sampled)',
          ),
        )
      ).stdout.trim(),
    ).toBe('200');
    expect(
      (
        await node(ops, lines('fib 20     2.00 µs/iter  1.90 µs  …', 'noop       500 ns/iter'))
      ).stdout.trim(),
    ).toBe(geomean(500_000, 2_000_000));
    // No throughput: no number, and a failure that says why, so a stray number in what the
    // benchmark printed is never read; a failure passes its exit code through.
    const none = await node(ops, 'echo 3 tests completed.');
    expect(none.code).toBe(1);
    expect(none.stdout).toBe('');
    expect(none.stderr).toContain('No operations per second were found.');
    expect((await node(ops, 'exit 3')).code).toBe(3);
  });
  it('the cargo bench script reads Criterion’s estimate in nanoseconds', async () => {
    const bench = await script('cargo.mjs', CARGO_BENCH_SCRIPT);
    const line = 'fib 20                  time:   [26.029 µs 26.251 µs 26.505 µs]';
    expect((await node(bench, `echo '${line}'`)).stdout.trim()).toBe('26251');
    expect(
      (
        await node(bench, "echo 'test bench_one ... bench:       1,234 ns/iter (+/- 56)'")
      ).stdout.trim(),
    ).toBe('1234');
  });
});

describe('the report’s one line', () => {
  it('counts the goals and the time, under a second in words (0.32)', () => {
    expect(goalsLine(1, 400, false)).toBe('Found 1 goal in under a second.');
    expect(goalsLine(2, 999, false)).toBe('Found 2 goals in under a second.');
    expect(goalsLine(2, 1000, false)).toBe('Found 2 goals in 1 s.');
    expect(goalsLine(3, 190_000, false)).toBe('Found 3 goals in 3 min 10 s.');
    expect(goalsLine(0, 400, true)).toBe(
      'Found no goal yet: fix the problem below, then try again.',
    );
    expect(goalsLine(0, 400, false)).toBe(
      'Found no goal MyPi can measure here. Describe your goal, or try the sample.',
    );
  });
});

describe('did the tests run and fail, or not start?', () => {
  /** Output a runner printed in a run of a real repository (tests/fixtures/test-runs). */
  const sample = (name: string) =>
    readFileSync(join(import.meta.dirname, '..', 'fixtures', 'test-runs', `${name}.txt`), 'utf8');
  it('runners that crashed before any test: the last error line says why', () => {
    // kleur's uvu on Node 24, cookie's vitest on Node 16, escape-string-regexp's xo on Node 24.
    const cases = {
      kleur: 'SyntaxError: Cannot use import statement outside a module',
      cookie:
        "SyntaxError: The requested module 'node:util' does not provide an export named 'styleText'",
      'escape-string-regexp': 'TypeError: util.isDate is not a function',
    };
    for (const [name, line] of Object.entries(cases)) {
      expect(testsFailed(sample(name)), name).toBe(false);
      expect(lastError(sample(name)), name).toBe(line);
      expect(notStarted(sample(name), 'npm test', 1)).toEqual({
        message: `The tests did not start: ${line}.`,
        fix: 'Run `npm test` yourself to see why, then try again.',
      });
    }
  });
  // 0.32: path-to-regexp's tests passed, then a package's program needed a newer glibc. Vitest's
  // broken pipe came last; the line that says why names GLIBC.
  it('a line that says why wins over a broken pipe and npm’s own lines', () => {
    const output = sample('path-to-regexp');
    expect(testsFailed(output)).toBe(false);
    expect(notStarted(output, 'npm test', 1, '/tmp/mypi-goals/goals-1a2b3c4d')).toEqual({
      message:
        "The tests did not start: node_modules/recheck-linux-x64/recheck: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.34' not found (required by node_modules/recheck-linux-x64/recheck).",
      fix: 'Run `npm test` yourself to see why, then try again.',
    });
    const npm = [
      'npm ERR! code ELIFECYCLE',
      'npm ERR! errno 127',
      'npm ERR! toy@1.0.0 test: `vitest run`',
    ];
    expect(lastError(['sh: 1: vitest: not found', ...npm].join('\n'))).toBe(
      'sh: 1: vitest: not found',
    );
    expect(
      lastError(
        ["Error: Cannot find module 'left-pad'", '    at x (a.js:1:1)', 'Error: write EPIPE'].join(
          '\n',
        ),
      ),
    ).toBe("Error: Cannot find module 'left-pad'");
    // No line that says why: the last line that is not boilerplate.
    expect(
      lastError(['compiling', 'the build stopped', ' ELIFECYCLE  Test failed.'].join('\n')),
    ).toBe('the build stopped');
    // Only the last 40 lines are searched for one.
    const old = [
      'TypeError: an early warning',
      ...Array.from({ length: 40 }, (_, i) => `step ${i}`),
    ];
    expect(lastError(old.join('\n'))).toBe('step 39');
  });
  it('tests that ran and failed, as each runner says it', () => {
    for (const output of [
      'ℹ tests 2\nℹ pass 1\nℹ fail 1', // node:test, Node 24
      '# tests 2\n# pass 1\n# fail 1', // node:test, TAP
      ' Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)', // vitest
      'Test Suites: 1 failed, 1 total\nTests:       1 failed, 1 total', // jest
      '  3 passing (12ms)\n  2 failing', // mocha
      '  1 test failed', // ava
      'FAILED tests/test_a.py::test_one - assert 1 == 2\n==== 1 failed, 4 passed in 0.12s ====', // pytest
      'test result: FAILED. 0 passed; 1 failed; 0 ignored', // cargo
      '--- FAIL: TestOne (0.00s)\nFAIL\texample.com/toy\t0.01s', // go
      'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal',
      '\u001b[31m✖ 1 test failed\u001b[39m',
    ])
      expect(testsFailed(output), output).toBe(true);
    for (const output of [
      ' Test Files  1 failed (1)\n      Tests  no tests', // vitest: a test file would not load
      'Test Suites: 1 failed, 1 total\nTests:       0 total', // jest: the same
      'ℹ tests 0\nℹ pass 0\nℹ fail 0',
      '==== 1 error in 0.10s ====', // pytest: collection failed
      'error: could not compile `toy` (lib test) due to 1 previous error',
      '',
    ])
      expect(testsFailed(output), output).toBe(false);
  });
  it('the line is cut to 160 characters, names no copy, and falls back to the exit code', () => {
    const long = notStarted(`Error: ${'x'.repeat(300)}`, 'npm test', 1);
    expect(long.message).toHaveLength('The tests did not start: '.length + 160 + 1);
    expect(long.message).toMatch(/x…\.$/);
    const copy = '/tmp/mypi-goals/goals-1a2b3c4d';
    expect(notStarted(sample('escape-string-regexp'), 'npm test', 1, copy).message).not.toContain(
      copy,
    );
    expect(
      notStarted(`Error: Cannot find module '${copy}/lib/x.js'`, 'npm test', 1, copy).message,
    ).toBe("The tests did not start: Error: Cannot find module 'lib/x.js'.");
    expect(notStarted('', 'make test', 2).message).toBe(
      'The tests did not start: `make test` exited with code 2.',
    );
    // pytest's error lines, and Rust's.
    expect(lastError('E   ImportError: cannot import name x\n==== 1 error ====')).toBe(
      'ImportError: cannot import name x',
    );
    expect(lastError('error[E0432]: unresolved import `foo`\n   --> src/lib.rs:1:5')).toBe(
      'error[E0432]: unresolved import `foo`',
    );
  });
});

describe('a native package the tests could not load (0.32)', () => {
  /** What `npm test` printed on jshttp/cookie with Node 20.17, trimmed: rolldown's binding. */
  const rolldown = (copy: string) =>
    [
      'Error: Cannot find native binding. npm has a bug related to optional dependencies (https://github.com/npm/cli/issues/4828).',
      `    at ${copy}/node_modules/rolldown/dist/shared/binding-Dh6LYCIB.mjs:509:34`,
      "  cause: Error: Cannot find module '@rolldown/binding-linux-x64-gnu'",
      '  Require stack:',
      `  - ${copy}/node_modules/rolldown/dist/shared/binding-Dh6LYCIB.mjs`,
      '      at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)',
      "    cause: Error: Cannot find module '../rolldown-binding.linux-x64-gnu.node'",
      '    Require stack:',
      `    - ${copy}/node_modules/rolldown/dist/shared/binding-Dh6LYCIB.mjs`,
      '      code: MODULE_NOT_FOUND',
    ].join('\n');
  let n = 0;
  /** A repository whose node_modules holds these packages (name → package.json). */
  const installed = async (packages: Record<string, object>) => {
    const repo = join(dir.path, `native-${++n}`);
    for (const [name, pkg] of Object.entries(packages)) {
      await mkdir(join(repo, 'node_modules', name), { recursive: true });
      await writeFile(
        join(repo, 'node_modules', name, 'package.json'),
        JSON.stringify({ name, ...pkg }),
      );
    }
    return repo;
  };
  const binding = '@rolldown/binding-linux-x64-gnu';
  const wants = { optionalDependencies: { [binding]: '1.1.3' } };

  it('finds the native module: a package built for a system, else a .node file', () => {
    expect(nativeModule(rolldown('/copy'))).toBe(binding);
    expect(nativeModule("Error: Cannot find module '@esbuild/darwin-arm64'")).toBe(
      '@esbuild/darwin-arm64',
    );
    expect(nativeModule("Error: Cannot find module '../build/Release/addon.node'")).toBe(
      'addon.node',
    );
    // Not native: a plain package, or a file of the project.
    expect(nativeModule("Error: Cannot find module 'left-pad'")).toBeNull();
    expect(nativeModule("Error: Cannot find module './linux-x64.js'")).toBeNull();
  });

  it('compares this Node with engines.node as npm reads it', () => {
    const range = '^20.19.0 || >=22.12.0';
    expect(nodeFits('20.17.0', range)).toBe('older');
    expect(nodeFits('20.19.0', range)).toBe('fits');
    expect(nodeFits('21.1.0', range)).toBe('older');
    expect(nodeFits('24.22.0', range)).toBe('fits');
    expect(nodeFits('20.17.0', '>=22')).toBe('older');
    expect(nodeFits('v22.0.0', '>= 22')).toBe('fits');
    expect(nodeFits('18.20.0', '18.x || 20.x')).toBe('fits');
    expect(nodeFits('19.0.0', '18.x || 20.x')).toBe('older');
    expect(nodeFits('24.0.0', '>=18 <23')).toBe('newer');
    expect(nodeFits('16.3.0', '~16.2')).toBe('newer');
    expect(nodeFits('16.2.9', '~16.2')).toBe('fits');
    expect(nodeFits('14.0.0', '14 - 16')).toBe('fits');
    expect(nodeFits('17.0.0', '14 - 16')).toBe('newer');
    expect(nodeFits('20.0.0', '*')).toBe('fits');
    // Not understood: no answer rather than a wrong one.
    expect(nodeFits('20.0.0', 'lts')).toBeNull();
    expect(nodeFits('20', '>=18')).toBeNull();
  });

  it('a Node older than the package wants: install a newer Node', async () => {
    const repo = await installed({
      rolldown: { ...wants, engines: { node: '^20.19.0 || >=22.12.0' } },
    });
    const copy = join(dir.path, 'worktrees', 'goals-1a2b3c4d');
    const said = skippedNative({
      binding,
      output: rolldown(copy),
      repo,
      copy,
      node: '20.17.0',
      runner: 'npm',
    });
    expect(said).toEqual({
      message:
        'npm skipped `@rolldown/binding-linux-x64-gnu`: this Node (20.17.0) is older than `rolldown` needs (^20.19.0 || >=22.12.0).',
      fix: 'Install a newer Node, then run `npm install` again.',
    });
    // The package that wants it, found by the require stack when none lists it.
    const stacked = await installed({ rolldown: { engines: { node: '>=22' } } });
    expect(
      skippedNative({
        binding,
        output: rolldown(copy),
        repo: stacked,
        copy,
        node: '20.17.0',
        runner: 'pnpm',
      }).message,
    ).toBe(
      'pnpm skipped `@rolldown/binding-linux-x64-gnu`: this Node (20.17.0) is older than `rolldown` needs (>=22).',
    );
  });

  it('a Node that fits, or a range that is unknown, says what else to do', async () => {
    const repo = await installed({ rolldown: { ...wants, engines: { node: '>=20' } } });
    expect(
      skippedNative({ binding, output: rolldown('/c'), repo, node: '20.17.0', runner: 'npm' }),
    ).toEqual({
      message:
        'npm did not install `@rolldown/binding-linux-x64-gnu`, the native part of `rolldown`.',
      fix: 'Remove `node_modules` and the lockfile, then run `npm install` again.',
    });
    const unknown = {
      message:
        'npm skipped the native package `@rolldown/binding-linux-x64-gnu`, often because this Node is too old.',
      fix: 'Update Node, then run `npm install` again.',
    };
    // No engines field, no package that wants it, or no Node version to compare.
    const bare = await installed({ rolldown: wants });
    expect(
      skippedNative({
        binding,
        output: rolldown('/c'),
        repo: bare,
        node: '20.17.0',
        runner: 'npm',
      }),
    ).toEqual(unknown);
    const empty = await installed({});
    expect(
      skippedNative({
        binding,
        output: rolldown('/c'),
        repo: empty,
        node: '20.17.0',
        runner: 'npm',
      }),
    ).toEqual(unknown);
    expect(
      skippedNative({ binding, output: rolldown('/c'), repo, node: null, runner: 'npm' }),
    ).toEqual(unknown);
  });
});

describe('the sample', () => {
  it('is a repository whose tests pass and whose bench prints a number; made again, it is reused', async () => {
    const sample = join(dir.path, 'mypi-sample');
    expect(await createSample(sample)).toEqual({ dir: sample, created: true });
    const tests = await exec(process.execPath, ['--test'], { cwd: sample });
    expect(tests.stdout).toMatch(/pass 6/);
    const bench = await exec(process.execPath, ['bench.mjs'], { cwd: sample });
    expect(Number(bench.stdout.trim())).toBeGreaterThan(0);
    const log = await exec('git', ['log', '--format=%an %s'], { cwd: sample });
    expect(log.stdout.trim()).toBe("MyPi MyPi's sample project");
    const spec = parseSpec(SAMPLE_FILES['.mypi/research/speed.md']!, 'speed.md');
    expect(spec).toMatchObject({
      kind: 'optimize',
      metric: { command: 'node bench.mjs', direction: 'minimize' },
      check: 'node --test',
      scope: { editable: ['src/**'] },
    });
    expect(spec.scope.readOnly).toEqual(expect.arrayContaining(['test/**', 'bench.mjs']));
    expect(await createSample(sample)).toEqual({ dir: sample, created: false });
    // A folder of someone else's is never written over.
    const other = join(dir.path, 'other');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'mine.txt'), 'keep\n');
    await expect(createSample(other)).rejects.toThrow("already exists and is not MyPi's sample");
  }, 30_000);
});
