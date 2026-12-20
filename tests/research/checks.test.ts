// Which commands count as a check, and when the shell hides a check's exit code (0.33, E5).
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkKind,
  detectGoals,
  hidesResult,
  plainCommand,
  repoChecks,
  sameCommand,
  scriptKind,
  type Detected,
} from '@mypi/research';
import type { EvidenceCheckKind } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';

type Row = [command: string, kind: EvidenceCheckKind | null];

/** Well-known runners, with no knowledge of the repository. */
const CHECKS: Row[] = [
  // Node: the package managers and their scripts
  ['pnpm test', 'test'],
  ['npm test', 'test'],
  ['npm t', 'test'],
  ['yarn test', 'test'],
  ['bun test', 'test'],
  ['pnpm run test', 'test'],
  ['npm run test:unit', 'test'],
  ['npm run test:e2e -- --headed', 'test'],
  ['pnpm -r test', 'test'],
  ['pnpm --filter @acme/web test', 'test'],
  ['pnpm -C apps/web run test', 'test'],
  ['npm -w web run test', 'test'],
  ['npm run test --workspaces --if-present', 'test'],
  ['yarn workspace web test', 'test'],
  ['yarn workspaces foreach -A run lint', 'lint'],
  ['pnpm test tests/api/invoice.test.ts', 'test'],
  ['pnpm test -- --watch=false', 'test'],
  ['pnpm lint', 'lint'],
  ['npm run lint', 'lint'],
  ['pnpm format:check', 'lint'],
  ['pnpm typecheck', 'types'],
  ['npm run type-check', 'types'],
  ['yarn check-types', 'types'],
  ['pnpm test:types', 'types'],
  ['pnpm bench', 'bench'],
  ['npm run benchmark', 'bench'],
  ['pnpm build', 'build'],
  ['npm run build --workspaces', 'build'],
  ['pnpm check', 'other'],
  ['npm run ci', 'other'],
  ['pnpm coverage', 'test'],
  ['turbo run build test --filter=web', 'test'],
  ['nx run web:lint', 'lint'],
  ['nx run-many -t lint,test', 'test'],
  ['nx affected --target=build', 'build'],
  // Node: the tools themselves
  ['vitest', 'test'],
  ['vitest run', 'test'],
  ['npx vitest run tests/a.test.ts --reporter=dot', 'test'],
  ['pnpm vitest run', 'test'],
  ['pnpm exec vitest bench', 'bench'],
  ['npx --yes jest --runInBand', 'test'],
  ['jest -w 4', 'test'],
  ['node_modules/.bin/mocha', 'test'],
  ['npx playwright test', 'test'],
  ['cypress run', 'test'],
  ['node --test', 'test'],
  ['c8 npm test', 'test'],
  ['npx tsc --noEmit -p tsconfig.json', 'types'],
  ['tsc -b', 'build'],
  ['vue-tsc', 'types'],
  ['eslint .', 'lint'],
  ['./node_modules/.bin/eslint --max-warnings 0 src', 'lint'],
  ['npx prettier --check .', 'lint'],
  ['biome check src', 'lint'],
  ['vite build', 'build'],
  ['next lint', 'lint'],
  ['deno test', 'test'],
  // Python
  ['pytest', 'test'],
  ['pytest -x -q tests/', 'test'],
  ['pytest -v', 'test'],
  ['python -m pytest tests/test_invoice.py::test_due -k late', 'test'],
  ['python3.12 -u -m pytest', 'test'],
  ['.venv/bin/python -m pytest', 'test'],
  ['python -m unittest discover -s tests', 'test'],
  ['uv run pytest', 'test'],
  ['uv run --with pytest-xdist pytest -n auto', 'test'],
  ['poetry run pytest', 'test'],
  ['pdm run test', 'test'],
  ['pipenv run python -m pytest', 'test'],
  ['coverage run -m pytest', 'test'],
  ['python manage.py test', 'test'],
  ['tox', 'test'],
  ['tox -e py311', 'test'],
  ['tox -e lint', 'lint'],
  ['nox -s typecheck', 'types'],
  ['pytest --benchmark-only', 'bench'],
  ['ruff check .', 'lint'],
  ['ruff format --check', 'lint'],
  ['black --check src', 'lint'],
  ['flake8', 'lint'],
  ['mypy src', 'types'],
  ['python -m mypy src', 'types'],
  ['pyright', 'types'],
  ['python -m build', 'build'],
  // Rust
  ['cargo test', 'test'],
  ['cargo +nightly test --workspace --all-features', 'test'],
  ['cargo nextest run', 'test'],
  ['cargo bench', 'bench'],
  ["cargo bench --bench '*' -- --warm-up-time 1 --measurement-time 3", 'bench'],
  ['cargo clippy --all-targets -- -D warnings', 'lint'],
  ['cargo fmt --all -- --check', 'lint'],
  ['cargo check', 'types'],
  ['cargo build --release', 'build'],
  // Go
  ['go test ./...', 'test'],
  ['go test ./... -race -count=1', 'test'],
  ['go test -bench=. -benchmem ./...', 'bench'],
  ["go test -run '^$' -bench '^BenchmarkParse$' -count 1 ./parser", 'bench'],
  ["go test -bench '^$' ./...", 'test'],
  ['go vet ./...', 'lint'],
  ['golangci-lint run ./...', 'lint'],
  ['go build ./...', 'build'],
  // Make, and runners like it
  ['make test', 'test'],
  ['make -j8 check', 'other'],
  ['make -C services/api lint', 'lint'],
  ['make clean test VERBOSE=1', 'test'],
  ['make', 'build'],
  ['just test', 'test'],
  ['task lint', 'lint'],
  // Around a check: the folder, the environment, a wrapper that hands on the exit code
  ['cd apps/web && pnpm test', 'test'],
  ['cd apps/web; pnpm test', 'test'],
  ['(cd apps/web && pnpm test)', 'test'],
  ['CI=1 NODE_ENV=test pnpm test', 'test'],
  ['env CI=1 pnpm test', 'test'],
  ['export CI=1 && pnpm test', 'test'],
  ['source .venv/bin/activate && pytest', 'test'],
  ['timeout 600 pnpm test', 'test'],
  ['time pnpm test', 'test'],
  ['nice -n 10 cargo test', 'test'],
  ['bash -lc "cd apps/web && pnpm test"', 'test'],
  ["sh -c 'npm run lint'", 'lint'],
  ['node .mypi/research/test-time/time.mjs -- pnpm test', 'test'],
  ['node .mypi/research/bench-time/time.mjs -- make bench', 'bench'],
  ["git ls-files '*.ts' | xargs eslint", 'lint'],
  // Compound: the last real command decides
  ['pnpm build && pnpm test', 'test'],
  ['pnpm test && pnpm build', 'build'],
  ['pnpm typecheck && pnpm lint && pnpm test', 'test'],
  ['pnpm install && pnpm test', 'test'],
  ['pnpm test && echo ok', 'test'],
  ['pnpm test; echo done', 'test'],
  ['pnpm test 2>&1 | tail -20', 'test'],
  ['pnpm test > /tmp/test.log 2>&1', 'test'],
  ['pnpm lint\npnpm test', 'test'],
  ['if pnpm test; then echo ok; fi', 'test'],
  ['pnpm test # the whole suite', 'test'],
  ['pnpm test; git status', 'test'],
];

