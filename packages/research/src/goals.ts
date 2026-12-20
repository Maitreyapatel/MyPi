import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { goalValue, type GoalProgressView } from '@mypi/shared';
import { git, removeWorktree } from './git.js';
import {
  CARGO_BENCH_SCRIPT,
  COUNT_SCRIPT,
  COVERAGE_SCRIPT,
  NO_OPS,
  OPS_SCRIPT,
  PYTEST_BENCH_SCRIPT,
  TIME_SCRIPT,
} from './goal-scripts.js';
import { copySupport, freshWorktree } from './lanes.js';
import { measure } from './metric.js';
import { nativeModule, skippedNative } from './native.js';
import { classifyFailure, nodeRunner, runScript, type NodeRunner } from './preflight.js';
import { calibrate, mean } from './rigor.js';
import { runIsolated, sandboxEnv, withOwnNode, type SandboxConfig } from './sandbox.js';
import { globMatcher, parseSpec, type Spec } from './spec.js';

/**
 * The goal finder (0.32, STEP6 R2 and R3): goals MyPi can measure in a repository, read from its
 * own tooling (Node, Python, Rust, Go, a Makefile) with no model. Each is a ready spec and its
 * helper files. `findGoals` measures each in a fresh copy and keeps the healthy ones.
 */
export interface GoalFile {
  path: string;
  content: string;
}
export interface GoalCandidate {
  /** The spec's name: `.mypi/research/NAME.md`. */
  name: string;
  kind: 'optimize' | 'build';
  /** A short goal: "Make the tests faster". */
  title: string;
  /** One line on why it is worth doing. */
  why: string;
  metric: { unit: string; direction: 'minimize' | 'maximize' };
  /** The full spec. */
  text: string;
  /** Helper files under `.mypi/research/NAME/`. */
  files: GoalFile[];
}
export interface GoalProblem {
  message: string;
  fix: string;
}
export type GoalTool = 'node' | 'python' | 'rust' | 'go' | 'make';
export interface Detected {
  /** What the repository was read as, or null when no detector knows it. */
  tool: GoalTool | null;
  /** The command that runs its tests: every goal's check. Null when it has none. */
  test: string | null;
  /** In order of preference. The Build ("Make the tests pass") is first: it counts only when the tests fail. */
  candidates: GoalCandidate[];
  /** Why it cannot be measured as it is, each with a fix. */
  problems: GoalProblem[];
  /**
   * For a goal MyPi measures in a way of its own (lint as JSON, coverage through c8), by the
   * goal's name: the repository's own script for that check, as a person types it (`pnpm lint`),
   * or null when it has none (0.33). A goal that is not here is measured by a command a person
   * would type.
   */
  own?: Record<string, string | null>;
}
export interface FoundGoal extends Omit<GoalCandidate, 'metric'> {
  /** The mean of the measured runs (a Build: 0, it fails now). */
  value: number;
  /** The noise between identical runs. */
  sd: number;
  /** Seconds per measure. */
  seconds: number;
  runs: number[];
  unit: string;
  direction: 'minimize' | 'maximize';
}
export interface GoalReport {
  repo: string;
  /** At most three, best first, each with a spec whose timeouts suit the measured time. */
  goals: FoundGoal[];
  dropped: { title: string; reason: string }[];
  problems: GoalProblem[];
  /** One sentence: "Found 2 goals in 3 min 10 s." */
  line: string;
  ms: number;
  /** Still measuring this goal (0.32): see `GoalFinder`. */
  measuring?: GoalProgress;
  job?: string;
  measuredAt?: number;
  reused?: boolean;
}
/** The goal measured now (0.32): its title, and its place among them. */
export type GoalProgress = GoalProgressView;

/** Files and folders that hold tests: read-only for every goal but coverage (STEP6). */
export const TEST_GLOBS = [
  'test/**',
  'tests/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/*_test.*',
  '**/test_*.py',
  '**/__tests__/**',
  'spec/**',
];
/** Settings that decide which tests run and what counts: read-only too. */
const SETTINGS: Record<GoalTool, string[]> = {
  node: ['package.json', '*.config.*', '.*rc', '.*rc.*'],
  python: [
    'pyproject.toml',
    'setup.cfg',
    'setup.py',
    'tox.ini',
    'pytest.ini',
    'noxfile.py',
    '**/conftest.py',
    'ruff.toml',
    '.ruff.toml',
    '.coveragerc',
  ],
  rust: ['Cargo.toml', 'Cargo.lock'],
  go: ['go.mod', 'go.sum'],
  make: ['Makefile', 'makefile', 'GNUmakefile'],
};
/** A benchmark's own code: read-only, so it cannot be made to do less. */
const BENCH_GLOBS = [
  'bench/**',
  'benches/**',
  'benchmark/**',
  'benchmarks/**',
  'bench.*',
  'benchmark.*',
  '**/*.bench.*',
];
const BUDGET = 'experiments: 10   hours: 0.5   agents: 2   plateau: 6';
/** Longest one measure may take before a goal is dropped. */
const RUN_CAP_MS = 2 * 60_000;
/** Longest the first test run may take. */
const TEST_CAP_MS = 4 * 60_000;
const TIME_UNITS = new Set(['s', 'ms', 'ns']);

/** One goal before it is written out: what it measures, what may change, what to try. */
interface Plan {
  name: string;
  kind: 'optimize' | 'build';
  title: string;
  why: (value: string | null) => string;
  unit: string;
  direction: 'minimize' | 'maximize';
  /** The metric's command (a Build's acceptance command). */
  command: string;
  /** The test command: the check of every goal but the Build. */
  check: string;
  parse: string;
  metricName: string;
  goal: string;
  editable: string[];
  readOnly: string[];
  path: string[];
  ideas: string[];
  files: GoalFile[];
  /** Why it is left out when its helper script finds no number in what the command printed. */
  unreadable?: string;
  /**
   * A lint goal's command that fails on any problem (0.32). When lint is already clean, every
   * other goal's check runs it after the tests, so a kept change cannot add a lint problem.
   */
  gate?: string;
  /**
   * Set when `command` is MyPi's own way to measure: the repository's own script for the same
   * check, or null when it has none (`Detected.own`).
   */
  own?: string | null;
}
interface Found {
  tool: GoalTool;
  test: string | null;
  plans: Plan[];
  problems: GoalProblem[];
}