/** Look-alikes: a command that names a check, or sits next to one, and is not a check. */
const NOT_CHECKS: string[] = [
  '',
  '   ',
  'ls',
  'ls tests/',
  'git status',
  'git diff --stat',
  'cat package.json',
  'cat package.json | grep test',
  'echo "pnpm test"',
  'echo pnpm test passed',
  'grep -rn "pnpm test" .',
  'git commit -m "run pnpm test"',
  'git checkout test',
  'git grep lint',
  'which pytest',
  'man test',
  'test -f package.json',
  '[ -d tests ] && echo yes',
  'touch test.txt',
  'mkdir tests',
  'rm -rf dist build',
  'vim Makefile',
  'code tests/a.test.ts',
  // Installing, starting, watching
  'pnpm install',
  'pnpm add -D vitest',
  'npm install --save-dev jest',
  'npm ci',
  'yarn add jest',
  'pip install pytest',
  'python -m pip install pytest',
  'cargo install cargo-nextest',
  'go get ./...',
  'go mod tidy',
  'pnpm dev',
  'npm start',
  'npm run',
  'pnpm run build:watch',
  'pnpm test --watch',
  'pnpm test:watch',
  'npm test -- --watchAll',
  'vitest --watch',
  'vitest watch',
  'vitest -w',
  'jest --watch',
  'tsc --watch',
  'tsc -w',
  'vite',
  'next dev',
  'cypress open',
  'playwright install',
  'pnpm playwright show-report',
  'cargo run --bin api',
  'go run ./cmd/api',
  'python script.py',
  'python test_helper.py',
  'node test.js',
  'node scripts/test.mjs',
  'bash scripts/test.sh',
  // Changing the code, or the expected results
  'eslint --fix src',
  'pnpm lint --fix',
  'pnpm lint:fix',
  'pnpm format',
  'prettier --write .',
  'npx prettier -w src',
  'biome check --write src',
  'ruff check --fix',
  'ruff format',
  'black .',
  'cargo fmt',
  'cargo clippy --fix',
  'gofmt -l .',
  'pnpm test -u',
  'jest --updateSnapshot',
  'pnpm test:update',
  // Only listing, explaining or preparing
  'pnpm test --help',
  'pytest --version',
  'pytest -h',
  'pytest --collect-only',
  'tsc --init',
  'tsc --showConfig',
  'cargo test --no-run',
  'cargo nextest list',
  'go test -c ./...',
  'go test -list . ./...',
  'make -n test',
  'make clean',
  'make install',
  'tox -l',
  'npm view vitest version',
  'npx create-vite app',
  'turbo watch test',
  'nx graph',
  'jest --clearCache',
  'eslint --print-config src/a.ts',
  'pytest --markers',
  'make test-env',
  'make test-db',
  'pnpm test:report',
  'npm run test-data:seed',
  // A check, and then something else that decides the exit code
  'pnpm test && git push',
  'pnpm test && git commit -am "fix the due dates"',
  'pnpm lint && pnpm dev',
  // Commands inside other text are not commands
  'git log --grep "pnpm test"',
  'out=$(pnpm test)',
  'echo `pnpm test`',
  'docker compose up test',
  'kubectl get pods -l app=test',
  'constructor',
  'toString --help',
];