const read = (repo: string, name: string) => {
  try {
    return readFileSync(join(repo, name), 'utf8');
  } catch {
    return '';
  }
};
const has = (repo: string, name: string) => existsSync(join(repo, name));
const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
/** A folder git ignores by a plain line in the top .gitignore (`lib`, `/lib/`): built output. */
const ignored = (repo: string, dir: string) =>
  read(repo, '.gitignore')
    .split('\n')
    .some((line) => line.trim().replace(/^\//, '').replace(/\/$/, '') === dir);
/** Folders that hold the code: `src`, `lib`, a Python package; else everything (tests stay read-only). */
function sourceGlobs(repo: string, tool: GoalTool): string[] {
  const usable = (dir: string) =>
    isDir(join(repo, dir)) && !ignored(repo, dir) && readdirSync(join(repo, dir)).length > 0;
  if (tool === 'go') return ['**'];
  if (tool === 'rust')
    return /^\[workspace\]/m.test(read(repo, 'Cargo.toml')) ? ['**'] : ['src/**'];
  const found = ['src', 'lib'].filter(usable);
  if (tool === 'python' && !found.includes('src'))
    for (const entry of readdirSync(repo, { withFileTypes: true }))
      if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        !/^(tests?|docs?|examples?|bench(mark)?s?|scripts?|build|dist)$/.test(entry.name) &&
        has(repo, join(entry.name, '__init__.py')) &&
        !ignored(repo, entry.name)
      )
        found.push(entry.name);
  return found.length ? found.map((dir) => `${dir}/**`) : ['**'];
}
const quoteWord = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
/** A goal measured through one of MyPi's helper scripts, which `node` runs. */
const helped = (plan: Plan) => plan.command.startsWith('node .mypi/research/');
/**
 * `node --version`'s answer when that Node is too old for the helper scripts (modules with
 * top-level await: before 14.8), else null.
 */
export function tooOldForHelpers(version: string): string | null {
  return olderThan(version, 14, 8);
}
/**
 * `node --version`'s answer when that Node is older than 18, which most test runners need now
 * (`node --test` among them), else null (0.32.1).
 */
export function tooOldForTests(version: string): string | null {
  return olderThan(version, 18, 0);
}
function olderThan(version: string, major: number, minor: number): string | null {
  const said = /^v?(\d+)\.(\d+)\.\d+/.exec(version.trim());
  if (!said) return null;
  const [has, hasMinor] = [Number(said[1]), Number(said[2])];
  return has < major || (has === major && hasMinor < minor)
    ? `v${said[0].replace(/^v/, '')}`
    : null;
}
/** `node .mypi/research/NAME/SCRIPT -- COMMAND`: one of the helper scripts around a command. */
const wrap = (name: string, script: string, command: string) =>
  `node .mypi/research/${name}/${script} -- ${command}`;
const file = (name: string, script: string, content: string): GoalFile => ({
  path: `.mypi/research/${name}/${script}`,
  content,
});

/** What the goals of one kind share, given the test command and the tool. */
interface Base {
  tool: GoalTool;
  test: string;
  source: string[];
  path: string[];
}
const testsReadOnly = (b: Base, name: string, extra: string[] = []) => [
  ...TEST_GLOBS,
  ...SETTINGS[b.tool],
  ...extra,
  `.mypi/research/${name}/**`,
];
function buildPlan(b: Base): Plan {
  return {
    name: 'tests-pass',
    kind: 'build',
    title: 'Make the tests pass',
    why: () =>
      `\`${b.test}\` fails on the unchanged code, and every other goal needs passing tests.`,
    unit: '',
    direction: 'maximize',
    command: b.test,
    check: b.test,
    parse: 'exit-code',
    metricName: 'passes',
    goal: `Make the tests pass: \`${b.test}\` fails now. Change the code, not the tests: they are read-only.`,
    editable: b.source,
    readOnly: testsReadOnly(b, 'tests-pass'),
    path: b.path,
    ideas: [
      'Read the first failing test and its error before changing code.',
      'Fix the cause in the code, one failure at a time.',
      'The tests are read-only: they say what must work.',
    ],
    files: [],
  };
}
function testTimePlan(b: Base): Plan {
  const name = 'test-time';
  return {
    name,
    kind: 'optimize',
    title: 'Make the tests faster',
    why: (v) =>
      v
        ? `Your tests take about ${v}; faster tests mean faster work.`
        : 'Faster tests mean faster work.',
    unit: 's',
    direction: 'minimize',
    command: wrap(name, 'time.mjs', b.test),
    check: b.test,
    parse: 'last-number',
    metricName: 'test seconds',
    goal: `Make the tests faster: lower the time \`${b.test}\` takes. Every test must still pass, and the tests and their settings are read-only.`,
    editable: b.source,
    readOnly: testsReadOnly(b, name),
    path: b.path,
    ideas: [
      'Find the slowest tests first, then speed up the code they wait on.',
      'Look for needless waits, sleeps, retries and repeated setup in the code under test.',
      'Do not skip or weaken tests: they are read-only, and the check runs them all.',
    ],
    files: [file(name, 'time.mjs', TIME_SCRIPT)],
  };
}
/** The time of the repository's own benchmark command, when its output has no known shape. */
function benchTimePlan(b: Base, bench: string): Plan {
  const name = 'bench-time';
  return {
    ...benchCommon(b, name, bench),
    why: (v) =>
      v
        ? `\`${bench}\` takes about ${v}; it is the speed your repository already measures.`
        : 'It is the speed your repository already measures.',
    unit: 's',
    command: wrap(name, 'time.mjs', bench),
    parse: 'last-number',
    metricName: 'bench seconds',
    files: [file(name, 'time.mjs', TIME_SCRIPT)],
  };
}
/**
 * Benchmark harnesses that run each case for a set time (0.32): the total time stays the same
 * however fast the code is, so the throughput they print is the speed to raise.
 */
const FIXED_TIME = ['benchmark', 'tinybench', 'mitata'];
/** The operations per second the repository's own benchmark prints, over its cases. */
function benchOpsPlan(b: Base, bench: string): Plan {
  const name = 'bench-ops';
  return {
    ...benchCommon(b, name, bench),
    why: (v) =>
      v
        ? `\`${bench}\` measures about ${v}; it is the speed your repository already measures.`
        : 'It is the speed your repository already measures.',
    unit: 'ops/sec',
    direction: 'maximize',
    command: wrap(name, 'ops.mjs', bench),
    parse: 'last-number',
    metricName: 'bench ops/sec',
    files: [file(name, 'ops.mjs', OPS_SCRIPT)],
    unreadable: 'Its benchmark runs for a set time, so its total time cannot show a gain.',
  };
}
function benchCommon(b: Base, name: string, bench: string) {
  return {
    name,
    kind: 'optimize' as const,
    check: b.test,
    title: 'Make the benchmark faster',
    direction: 'minimize' as const,
    goal: `Make the code faster, as \`${bench}\` measures it. The tests must still pass, and the benchmark and the tests are read-only.`,
    editable: b.source,
    readOnly: testsReadOnly(b, name, BENCH_GLOBS),
    path: b.path,
    ideas: [
      'Profile what the benchmark runs, and start with the hottest function.',
      'A better algorithm or data structure usually beats small tweaks.',
      'Keep the results the same: the tests check them.',
    ],
  };
}
function coveragePlan(b: Base, command: string, parse: string, files: GoalFile[]): Plan {
  return {
    name: 'coverage',
    kind: 'optimize',
    title: 'Raise test coverage',
    why: (v) =>
      v
        ? `Your tests run about ${v} of the lines; new tests catch more bugs.`
        : 'New tests catch more bugs.',
    unit: '%',
    direction: 'maximize',
    command,
    check: b.test,
    parse,
    metricName: 'coverage percent',
    // Coverage rises by adding tests: the tests are what changes, and the code stays as it is.
    goal: 'Raise the share of lines the tests run, by adding tests. Only test files may change, and every test must pass.',
    editable: TEST_GLOBS,
    readOnly: [...SETTINGS[b.tool], '.mypi/research/coverage/**'],
    path: b.path,
    ideas: [
      'Start with the files the tests barely touch.',
      'Test behaviour through the public functions, with real inputs and edge cases.',
      'Each new test must pass and check something real.',
    ],
    files,
  };
}
function lintPlan(
  b: Base,
  linter: string,
  command: string,
  gate: string,
  own: string | null,
): Plan {
  const name = 'lint';
  return {
    gate,
    own,
    name,
    kind: 'optimize',
    title: 'Fix lint problems',
    why: (v) =>
      v
        ? `${linter} reports ${v}; fewer problems mean cleaner code.`
        : 'Fewer problems mean cleaner code.',
    unit: 'problems',
    direction: 'minimize',
    command: wrap(name, 'count.mjs', command),
    check: b.test,
    parse: 'last-number',
    metricName: 'lint problems',
    goal: `Fix the problems ${linter} reports, without silencing them: comments that turn rules off are ignored. Every test must still pass.`,
    editable: b.source,
    readOnly: testsReadOnly(b, name),
    path: b.path,
    ideas: [
      'Fix one rule at a time, starting with the most common.',
      'Change the code, not the lint settings: they are read-only.',
      'Keep what the code does the same: the tests check it.',
    ],
    files: [file(name, 'count.mjs', COUNT_SCRIPT)],
  };
}

type Pkg = {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  eslintConfig?: unknown;
};
/** The placeholder `npm init` writes: no tests at all. */
const PLACEHOLDER = /no test specified/;
const ESLINT_CONFIGS = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
];
function node(repo: string): Found | null {
  if (!has(repo, 'package.json')) return null;
  let pkg: Pkg = {};
  try {
    pkg = JSON.parse(read(repo, 'package.json')) as Pkg;
  } catch {
    // An unreadable package.json: no scripts.
  }
  const scripts = pkg.scripts ?? {};
  const real = (name: string) =>
    typeof scripts[name] === 'string' &&
    (scripts[name] as string).trim() !== '' &&
    !PLACEHOLDER.test(scripts[name] as string);
  const runner = nodeRunner(repo);
  const test = real('test') ? runScript(runner, 'test') : null;
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  // Packages not installed: install them, with the package manager first when it is missing.
  const problems: GoalProblem[] =
    test && Object.keys(deps).length && !isDir(join(repo, 'node_modules'))
      ? [
          runner !== 'npm' && !onPath(runner)
            ? {
                message: needs(runner),
                fix: `${GET_RUNNER[runner]}, then install its packages: \`${runner} install\`.`,
              }
            : { message: 'Its packages are not installed.', fix: installFix(runner) },
        ]
      : [];
  if (!test) return { tool: 'node', test, plans: [], problems: [] };
  const b: Base = { tool: 'node', test, source: sourceGlobs(repo, 'node'), path: [] };
  const plans = [buildPlan(b)];
  const bench = ['bench', 'benchmark'].find(real);
  // A harness that runs for a set time: its throughput, not its time (0.32).
  if (bench)
    plans.push(
      FIXED_TIME.some((name) => name in deps) ||
        ('vitest' in deps && /\bvitest\s+bench\b/.test(scripts[bench] as string))
        ? benchOpsPlan(b, runScript(runner, bench))
        : benchTimePlan(b, runScript(runner, bench)),
    );
  plans.push(testTimePlan(b));
  const coverage = ['coverage', 'test:coverage'].find(real);
  // No coverage script, but nyc or c8 installed (0.32): it runs the tests with a text table,
  // which the coverage script reads as it reads a script's. Tests that already run it print one.
  const istanbul = ['nyc', 'c8'].find((name) => name in deps);
  const covered = /\b(?:nyc|c8)\b/.test(scripts.test as string);
  const measured = coverage
    ? runScript(runner, coverage)
    : istanbul
      ? covered
        ? test
        : `node_modules/.bin/${istanbul} --reporter=text ${test}`
      : null;
  if (measured)
    plans.push({
      ...coveragePlan(b, wrap('coverage', 'coverage.mjs', measured), 'last-number', [
        file('coverage', 'coverage.mjs', COVERAGE_SCRIPT),
      ]),
      // Through nyc or c8 by MyPi's own line: the repository has no command for it.
      ...(coverage || covered ? {} : { own: null }),
    });
  if ('eslint' in deps && (ESLINT_CONFIGS.some((f) => has(repo, f)) || pkg.eslintConfig))
    plans.push(
      lintPlan(
        b,
        'ESLint',
        // MyPi's own helper scripts under .mypi/ are not the repository's code (ESLint 9 lints
        // dot folders), so neither the count nor the check sees them.
        'node_modules/.bin/eslint --no-inline-config --ignore-pattern .mypi/ --format json .',
        // A warning counts as a problem, as the count script counts it.
        'node_modules/.bin/eslint --no-inline-config --ignore-pattern .mypi/ --max-warnings 0 .',
        real('lint') ? runScript(runner, 'lint') : null,
      ),
    );
  return { tool: 'node', test, plans, problems };
}
const installFix = (runner: NodeRunner) => `Install its packages first: \`${runner} install\`.`;
/** How to get the package manager a lockfile names (0.32). */
const GET_RUNNER: Record<Exclude<NodeRunner, 'npm'>, string> = {
  pnpm: 'Install pnpm with `corepack enable`, or `npm install -g pnpm`',
  yarn: 'Install yarn with `corepack enable`',
  bun: 'Install bun (see bun.sh)',
};
const needs = (tool: string) => `The tests need \`${tool}\`, which MyPi could not find.`;
/** A program file that can be started. */
const runnable = (file: string) => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
/** A program on the PATH a run gets. */
const onPath = (name: string) =>
  withOwnNode(process.env.PATH)
    .split(':')
    .some((dir) => runnable(join(dir || '.', name)));
/**
 * Whether a module imports with the project's Python, as a run starts it: the `python3` of its
 * .venv, else the one on the PATH a run gets (0.32).
 */
async function imports(repo: string, module: string, venv: boolean): Promise<boolean> {
  const env = sandboxEnv(process.env.HOME ?? homedir());
  if (venv) env.PATH = `${join(repo, '.venv', 'bin')}:${env.PATH}`;
  return promisify(execFile)('python3', ['-c', `import ${module}`], {
    cwd: repo,
    env,
    timeout: 20_000,
  }).then(
    () => true,
    () => false,
  );
}

async function python(repo: string): Promise<Found | null> {
  const pyproject = read(repo, 'pyproject.toml');
  const text = [
    pyproject,
    read(repo, 'setup.cfg'),
    read(repo, 'tox.ini'),
    read(repo, 'setup.py'),
    ...readdirSync(repo)
      .filter((f) => /^(dev-)?requirements[\w.-]*\.(txt|in)$/.test(f))
      .map((f) => read(repo, f)),
  ].join('\n');
  const any =
    pyproject ||
    has(repo, 'setup.py') ||
    has(repo, 'setup.cfg') ||
    has(repo, 'requirements.txt') ||
    has(repo, 'pytest.ini');
  if (!any) return null;
  const pytest = has(repo, 'pytest.ini') || has(repo, 'conftest.py') || /\bpytest\b/.test(text);
  if (!pytest) return { tool: 'python', test: null, plans: [], problems: [] };
  // A virtual environment is not copied into the run's copies: its folder is named in full.
  const venv = isDir(join(repo, '.venv', 'bin'));
  // The copy's own code is imported first: an editable install (`pip install -e .`, `uv sync`)
  // points at the checkout, which a run cannot see. `python3 -m` puts the copy on the path, and
  // PYTHONPATH its `src` folder.
  const src =
    isDir(join(repo, 'src')) &&
    readdirSync(join(repo, 'src')).some(
      (name) => name.endsWith('.py') || has(repo, join('src', name, '__init__.py')),
    );
  const run = `${src ? 'PYTHONPATH=src ' : ''}python3 -m pytest`;
  const b: Base = {
    tool: 'python',
    test: run,
    source: sourceGlobs(repo, 'python'),
    path: venv ? [resolve(repo, '.venv', 'bin')] : [],
  };
  const plans = [buildPlan(b)];
  if (/\bpytest-benchmark\b/.test(text))
    plans.push({
      ...benchCommon(b, 'bench', `${run} --benchmark-only`),
      why: (v) =>
        v
          ? `Your first benchmark takes about ${v} per call; it is the speed your repository already measures.`
          : 'It is the speed your repository already measures.',
      unit: 'ms',
      command: wrap('bench', 'bench.mjs', `${run} --benchmark-only`),
      parse: 'last-number',
      metricName: 'bench ms',
      files: [file('bench', 'bench.mjs', PYTEST_BENCH_SCRIPT)],
    });
  plans.push(testTimePlan(b));
  // Coverage and Ruff only when installed: proposed without them, each would fail to measure.
  if (/\bpytest-cov\b/.test(text) && (await imports(repo, 'pytest_cov', venv)))
    plans.push(
      coveragePlan(
        b,
        `${run} --cov --cov-report=term`,
        String.raw`regex:TOTAL\s.*?(\d+(?:\.\d+)?)%`,
        [],
      ),
    );
  const ruff =
    /^\[tool\.ruff/m.test(pyproject) || has(repo, 'ruff.toml') || has(repo, '.ruff.toml');
  if (ruff && (onPath('ruff') || (venv && runnable(join(repo, '.venv', 'bin', 'ruff')))))
    plans.push(
      lintPlan(
        b,
        'Ruff',
        'ruff check --ignore-noqa --extend-exclude .mypi --output-format json .',
        'ruff check --ignore-noqa --extend-exclude .mypi .',
        null,
      ),
    );
  return { tool: 'python', test: run, plans, problems: [] };
}

function rust(repo: string): Found | null {
  if (!has(repo, 'Cargo.toml')) return null;
  const b: Base = { tool: 'rust', test: 'cargo test', source: sourceGlobs(repo, 'rust'), path: [] };
  const plans = [buildPlan(b)];
  if (isDir(join(repo, 'benches'))) {
    // Criterion measures for a fixed time: shorter runs keep a measure under two minutes. Only the
    // bench targets get its options: the library's own test harness refuses them.
    const bench = /\bcriterion\b/.test(read(repo, 'Cargo.toml'))
      ? "cargo bench --bench '*' -- --warm-up-time 1 --measurement-time 3"
      : 'cargo bench';
    plans.push({
      ...benchCommon(b, 'bench', 'cargo bench'),
      why: (v) =>
        v
          ? `Your first benchmark takes about ${v}; it is the speed your repository already measures.`
          : 'It is the speed your repository already measures.',
      unit: 'ns',
      command: wrap('bench', 'bench.mjs', bench),
      parse: 'last-number',
      metricName: 'bench ns',
      files: [file('bench', 'bench.mjs', CARGO_BENCH_SCRIPT)],
    });
  }
  plans.push(testTimePlan(b));
  return { tool: 'rust', test: b.test, plans, problems: [] };
}

/** The first `func BenchmarkX(b *testing.B)` in a `_test.go` file, and its folder. */
function goBenchmark(repo: string): { name: string; dir: string } | null {
  const queue = [repo];
  let seen = 0;
  while (queue.length && seen < 3000) {
    const dir = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen++;
      if (entry.name.startsWith('.') || ['vendor', 'testdata', 'node_modules'].includes(entry.name))
        continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) queue.push(path);
      else if (entry.name.endsWith('_test.go')) {
        const match = /^func (Benchmark\w*)\(\w+ \*testing\.B\)/m.exec(read(dir, entry.name));
        if (match) return { name: match[1]!, dir: relative(repo, dir) };
      }
    }
  }
  return null;
}
function go(repo: string): Found | null {
  if (!has(repo, 'go.mod')) return null;
  const b: Base = { tool: 'go', test: 'go test ./...', source: ['**'], path: [] };
  const plans = [buildPlan(b)];
  const bench = goBenchmark(repo);
  if (bench) {
    const command = `go test -run '^$' -bench ${quoteWord(`^${bench.name}$`)} -count 1 ${bench.dir ? `./${bench.dir}` : '.'}`;
    plans.push({
      ...benchCommon(b, 'bench', command),
      why: (v) =>
        v
          ? `\`${bench.name}\` takes about ${v}; it is the speed your repository already measures.`
          : 'It is the speed your repository already measures.',
      unit: 'ns',
      command,
      parse: String.raw`regex:([\d.]+) ns/op`,
      metricName: 'bench ns',
      files: [],
    });
  }
  plans.push(testTimePlan(b));
  return { tool: 'go', test: b.test, plans, problems: [] };
}