/** [command, the shell hides its exit code] */
const HIDDEN: [string, boolean][] = [
  ['pnpm test', false],
  ['pnpm test 2>&1', false],
  ['pnpm test > /tmp/test.log 2>&1', false],
  ['pnpm test 2>/dev/null', false],
  ['cd apps/web && pnpm test', false],
  ['pnpm lint && pnpm test', false],
  ['pnpm test && echo ok', false],
  ['pnpm test && echo ok | tee done.log', false],
  ['timeout 600 pnpm test', false],
  ['pnpm test;', false],
  ['(cd apps/web && pnpm test)', false],
  ['{ pnpm test; }', false],
  ['yes | pnpm test', false],
  ["git ls-files '*.ts' | xargs eslint", false],
  ['pnpm test || exit 1', false],
  ['pnpm test || exit $?', false],
  ['pnpm test || { echo "failed"; exit 1; }', false],
  ['pnpm test || (echo failed && exit 1)', false],
  ['pnpm test || false', false],
  ['pnpm test; exit $?', false],
  ['set -o pipefail; pnpm test | tee test.log', false],
  ['set -euo pipefail\npnpm test | tee test.log', false],
  ['set -o pipefail && pnpm test 2>&1 | tail -20', false],
  ["bash -o pipefail -c 'pnpm test | tail -20'", false],
  ['set -e; pnpm test; echo done', false],
  ["bash -ec 'pnpm test; echo done'", false],
  ['bash -lc "cd apps/web && pnpm test"', false],
  ['for n in 1 2 3; do pnpm test; done', false],
  ['set -o pipefail; { pnpm test; } | tee test.log', false],
  ['(pnpm test && echo ok | tee done.log)', false],
  // Hidden
  ['pnpm test | tail', true],
  ['pnpm test | tail -20', true],
  ['pnpm test | head -50', true],
  ['pnpm test | grep -c FAIL', true],
  ['pnpm test | tee test.log', true],
  ['pnpm test 2>&1 | tail -20', true],
  ['pnpm test |& tee test.log', true],
  ['cd apps/web && pnpm test 2>&1 | tail -50', true],
  ['pnpm test || true', true],
  ['pnpm test || :', true],
  ['pnpm test || echo failed', true],
  ['pnpm test >/dev/null 2>&1 || true', true],
  ['pnpm test || { echo "failed"; }', true],
  ['pnpm test || false; echo done', true],
  ['pnpm test; echo done', true],
  ['pnpm test; true', true],
  ['pnpm test; echo "exit=$?"', true],
  ['pnpm test\necho done', true],
  ['pnpm test; exit 0', true],
  ['pnpm test > /tmp/test.log 2>&1 && echo PASS || echo FAIL', true],
  ['pnpm test 2>&1 | tee /tmp/test.log; echo "exit=${PIPESTATUS[0]}"', true],
  ['(pnpm test 2>&1; echo "exit: $?") | tail -5', true],
  ['pnpm test &', true],
  ['nohup pnpm test > test.log 2>&1 &', true],
  ['if pnpm test; then echo ok; fi', true],
  ['! pnpm test', true],
  ["bash -c 'pnpm test | tail -20'", true],
  ['bash -lc "pnpm test || true"', true],
  ["sh -c 'pnpm test; echo done'", true],
  ['set -e; pnpm test | tail -20', true],
  ['set -e; pnpm test || true', true],
  ['set -e; pnpm test && echo ok; echo done', true],
  ['set -e; set +e; pnpm test; echo done', true],
  ['set -o pipefail; pnpm test | tee test.log; echo done', true],
  ['pnpm lint; pnpm test | tail -20', true],
  ['{ pnpm test; } | tail -20', true],
  ['{ pnpm test; } 2>&1 | tee test.log', true],
  ['(pnpm test) | tail -20', true],
  ['(pnpm lint && pnpm test) 2>&1 | tail -20', true],
  ['(cd apps/web && pnpm test && echo ok) | tail -20', true],
];