function make(repo: string): Found | null {
  const makefile = ['Makefile', 'makefile', 'GNUmakefile']
    .map((f) => read(repo, f))
    .filter(Boolean)
    .join('\n');
  if (!makefile) return null;
  const target = (name: string) => new RegExp(`^${name}\\s*:`, 'm').test(makefile);
  if (!target('test')) return { tool: 'make', test: null, plans: [], problems: [] };
  const b: Base = { tool: 'make', test: 'make test', source: sourceGlobs(repo, 'make'), path: [] };
  const plans = [buildPlan(b)];
  const bench = ['bench', 'benchmark'].find(target);
  if (bench) plans.push(benchTimePlan(b, `make ${bench}`));
  plans.push(testTimePlan(b));
  return { tool: 'make', test: b.test, plans, problems: [] };
}

/** Read the repository's tooling: the first detector with a test command wins. */
async function detect(repo: string): Promise<Found | null> {
  const found = (await Promise.all([node, python, rust, go].map((d) => d(repo)))).filter(
    (f): f is Found => f !== null,
  );
  const tested = found.find((f) => f.test !== null);
  if (tested) return tested;
  // A Makefile counts when nothing above has tests.
  return make(repo) ?? found[0] ?? null;
}

/** A plan as a spec. Timeouts in minutes: the defaults until the goal is measured. */
function specText(p: Plan, timeouts = { metric: 5, experiment: 15 }): string {
  const lines = ['# Goal', p.goal, ''];
  if (p.kind === 'build')
    lines.push('# Acceptance', `command: ${p.command}`, `parse: ${p.parse}`, '');
  else
    lines.push(
      '# Metric',
      `command: ${p.command}`,
      `parse: ${p.parse}`,
      `direction: ${p.direction}`,
      `name: ${p.metricName}`,
      '',
      '# Check',
      `command: ${p.check}`,
      '',
    );
  lines.push(
    '# Scope',
    `editable: ${p.editable.join(', ')}`,
    `read-only: ${p.readOnly.join(', ')}`,
    ...(p.path.length ? [`path: ${p.path.join(', ')}`] : []),
    'network: on',
    '',
    '# Budget',
    BUDGET,
    `experiment timeout: ${timeouts.experiment}m   metric timeout: ${timeouts.metric}m`,
    '',
    '# Ideas',
    ...p.ideas.map((idea) => `- ${idea}`),
    '',
  );
  return lines.join('\n');
}
/** What a goal's spec says when lint is already clean (0.32). */
export const LINT_CLEAN = 'Lint must stay clean.';
/**
 * The plan with lint in its check, after the tests (0.32): a change that adds a lint problem is
 * not kept. Its goal says so.
 */