describe('checkKind', () => {
  it.each(CHECKS)('%s is a check: %s', (command, kind) => {
    expect(checkKind(command)).toBe(kind);
  });
  it.each(NOT_CHECKS)('%j is not a check', (command) => {
    expect(checkKind(command)).toBeNull();
  });
  it('has a table of at least 40 checks and 40 look-alikes, with no command twice', () => {
    expect(CHECKS.length).toBeGreaterThanOrEqual(40);
    expect(NOT_CHECKS.length).toBeGreaterThanOrEqual(40);
    const all = [...CHECKS.map(([command]) => command), ...NOT_CHECKS];
    expect(new Set(all).size).toBe(all.length);
    // Every kind but none is in the table.
    expect(new Set(CHECKS.map(([, kind]) => kind))).toEqual(
      new Set(['test', 'bench', 'lint', 'types', 'build', 'other']),
    );
  });
  it('reads any text without throwing, however odd', () => {
    const odd = [
      "pnpm test 'unclosed",
      'pnpm test "unclosed',
      'pnpm test $(unclosed',
      'pnpm test `unclosed',
      'pnpm test \\',
      '&& || ; | &',
      '((((',
      '))))',
      '> > >',
      'bash -c',
      'bash -c bash -c bash -c bash -c "bash -c pnpm test"',
      'bash -c \'bash -c "bash -c \\"bash -c pnpm\\\\ test\\""\'',
      'env',
      'timeout',
      'npx',
      'pnpm',
      'pnpm run',
      'pnpm --filter',
      'nx run',
      'python -m',
      'coverage run',
      'A=1',
      '\u0000',
      'x'.repeat(50_000),
      'pnpm test | '.repeat(2_000),
    ];
    for (const command of odd) {
      expect(() => checkKind(command)).not.toThrow();
      expect(typeof hidesResult(command)).toBe('boolean');
    }
  });
});

describe('scriptKind', () => {
  it.each<[string, EvidenceCheckKind | null]>([
    ['test', 'test'],
    ['test:unit', 'test'],
    ['e2e', 'test'],
    ['spec', 'test'],
    ['test:types', 'types'],
    ['check-types', 'types'],
    ['typecheck', 'types'],
    ['test:bench', 'bench'],
    ['perf', 'bench'],
    ['lint', 'lint'],
    ['lint:css', 'lint'],
    ['format:check', 'lint'],
    ['fmt-check', 'lint'],
    ['build', 'build'],
    ['build:prod', 'build'],
    ['check', 'other'],
    ['verify', 'other'],
    ['format', null],
    ['lint:fix', null],
    ['test:watch', null],
    ['dev', null],
    ['start', null],
    ['deploy', null],
    ['contest', null],
    ['latest', null],
    ['', null],
  ])('%j: %s', (name, kind) => {
    expect(scriptKind(name)).toBe(kind);
  });
});

describe('hidesResult', () => {
  it.each(HIDDEN)('%j: %s', (command, hidden) => {
    expect(hidesResult(command)).toBe(hidden);
    // Hiding the result does not change what the command is.
    expect(checkKind(command)).not.toBeNull();
  });
  it('is false for a command that is no check at all', () => {
    for (const command of ['', 'ls', 'echo done', 'git status | head']) {
      expect(checkKind(command)).toBeNull();
      expect(hidesResult(command)).toBe(false);
    }
  });
});