const withLint = (p: Plan, gate: string): Plan => ({
  ...p,
  check: `${p.check} && ${gate}`,
  goal: `${p.goal} ${LINT_CLEAN}`,
});
function candidate(p: Plan): GoalCandidate {
  return {
    name: p.name,
    kind: p.kind,
    title: p.title,
    why: p.why(null),
    metric: { unit: p.unit, direction: p.direction },
    text: specText(p),
    files: p.files,
  };
}
async function plansOf(repo: string): Promise<{ found: Found | null; plans: Plan[] }> {
  const found = await detect(repo);
  return { found, plans: found?.plans ?? [] };
}

/**
 * Goals this repository's own tooling can measure, read from its files. The one command it runs
 * asks the project's Python whether pytest-cov is installed.
 */
export async function detectGoals(repo: string): Promise<Detected> {
  const { found, plans } = await plansOf(repo);
  const own = plans.flatMap((p) => (p.own === undefined ? [] : [[p.name, p.own] as const]));
  return {
    tool: found?.tool ?? null,
    test: found?.test ?? null,
    candidates: plans.map(candidate),
    problems: found?.problems ?? [],
    ...(own.length ? { own: Object.fromEntries(own) } : {}),
  };
}

const took = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
};
/** The report's one sentence: "Found 2 goals in 3 min 10 s.", or what to do when none was found. */
export function goalsLine(n: number, ms: number, problems: boolean): string {
  // "in 0 s" read oddly (0.32).
  if (n) return `Found ${n} goal${n > 1 ? 's' : ''} in ${ms < 1000 ? 'under a second' : took(ms)}.`;
  return problems
    ? 'Found no goal yet: fix the problem below, then try again.'
    : 'Found no goal MyPi can measure here. Describe your goal, or try the sample.';
}
// A value with its unit ("12.3 s", "71%"): shared with the page and `mypi try` since 0.32.
export { goalValue };
/** Minutes a metric run may take: three times the slowest seen, at least two. */
const metricMinutes = (slowestMs: number) => Math.max(2, Math.ceil((3 * slowestMs) / 60_000));
const withTimeouts = (p: Plan, slowestMs: number) => {
  const metric = metricMinutes(slowestMs);
  return specText(p, { metric, experiment: Math.max(10, 2 * metric + 5) });
};

/** Text without terminal colours. */
const plain = (text: string) =>
  text.replace(new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*[A-Za-z]`, 'g'), '');
/** Lines that show tests that ran and failed, as common runners print them. */
const FAILED_TESTS = [
  // "2 failing" (mocha), "Tests  1 failed" (vitest, jest), "1 test failed" (ava), "1 failed" (pytest)
  /\b[1-9]\d* (?:tests? )?(?:failed|failing)\b/,
  /AssertionError/,
  /^FAILED /, // pytest's summary
  /^test result: FAILED/, // cargo
  /^--- FAIL/, // go
  /^[#ℹ] fail [1-9]/, // node:test
];
/**
 * Whether a failed test run shows tests that ran and failed (0.32). Only then is "Make the tests
 * pass" worth a run: a runner that crashes before any test is a problem to fix first.
 */
export function testsFailed(output: string): boolean {
  return plain(output)
    .split('\n')
    .map((line) => line.trim())
    .some(
      (line) =>
        // A test file that would not load counts as a failed file, not a failed test.
        !/^Test (?:Files|Suites)\b/.test(line) && FAILED_TESTS.some((re) => re.test(line)),
    );
}
/**
 * Lines that are not the error itself: stack frames, npm's and Node's own lines, and a broken
 * pipe, which only says that another process stopped first.
 */
const NOISE =
  /^(?:at |❯ |npm (?:notice|error|ERR!|warn)|Node\.js v\d|Serialized Error:)|\bELIFECYCLE\b|\bEPIPE\b/;
/** Lines that say why: an error by its class, a library too new for the system, something missing. */
const CAUSES = [
  /(?:^|\s)(?:[\w$]+\.)*(?:[A-Z]\w*)?(?:Error|Exception)(?: \[\w+\])?:\s*\S/,
  /^(?:error|fatal)(?:\[\w+\])?:/i, // Rust, cargo, git
  /GLIBC/,
  /not found|Cannot find module|No such file/,
];
/**
 * The last line of the last 40 that says why (0.32): it names an error or says something is
 * missing. Else the last line that is not a stack frame or npm's own.
 */
export function lastError(output: string): string | null {
  const lines = plain(output)
    .split('\n')
    // pytest marks error lines with `E`.
    .map((line) => line.trim().replace(/^E\s+/, ''));
  const said = (from: string[]) => from.filter((line) => line && !NOISE.test(line)).reverse();
  return (
    said(lines.slice(-40)).find((line) => CAUSES.some((re) => re.test(line))) ??
    said(lines)[0] ??
    null
  );
}
/** A failed test run that showed no failed test: the runner did not start (0.32). */
export function notStarted(
  output: string,
  test: string,
  code: number | null,
  copy?: string,
): GoalProblem {
  let line = lastError(copy ? output.split(`${copy}/`).join('') : output);
  line = line ? line.replace(/[.:]+$/, '') : `\`${test}\` exited with code ${code ?? '?'}`;
  if (line.length > 160) line = `${line.slice(0, 159)}…`;
  return {
    message: `The tests did not start: ${line}.`,
    fix: `Run \`${test}\` yourself to see why, then try again.`,
  };
}

/**
 * What a failed first test run means: something missing (a problem), or failing tests (null).
 * `node` is the version of the `node` a run uses, asked when a native module would not load.
 */
function missing(
  result: { code: number | null; output: string; timedOut: boolean },
  spec: Spec,
  copy: string,
  found: Found,
  repo: string,
  node: string | null = null,
): GoalProblem | null {
  const problem = classifyFailure(
    'metric',
    { code: result.code, output: result.output, timedOut: result.timedOut },
    spec,
    copy,
  );
  const named = /`([^`]+)`/.exec(problem.message)?.[1];
  // A package by its name (a file by its path is a missing file).
  const imported =
    /Cannot find (?:package|module) '([^'./][^']*)'/.exec(result.output)?.[1] ??
    /No module named '?([\w.]+)/.exec(result.output)?.[1];
  const install =
    found.tool === 'node'
      ? installFix(nodeRunner(repo))
      : found.tool === 'python'
        ? 'Install its packages first, for example with pip in a .venv folder, then try again.'
        : null;
  if (problem.cause === 'timeout')
    return {
      message: `The tests took longer than ${took(TEST_CAP_MS)}, so MyPi could not check them.`,
      fix: 'Describe a goal with a faster check in a setup chat instead.',
    };
  const lines = result.output.split('\n');
  // A run reads ~/.cargo but cannot write it: crates not downloaded yet cannot be fetched there.
  if (
    /^error: failed to download\b/m.test(result.output) ||
    lines.some((line) => /^\s*(?:error: )?failed to \w+.*\.cargo\/(?:registry|git)\//.test(line))
  )
    return {
      message: 'Its Rust packages are not downloaded yet.',
      fix: 'Run `cargo fetch` in the repository, then try again.',
    };
  // Go's module cache (~/go/pkg/mod) is read-only in a run too.
  if (lines.some((line) => /\/pkg\/mod\//.test(line) && /read-only file system/i.test(line)))
    return {
      message: 'Its Go modules are not downloaded yet.',
      fix: 'Run `go mod download` in the repository, then try again.',
    };
  // rustup is installed, but no Rust is chosen for this account.
  if (/rustup could not choose a version|no default (toolchain )?is configured/.test(result.output))
    return {
      message: 'Rust is installed without a default version, so `cargo` cannot run.',
      fix: 'Run `rustup default stable`, then try again.',
    };
  // A Rust older than the repository or a package it uses needs.
  const cargo =
    /not stabilized in this version of Cargo \(([\d.]+)\)/.exec(result.output) ??
    /requires rustc [\d.]+ or newer, while the currently active rustc version is ([\d.]+)/.exec(
      result.output,
    );
  if (cargo)
    return {
      message: `The repository needs a newer Rust than the one MyPi found (${cargo[1]}).`,
      fix: 'Update Rust with `rustup update`, or put a newer `cargo` first on your PATH, then try again.',
    };
  // A native package npm skipped (0.32): installing again changes nothing, a newer Node does.
  const native = found.tool === 'node' ? nativeModule(result.output) : null;
  if (native)
    return skippedNative({
      binding: native,
      output: result.output,
      repo,
      copy,
      node,
      runner: nodeRunner(repo),
    });
  if (imported)
    return {
      message: `The tests could not load \`${imported}\`.`,
      fix: install ?? 'Install what the tests need, then try again.',
    };
  if (problem.cause === 'missing-tool') {
    const pkg = found.tool === 'node' ? nodePackages(repo) : [];
    // The package manager the test command runs: say how to get it.
    const runner =
      named && Object.hasOwn(GET_RUNNER, named) && found.test?.split(' ')[0] === named
        ? GET_RUNNER[named as keyof typeof GET_RUNNER]
        : null;
    return {
      message: needs(named ?? 'a program'),
      fix: runner
        ? `${runner}, then try again.`
        : named && pkg.includes(named) && install
          ? install
          : 'Install it, or put its folder on your PATH, then try again.',
    };
  }
  if (problem.cause === 'missing-file')
    return {
      message: `The tests need \`${named ?? 'a file'}\`, which the copy of the repository lacks.`,
      fix: 'Commit it, or install what makes it, then try again. Copies hold committed files and installed packages.',
    };
  if (problem.cause === 'old-tool')
    return {
      message: problem.message.replace("in the run's sandbox ", ''),
      fix: 'Put a newer one first on your PATH, then try again.',
    };
  // cargo warns when it cannot cache the crates index in a run: a warning alone stops nothing.
  const readOnly = lines.some(
    (line) => /Read-only file system|EROFS/.test(line) && !/^\s*warning:/.test(line),
  );
  if (problem.cause === 'busy' || (problem.cause === 'read-only' && readOnly))
    return { message: problem.message, fix: problem.fix };
  return null;
}
const nodePackages = (repo: string) => {
  try {
    const pkg = JSON.parse(read(repo, 'package.json')) as Pkg;
    return Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) });
  } catch {
    return [];
  }
};