describe("the repository's own commands", () => {
  const detected: Detected = {
    tool: 'make',
    test: 'make verify-all',
    candidates: [
      {
        name: 'bench-time',
        kind: 'optimize',
        title: 'Make the benchmark faster',
        why: '',
        metric: { unit: 's', direction: 'minimize' },
        text: '# Goal\nFaster.\n\n# Metric\ncommand: node .mypi/research/bench-time/time.mjs -- make speed\nparse: last-number\n',
        files: [],
      },
      {
        name: 'coverage',
        kind: 'optimize',
        title: 'Raise test coverage',
        why: '',
        metric: { unit: '%', direction: 'maximize' },
        text: "# Goal\nMore.\n\n# Metric\ncommand: ./tools/cover  --report 'term missing'\nparse: last-number\n",
        files: [],
      },
    ],
    problems: [],
  };

  it('are checks, though no list of runners knows them', () => {
    expect(checkKind('make verify-all')).toBe('other');
    expect(checkKind('make verify-all', detected)).toBe('test');
    expect(checkKind('make speed')).toBeNull();
    expect(checkKind('make speed', detected)).toBe('bench');
    expect(checkKind('./tools/cover --report "term missing"')).toBeNull();
    // Coverage runs the tests: as a check that ran it is a test run.
    expect(checkKind('./tools/cover --report "term missing"', detected)).toBe('test');
    expect(checkKind("./tools/cover --report 'term' missing", detected)).toBeNull();
    // Extra arguments, a folder, a wrapper and MyPi's own helper are all fine.
    expect(checkKind('cd api && make  verify-all V=1 2>&1 | tail', detected)).toBe('test');
    expect(checkKind('timeout 60 make speed', detected)).toBe('bench');
    expect(checkKind('node .mypi/research/bench-time/time.mjs -- make speed', detected)).toBe(
      'bench',
    );
    // Not when it would change the code or only explain itself.
    expect(checkKind('make verify-all --help', detected)).toBeNull();
    // The well-known runners are still known.
    expect(checkKind('pnpm lint', detected)).toBe('lint');
    expect(checkKind('ls', detected)).toBeNull();
    expect(checkKind('make speed', null)).toBeNull();
  });

  it('lists them for "not checked": tests first, coverage as a kind of its own', () => {
    expect(repoChecks(detected)).toEqual([
      { kind: 'test', command: 'make verify-all' },
      { kind: 'bench', command: 'make speed' },
      { kind: 'other', command: "./tools/cover  --report 'term missing'" },
    ]);
    expect(repoChecks(null)).toEqual([]);
    expect(repoChecks({ tool: null, test: null, candidates: [], problems: [] })).toEqual([]);
  });

  it('reads the commands of a real repository from detectGoals', async () => {
    const dir = await tempDir('mypi-checks-');
    try {
      writeFileSync(
        join(dir.path, 'package.json'),
        JSON.stringify({
          scripts: { test: 'node run-tests.js', bench: 'node speed.js', coverage: 'c8 npm test' },
        }),
      );
      const found = await detectGoals(dir.path);
      expect(found.test).toBe('npm test');
      expect(repoChecks(found)).toEqual([
        { kind: 'test', command: 'npm test' },
        { kind: 'bench', command: 'npm run bench' },
        { kind: 'other', command: 'npm run coverage' },
      ]);
      expect(checkKind('npm run coverage', found)).toBe('test');
      // Each candidate's own command, helper and all, is a check of the kind it measures.
      const kinds = found.candidates.map((c) => {
        const command = /^command: (.+)$/m.exec(c.text)![1]!;
        return [c.name, checkKind(command, found)];
      });
      expect(kinds).toEqual([
        ['tests-pass', 'test'],
        ['bench-time', 'bench'],
        ['test-time', 'test'],
        ['coverage', 'test'],
      ]);
    } finally {
      await dir.cleanup();
    }
  });
});

describe('plainCommand and sameCommand', () => {
  it("takes MyPi's own helper off a goal's command, and nothing else", () => {
    expect(plainCommand('node .mypi/research/test-time/time.mjs -- pnpm test')).toBe('pnpm test');
    expect(
      plainCommand('  node  ./.mypi/research/lint/count.mjs  --  eslint --format json . '),
    ).toBe('eslint --format json .');
    expect(plainCommand('node scripts/time.mjs -- pnpm test')).toBe(
      'node scripts/time.mjs -- pnpm test',
    );
    expect(plainCommand('node .mypi/research/a/b/c.mjs -- pnpm test')).toBe(
      'node .mypi/research/a/b/c.mjs -- pnpm test',
    );
    expect(plainCommand(' pnpm test ')).toBe('pnpm test');
  });
  it('compares commands as the shell reads them', () => {
    expect(sameCommand('pnpm  test', ' pnpm test ')).toBe(true);
    expect(sameCommand("go test -run '^$' ./...", 'go test -run "^$" ./...')).toBe(true);
    expect(sameCommand('node .mypi/research/test-time/time.mjs -- pnpm test', 'pnpm test')).toBe(
      true,
    );
    expect(sameCommand('pnpm test', 'pnpm test --watch')).toBe(false);
    expect(sameCommand('pnpm lint && pnpm test', 'pnpm lint; pnpm test')).toBe(false);
    expect(sameCommand('pnpm test', 'pnpm "test "')).toBe(false);
  });
});