/**
 * Measure the goals in one fresh copy of HEAD, then rank them. The tests run first, once: a
 * missing tool or package is a problem with its fix, and failing tests leave only the Build.
 * Each other goal is measured three times, in order, while time is left; one that fails, prints
 * no number, takes over two minutes or (for a time) is noisier than 10% is dropped.
 */
export async function findGoals(options: {
  repo: string;
  /** The sandbox for a copy, built from a goal's spec as a run's is. */
  sandbox: (copy: string, spec: Spec) => SandboxConfig;
  /** Where the copy goes (removed at the end). */
  worktrees: string;
  signal?: AbortSignal;
  limitMs?: number;
  /** Told as each goal starts to be measured (0.32): `mypi try` and the page show it. */
  onProgress?: (progress: GoalProgress) => void;
}): Promise<GoalReport> {
  const { repo } = options;
  const started = Date.now();
  const deadline = started + (options.limitMs ?? 6 * 60_000);
  const signal = options.signal ?? new AbortController().signal;
  const goals: FoundGoal[] = [];
  const dropped: GoalReport['dropped'] = [];
  const problems: GoalProblem[] = [];
  const done = (): GoalReport => {
    const ms = Date.now() - started;
    const n = goals.length;
    return {
      repo,
      goals,
      dropped,
      problems,
      ms,
      line: goalsLine(n, ms, problems.length > 0),
    };
  };
  const { found, plans } = await plansOf(repo);
  if (!found || !found.test || !plans.length) return done();
  if (found.problems.length) {
    problems.push(...found.problems);
    return done();
  }
  const progress = (plan: Plan) =>
    options.onProgress?.({ title: plan.title, n: plans.indexOf(plan) + 1, of: plans.length });
  const head = await git(repo, 'rev-parse', 'HEAD').catch(() => null);
  if (!head) {
    problems.push({
      message: 'The repository has no commit yet.',
      fix: 'Commit your files, then try again.',
    });
    return done();
  }
  const path = join(options.worktrees, `goals-${randomUUID().slice(0, 8)}`);
  await mkdir(options.worktrees, { recursive: true });
  // The tests run first, once: they decide the Build.
  progress(plans[0]!);
  try {
    await freshWorktree(repo, path, head);
    for (const plan of plans) {
      await copySupport(repo, path, plan.name);
      for (const f of plan.files) {
        await mkdir(dirname(join(path, f.path)), { recursive: true });
        await writeFile(join(path, f.path), f.content);
      }
    }
    const tracked = (await git(path, 'ls-files')).split('\n').filter(Boolean);
    const sandboxFor = (spec: Spec) => {
      const sandbox = options.sandbox(path, spec);
      const ro = globMatcher(spec.scope.readOnly);
      sandbox.readOnly = tracked.filter((f) => ro(f)).map((f) => join(path, f));
      return sandbox;
    };
    const [build, ...rest] = plans;
    const buildSpec = parseSpec(specText(build!), join(repo, '.mypi', 'research', 'tests-pass.md'));
    const at = Date.now();
    const tested = await runIsolated(sandboxFor(buildSpec), found.test, {
      timeout: Math.max(1000, Math.min(TEST_CAP_MS, deadline - Date.now())),
      signal,
    });
    const testMs = Date.now() - at;
    if (tested.code !== 0) {
      const output = `${tested.stdout}\n${tested.stderr}`;
      // A native module that would not load: which Node the tests ran on decides what to say.
      const node =
        found.tool === 'node' && nativeModule(output)
          ? await runIsolated(sandboxFor(buildSpec), 'node --version', { timeout: 15_000, signal })
              .then((r) => /(\d+\.\d+\.\d+)/.exec(r.stdout)?.[1] ?? null)
              .catch(() => null)
          : null;
      // Something missing is a problem; so is a runner that crashed before any test ran.
      const absent = missing(
        { code: tested.code, output, timedOut: tested.timedOut },
        buildSpec,
        path,
        found,
        repo,
        node,
      );
      let problem =
        absent ?? (testsFailed(output) ? null : notStarted(output, found.test, tested.code, path));
      // Tests that did not start, or could not load a `node:` module, on an old `node` first on
      // the PATH (Ubuntu's own is 10 or 12): name it, as the runner often says only "bad option".
      if (problem && found.tool === 'node' && (!absent || /`node:/.test(absent.message))) {
        const old = await runIsolated(sandboxFor(buildSpec), 'node --version', {
          timeout: 15_000,
          signal,
        })
          .then((r) => tooOldForTests(r.stdout))
          .catch(() => null);
        if (old)
          problem = {
            ...problem,
            fix: `\`node\` first on your PATH is ${old}, older than most tests need: put Node 18 or newer first, then try again.`,
          };
      }
      if (problem) problems.push(problem);
      else {
        goals.push({
          name: build!.name,
          kind: build!.kind,
          title: build!.title,
          why: build!.why(null),
          text: withTimeouts(build!, testMs),
          files: build!.files,
          value: 0,
          sd: 0,
          seconds: testMs / 1000,
          runs: [0],
          unit: '',
          direction: 'maximize',
        });
        for (const p of rest) dropped.push({ title: p.title, reason: 'It needs passing tests.' });
      }
      return done();
    }
    // Measured first, so listed first (0.32): a goal measured is offered or left out with why.
    dropped.push({ title: build!.title, reason: 'Its tests already pass.' });
    // The helper scripts need Node 14.8 or newer. An older `node` first on the PATH (Ubuntu
    // 20.04's is 10.19) fails each with only its exit code, so it is named instead (0.32).
    const oldNode = rest.some(helped)
      ? await runIsolated(sandboxFor(buildSpec), 'node --version', { timeout: 15_000, signal })
          .then((r) => tooOldForHelpers(r.stdout))
          .catch(() => null)
      : null;
    /** A test-time goal under a second, shown only when it is the only one (0.32). */
    let quick: FoundGoal | null = null;
    /** Why that goal is too noisy to keep, even alone. */
    let quickNoise: string | null = null;
    /** Each goal's plan, and the slowest of its measures with the tests' run, by its name. */
    const planned = new Map<string, { plan: Plan; slowest: number }>();
    /** Lint measured with no problem (0.32): the command that fails on one, and how long it took. */
    let clean: { gate: string; ms: number } | null = null;
    for (const plan of rest) {
      if (goals.length >= 3) break;
      const left = deadline - Date.now();
      if (left < 5_000 || signal.aborted) {
        dropped.push({ title: plan.title, reason: 'There was no time left to measure it.' });
        continue;
      }
      if (oldNode && helped(plan)) {
        dropped.push({
          title: plan.title,
          reason: `It needs Node 14.8 or newer first on your PATH; \`node\` there is ${oldNode}.`,
        });
        continue;
      }
      progress(plan);
      const spec = parseSpec(specText(plan), join(repo, '.mypi', 'research', `${plan.name}.md`));
      const sandbox = sandboxFor(spec);
      const timed = TIME_UNITS.has(plan.unit);
      const once = (repeat: number, capMs: number) =>
        measure(
          {
            ...spec,
            metric: { ...spec.metric, repeat },
            budget: { ...spec.budget, metricTimeoutMs: Math.max(1000, capMs) },
          },
          sandbox,
          signal,
          { waits: [], onRun: (r) => ms.push(r.ms) },
        );
      const ms: number[] = [];
      // A time is warmed up once first (a build, a cache), unless the test run just did it.
      const warm =
        timed && plan.name !== 'test-time' ? await once(1, Math.min(TEST_CAP_MS, left)) : null;
      const warmMs = ms.splice(0).at(0) ?? 0;
      const m =
        warm && !warm.ok ? warm : await once(3, Math.min(RUN_CAP_MS, deadline - Date.now()));
      const reason = !m.ok
        ? plan.unreadable && m.output.includes(NO_OPS)
          ? plan.unreadable
          : m.timedOut
            ? deadline - Date.now() < 1000
              ? 'There was no time left to measure it.'
              : `It takes over ${took(RUN_CAP_MS)} per measure.`
            : /could not find the metric/.test(m.error ?? '')
              ? 'It printed no number.'
              : `It failed: ${(m.error ?? 'it exited').replace(/^metric command /, '')}.`
        : null;
      if (reason) {
        dropped.push({ title: plan.title, reason });
        continue;
      }
      // Nothing to fix: a run could not lower it (0.32).
      if (plan.name === 'coverage' && m.runs.every((v) => v >= 100)) {
        dropped.push({ title: plan.title, reason: 'Its tests already run every line.' });
        continue;
      }
      if (plan.name === 'lint' && m.runs.every((v) => v === 0)) {
        dropped.push({ title: plan.title, reason: 'It already has no lint problems.' });
        if (plan.gate) clean = { gate: plan.gate, ms: Math.max(...ms) };
        continue;
      }
      const runMs = mean(ms);
      const noise = calibrate(m.runs, { value: 0, percent: false }, runMs, head);
      // A speed, as a time or a throughput, too noisy to see a gain.
      const speed = timed || plan.unit === 'ops/sec';
      const noisy =
        speed && noise.mean > 0 && noise.sd > 0.1 * noise.mean
          ? `It varies by ${Math.round((noise.sd / noise.mean) * 100)}% between identical runs, too much to see a gain.`
          : null;
      // Tests under a second are mostly startup (0.32): set aside, for when nothing else is found.
      // Beside another goal, being quick is the reason to leave them out, however much they vary.
      const quickTests = plan.name === 'test-time' && noise.mean < 1;
      if (noisy && !quickTests) {
        dropped.push({ title: plan.title, reason: noisy });
        continue;
      }
      const slowest = Math.max(testMs, warmMs, ...ms);
      planned.set(plan.name, { plan, slowest });
      const goal: FoundGoal = {
        name: plan.name,
        kind: plan.kind,
        title: plan.title,
        why: plan.why(goalValue(noise.mean, plan.unit)),
        text: withTimeouts(plan, slowest),
        files: plan.files,
        value: noise.mean,
        sd: noise.sd,
        seconds: runMs / 1000,
        runs: m.runs,
        unit: plan.unit,
        direction: plan.direction,
      };
      if (quickTests) {
        quick = goal;
        quickNoise = noisy;
      } else goals.push(goal);
    }
    if (quick && goals.length)
      dropped.push({
        title: quick.title,
        reason: 'Its tests already take under a second: little time to win.',
      });
    else if (quick && quickNoise) dropped.push({ title: quick.title, reason: quickNoise });
    else if (quick)
      goals.push({
        ...quick,
        why: `Your tests already take under a second (about ${goalValue(quick.value, quick.unit)}): little time to win, but it is the only goal found.`,
      });
    // Lint is clean now (0.32): each goal's check keeps it so, after the tests, in the time both take.
    if (clean)
      for (const goal of goals) {
        const { plan, slowest } = planned.get(goal.name)!;
        goal.text = withTimeouts(withLint(plan, clean.gate), Math.max(slowest, testMs + clean.ms));
        goal.why = `${goal.why} ${LINT_CLEAN}`;
      }
    return done();
  } finally {
    await removeWorktree(repo, path);
    await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}
