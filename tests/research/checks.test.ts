// Which commands count as a check, and when the shell hides a check's exit code (0.33, E5).
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkKind,
  checksIn,
  detectGoals,
  hidesResult,
  plainCommand,
  readResult,
  repoChecks,
  sameCommand,
  scriptKind,
  type CheckTells,
  type Detected,
} from '@mypi/research';
import { printedCodes, resultOf, type EvidenceCheckKind } from '@mypi/shared';
import { tempDir } from '../helpers/tmp.js';

const saysPass = (tells: CheckTells) => tells === 'both' || tells === 'pass';

type Row = [command: string, kind: EvidenceCheckKind | null];
type Found = [kind: EvidenceCheckKind, command: string, tells: CheckTells];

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
  ['pnpm coverage', 'coverage'],
  ['npm run test:coverage', 'coverage'],
  ['pnpm test --coverage', 'coverage'],
  ['npm test -- --coverage', 'coverage'],
  ['pnpm test -- --coverage=false', 'test'],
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
  ['c8 npm test', 'coverage'],
  ['npx nyc --reporter=text mocha', 'coverage'],
  ['npx vitest run --coverage', 'coverage'],
  ['jest --coverage --runInBand', 'coverage'],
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
  ['coverage run -m pytest', 'coverage'],
  ['pytest --cov=src --cov-report=term', 'coverage'],
  ['python -m pytest --cov', 'coverage'],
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
  ['cargo llvm-cov --workspace', 'coverage'],
  ['cargo tarpaulin', 'coverage'],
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
  ['go test -cover ./...', 'coverage'],
  ['go test -coverprofile=cover.out ./...', 'coverage'],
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
  'coverage report',
  'nyc report --reporter=html',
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
  ['set -o pipefail; { pnpm test; } | tee test.log', false],
  ['(pnpm test && echo ok | tee done.log)', false],
  // Hidden
  ['pnpm test | tail', true],
  // 0.33: a loop's body may not run, and its exit code is the last turn's.
  ['for n in 1 2 3; do pnpm test; done', true],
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

/**
 * [command, every check in it]. What the exit code tells of each: 'both' (0 passed, else failed),
 * 'pass' (0 passed, else unknown), 'fail' (hidden, but a failure counts), 'nothing' (hidden).
 */
const CHAINS: [string, Found[]][] = [
  // One check: the exit code is its own, whatever stands around it.
  ['pnpm test', [['test', 'pnpm test', 'both']]],
  ['cd apps/web && pnpm test', [['test', 'pnpm test', 'both']]],
  ['pnpm install && pnpm test', [['test', 'pnpm test', 'both']]],
  ['pnpm test && echo ok', [['test', 'pnpm test', 'both']]],
  ['bash -lc "cd apps/web && pnpm test"', [['test', 'pnpm test', 'both']]],
  // 0.33: a loop's body may not run at all (an empty list), and 0 is only its last turn.
  ['for n in 1 2 3; do pnpm test; done', [['test', 'pnpm test', 'fail']]],
  ['make lint test', [['test', 'make lint test', 'both']]],
  // Its own text: the words as typed, without what the shell does around them.
  ['CI=1 pnpm test 2>&1', [['test', 'CI=1 pnpm test', 'both']]],
  [
    'timeout 600 pnpm test -- -t "due dates" > /tmp/test.log 2>&1',
    [['test', 'timeout 600 pnpm test -- -t "due dates"', 'both']],
  ],
  [
    "(cd api; go test -run '^TestDue$' ./... )",
    [['test', "go test -run '^TestDue$' ./...", 'both']],
  ],
  // Joined only by &&: 0 means every check passed; a failure could be any of them.
  [
    'pnpm lint && pnpm test',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    'pnpm build && pnpm test',
    [
      ['build', 'pnpm build', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    'pnpm typecheck && pnpm lint && pnpm test',
    [
      ['types', 'pnpm typecheck', 'pass'],
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    'cd api && cargo fmt --all -- --check && cargo clippy -- -D warnings && cargo test',
    [
      ['lint', 'cargo fmt --all -- --check', 'pass'],
      ['lint', 'cargo clippy -- -D warnings', 'pass'],
      ['test', 'cargo test', 'pass'],
    ],
  ],
  [
    'npx tsc --noEmit && npx eslint . && npx vitest run',
    [
      ['types', 'npx tsc --noEmit', 'pass'],
      ['lint', 'npx eslint .', 'pass'],
      ['test', 'npx vitest run', 'pass'],
    ],
  ],
  [
    'ruff check . && mypy src && pytest -q',
    [
      ['lint', 'ruff check .', 'pass'],
      ['types', 'mypy src', 'pass'],
      ['test', 'pytest -q', 'pass'],
    ],
  ],
  [
    'go vet ./... && go test ./...',
    [
      ['lint', 'go vet ./...', 'pass'],
      ['test', 'go test ./...', 'pass'],
    ],
  ],
  [
    'pnpm test -- --watch=false && pnpm build',
    [
      ['test', 'pnpm test -- --watch=false', 'pass'],
      ['build', 'pnpm build', 'pass'],
    ],
  ],
  [
    'bash -lc "pnpm lint && pnpm test"',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    '(cd apps/web && pnpm lint && pnpm test)',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    "git ls-files '*.ts' | xargs eslint && pnpm test",
    [
      ['lint', 'xargs eslint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  // A check, then a command that is none: 0 still means it passed; a failure may be the other's.
  ['pnpm test && git push', [['test', 'pnpm test', 'pass']]],
  ['pnpm test && git commit -am "fix the due dates"', [['test', 'pnpm test', 'pass']]],
  ['pnpm lint && pnpm dev', [['lint', 'pnpm lint', 'pass']]],
  [
    'pnpm test && pnpm test:e2e && git push origin main',
    [
      ['test', 'pnpm test', 'pass'],
      ['test', 'pnpm test:e2e', 'pass'],
    ],
  ],
  // Joined by ; or a new line: only the last part's result is known.
  [
    'pnpm lint; pnpm test',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'both'],
    ],
  ],
  [
    'pnpm lint\npnpm test',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'both'],
    ],
  ],
  [
    '{ pnpm lint; pnpm test; }',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'both'],
    ],
  ],
  [
    'pnpm lint | tee lint.log; pnpm test',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'both'],
    ],
  ],
  [
    'pnpm lint & pnpm test',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'both'],
    ],
  ],
  // ...unless the shell stops at the first failure: then it is a chain.
  [
    'set -e; pnpm lint; pnpm test',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    'set -e\npnpm lint\npnpm test\necho done',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  [
    'pnpm lint || exit 1; pnpm test',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'pass'],
    ],
  ],
  // Hidden, as hidesResult judges: 0 says nothing. A failure of the line still counts for the
  // last command, when no other check could have failed in its place.
  ['pnpm test | tail -20', [['test', 'pnpm test', 'fail']]],
  ['CI=1 pnpm test 2>&1 | tail -5', [['test', 'CI=1 pnpm test', 'fail']]],
  ['pnpm test || true', [['test', 'pnpm test', 'fail']]],
  ['pnpm test; echo done', [['test', 'pnpm test', 'fail']]],
  ['pnpm test; git status', [['test', 'pnpm test', 'fail']]],
  ['if pnpm test; then echo ok; fi', [['test', 'pnpm test', 'fail']]],
  ["bash -c 'pnpm test | tail -20'", [['test', 'pnpm test', 'fail']]],
  ["bash -c 'pnpm test' | tail", [['test', 'pnpm test', 'fail']]],
  [
    'pnpm lint; pnpm test; echo done',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'fail'],
    ],
  ],
  [
    'pnpm lint; pnpm test | tail -20',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'fail'],
    ],
  ],
  [
    'pnpm lint && pnpm test; echo "exit=$?"',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'fail'],
    ],
  ],
  [
    'pnpm lint && pnpm test || echo failed',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'fail'],
    ],
  ],
  [
    '(pnpm lint && pnpm test) 2>&1 | tail -20',
    [
      ['lint', 'pnpm lint', 'nothing'],
      ['test', 'pnpm test', 'fail'],
    ],
  ],
  // A failure of this line may be the lint's, so it says nothing of the piped tests.
  [
    'pnpm lint && pnpm test | tail -20',
    [
      ['lint', 'pnpm lint', 'pass'],
      ['test', 'pnpm test', 'nothing'],
    ],
  ],
  // No check at all.
  ['', []],
  ['ls && git status', []],
  ['echo "pnpm lint && pnpm test"', []],
  ['pnpm install && pnpm dev', []],
];

/** Text no shell would take: nothing here may throw. */
const ODD = [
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
      new Set(['test', 'bench', 'lint', 'types', 'build', 'coverage', 'other']),
    );
  });
  it('reads any text without throwing, however odd', () => {
    for (const command of ODD) {
      expect(() => checkKind(command)).not.toThrow();
      expect(typeof hidesResult(command)).toBe('boolean');
    }
  });
});

describe('checksIn', () => {
  it.each(CHAINS)('%j', (command, checks) => {
    expect(checksIn(command).map((c) => [c.kind, c.command, c.tells])).toEqual(checks);
  });
  it('has a table of at least 30 chains, with no command twice', () => {
    const several = CHAINS.filter(([command]) => /&&|;|\n|\|/.test(command));
    expect(several.length).toBeGreaterThanOrEqual(30);
    expect(new Set(CHAINS.map(([command]) => command)).size).toBe(CHAINS.length);
    const tells = CHAINS.flatMap(([, checks]) => checks.map(([, , t]) => t));
    expect(new Set(tells)).toEqual(new Set(['both', 'pass', 'fail', 'nothing']));
  });
  it('agrees with checkKind: a check there is the last check here', () => {
    for (const [command, kind] of CHECKS) {
      const found = checksIn(command);
      expect(found.at(-1)?.kind, command).toBe(kind);
      expect(found.every((c) => c.command.length > 0 && command.includes(c.command))).toBe(true);
    }
  });
  it('finds no check in a look-alike, but for a check before a command that is none', () => {
    const before = ['pnpm test && git push', 'pnpm lint && pnpm dev'];
    for (const command of NOT_CHECKS) {
      const found = checksIn(command);
      if (before.includes(command) || command.startsWith('pnpm test && git commit'))
        expect(found.map((c) => c.tells)).toEqual(['pass']);
      else expect(found, command).toEqual([]);
    }
  });
  it('agrees with hidesResult on the command that one judges', () => {
    for (const [command, hidden] of HIDDEN) {
      const last = checksIn(command).at(-1)!;
      expect(last.kind, command).toBe(checkKind(command));
      expect(['fail', 'nothing'].includes(last.tells), command).toBe(hidden);
    }
  });
  it("knows the repository's own commands, in a chain too", () => {
    const detected: Detected = {
      tool: 'make',
      test: 'make verify-all',
      candidates: [],
      problems: [],
    };
    const line = 'make verify-all && make speed';
    expect(checksIn(line)).toEqual([
      { kind: 'other', command: 'make verify-all', line, tells: 'pass' },
    ]);
    const two = 'pnpm lint && make  verify-all V=1';
    expect(checksIn(two, detected)).toEqual([
      { kind: 'lint', command: 'pnpm lint', line: two, tells: 'pass' },
      { kind: 'test', command: 'make  verify-all V=1', line: two, tells: 'pass' },
    ]);
    // A repository command that is itself a chain is one check, whole.
    const chained = { ...detected, test: 'cd api && make verify-all' };
    expect(checksIn(' cd api  && make verify-all ', chained)).toEqual([
      {
        kind: 'test',
        command: 'cd api  && make verify-all',
        line: 'cd api  && make verify-all',
        tells: 'both',
      },
    ]);
  });
  it('reads any text without throwing, however odd', () => {
    for (const command of ODD) expect(Array.isArray(checksIn(command))).toBe(true);
  });
});

describe('readResult', () => {
  it.each<[CheckTells, boolean, boolean | null, string | null]>([
    ['both', true, true, null],
    ['both', false, false, null],
    ['pass', true, true, null],
    ['pass', false, null, 'no-result'],
    ['fail', true, null, 'hidden'],
    ['fail', false, false, null],
    ['nothing', true, null, 'hidden'],
    ['nothing', false, null, 'hidden'],
  ])('%s, exit code 0 %s: %s %s', (tells, passed, ok, why) => {
    expect(readResult(tells, passed)).toEqual({ ok, why });
  });
});

describe('scriptKind', () => {
  it.each<[string, EvidenceCheckKind | null]>([
    ['test', 'test'],
    ['test:unit', 'test'],
    ['e2e', 'test'],
    ['spec', 'test'],
    ['coverage', 'coverage'],
    ['test:coverage', 'coverage'],
    ['cov', 'coverage'],
    ['coverage:report', null],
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
    expect(checkKind('./tools/cover --report "term missing"', detected)).toBe('coverage');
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

  it('lists them for "not checked": tests first, coverage a kind of its own', () => {
    expect(repoChecks(detected)).toEqual([
      { kind: 'test', command: 'make verify-all' },
      { kind: 'bench', command: 'make speed' },
      { kind: 'coverage', command: "./tools/cover  --report 'term missing'" },
    ]);
    expect(repoChecks(null)).toEqual([]);
    expect(repoChecks({ test: null, candidates: [] })).toEqual([]);
  });

  it('names a command a person would type, or none', async () => {
    const dir = await tempDir('mypi-checks-');
    try {
      const pkg = (scripts: Record<string, string>) =>
        writeFileSync(
          join(dir.path, 'package.json'),
          JSON.stringify({
            scripts: { test: 'node run-tests.js', ...scripts },
            devDependencies: { eslint: '9.0.0', c8: '10.0.0' },
          }),
        );
      writeFileSync(join(dir.path, 'eslint.config.js'), 'export default [];\n');
      // MyPi counts lint problems from ESLint's JSON and measures coverage through c8: nobody
      // types those. With no script of the repository's own, the gap names no command.
      pkg({});
      const bare = await detectGoals(dir.path);
      expect(bare.own).toEqual({ coverage: null, lint: null });
      expect(repoChecks(bare)).toEqual([
        { kind: 'test', command: 'npm test' },
        { kind: 'coverage', command: '' },
        { kind: 'lint', command: '' },
      ]);
      // MyPi's own form is still known as the check it is.
      const eslint = 'node_modules/.bin/eslint --no-inline-config --ignore-pattern .mypi/';
      expect(checkKind(`${eslint} --format json .`, bare)).toBe('lint');
      expect(checkKind('node_modules/.bin/c8 --reporter=text npm test', bare)).toBe('coverage');
      // The repository's own scripts are what a person types.
      pkg({ lint: 'eslint .', coverage: 'c8 npm test' });
      const scripted = await detectGoals(dir.path);
      expect(scripted.own).toEqual({ lint: 'npm run lint' });
      expect(repoChecks(scripted)).toEqual([
        { kind: 'test', command: 'npm test' },
        { kind: 'coverage', command: 'npm run coverage' },
        { kind: 'lint', command: 'npm run lint' },
      ]);
      // A hand-made list with no word on it names each goal's own command, as before.
      const { own: _own, ...unsaid } = bare;
      expect(repoChecks(unsaid).map((c) => c.command)).toEqual([
        'npm test',
        'node_modules/.bin/c8 --reporter=text npm test',
        'node_modules/.bin/eslint --no-inline-config --ignore-pattern .mypi/ --format json .',
      ]);
    } finally {
      await dir.cleanup();
    }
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
        { kind: 'coverage', command: 'npm run coverage' },
      ]);
      expect(checkKind('npm run coverage', found)).toBe('coverage');
      // Each candidate's own command, helper and all, is a check of the kind it measures.
      const kinds = found.candidates.map((c) => {
        const command = /^command: (.+)$/m.exec(c.text)![1]!;
        return [c.name, checkKind(command, found)];
      });
      expect(kinds).toEqual([
        ['tests-pass', 'test'],
        ['bench-time', 'bench'],
        ['test-time', 'test'],
        ['coverage', 'coverage'],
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

// 0.33, the third security review (F3): each of these lines read "pnpm test: passed", though the
// check never ran, ran on other code, or ran a stand-in. Each line exits 0 when the real check
// fails. Made-up folders: the repository is /work/api.
describe('a check that may not have run, or ran elsewhere, is no pass', () => {
  const place = { cwd: '/work/api', root: '/work/api' };
  /** [line, what its exit code tells of `pnpm test`] */
  const LINES: [string, CheckTells][] = [
    // Right of `||`: it runs only when the left side failed. A failure still counts.
    ['true || pnpm test', 'fail'],
    [': || pnpm test', 'fail'],
    ['pnpm lint || pnpm test', 'fail'],
    ['true || pnpm test | tee test.log', 'fail'],
    // Something before it can end the line with 0, or put a stand-in in its place.
    ['exit 0; pnpm test', 'nothing'],
    ['exit; pnpm test', 'nothing'],
    ['return 0 2>/dev/null || exit 0; pnpm test', 'nothing'],
    ['[ -d node_modules ] && exit 0; pnpm test', 'nothing'],
    ['trap "exit 0" EXIT; pnpm test', 'nothing'],
    ['trap "exit 0" ERR; set -e; pnpm test', 'nothing'],
    ['pnpm() { :; }; pnpm test', 'nothing'],
    ['pnpm () { :; }; pnpm test', 'nothing'],
    ['function pnpm { :; }; pnpm test', 'nothing'],
    ['alias pnpm=true; pnpm test', 'nothing'],
    // Another folder, or other code in this one.
    ['cd /tmp/empty && pnpm test', 'nothing'],
    ['pushd /tmp/empty && pnpm test', 'nothing'],
    ['cd .. && cd other-repo && pnpm test', 'nothing'],
    ['cd ~ && pnpm test', 'nothing'],
    ['cd "$OTHER" && pnpm test', 'nothing'],
    ['cd - && pnpm test', 'nothing'],
    ['cd && pnpm test', 'nothing'],
    ['pushd web && popd && popd && pnpm test', 'nothing'],
    ['git worktree add /tmp/w main && cd /tmp/w && pnpm test', 'nothing'],
    ['git checkout main -- . && pnpm test', 'nothing'],
    ['git switch main && pnpm test', 'nothing'],
    ['git restore . && pnpm test', 'nothing'],
    ['git stash && pnpm test && git stash pop', 'nothing'],
    ['git stash; pnpm test; git stash pop', 'nothing'],
    ['pnpm --dir /tmp/empty test', 'nothing'],
    ['pnpm --dir=/tmp/empty test', 'nothing'],
    ['pnpm -C /tmp/empty test', 'nothing'],
    ['pnpm -C/tmp/empty test', 'nothing'],
    ['npm --prefix /tmp/empty test', 'nothing'],
    ['env -C /tmp/empty pnpm test', 'nothing'],
    ['yarn --cwd ../other test', 'nothing'],
    // In a script: what came before it on the line counts there too.
    ['cd /tmp && bash -c "pnpm test"', 'nothing'],
    ['bash -c "cd /tmp && pnpm test"', 'nothing'],
    ["bash -lc 'exit 0; pnpm test'", 'nothing'],
    // In the body of an `if` or a loop: it may not run, and the line still ends with 0.
    ['if false; then pnpm test; fi', 'fail'],
    ['while false; do pnpm test; done', 'fail'],
  ];
  it.each(LINES)('%j', (line, tells) => {
    const found = checksIn(line, null, place);
    expect(found.at(-1)!.tells).toBe(tells);
    // A 0 from the line never reads as a pass.
    expect(readResult(found.at(-1)!.tells, true).ok).toBeNull();
    // Nor where the place is not known.
    expect(saysPass(checksIn(line).at(-1)!.tells), line).toBe(false);
  });

  it('other checks of the same kind: other code', () => {
    for (const line of ['make -C /tmp/empty test', 'cargo test --manifest-path /tmp/x/Cargo.toml'])
      expect(
        checksIn(line, null, place).map((c) => c.tells),
        line,
      ).toEqual(['nothing']);
  });

  /** [line, what its exit code tells of each check in it] */
  const KEPT: [string, CheckTells[]][] = [
    // Handled before, as the review found: a hidden result is no pass, a failure still counts.
    ['pnpm test || true', ['fail']],
    ['pnpm test; exit 0', ['fail']],
    ['pnpm test\nexit 0', ['fail']],
    ['pnpm test & wait', ['fail']],
    ['pnpm test | tail', ['fail']],
    // A guard hands a failure on: what follows it ran only when it passed.
    ['pnpm lint || exit 1; pnpm test', ['pass', 'pass']],
    ['pnpm lint || exit 1 && pnpm test', ['pass', 'pass']],
    ['pnpm build || true && pnpm test', ['nothing', 'both']],
    ['sh -c "exit 0" && pnpm test', ['both']],
    // Inside the repository, and back.
    ['cd web && pnpm test', ['both']],
    ['cd web && cd .. && pnpm test', ['both']],
    ['cd /work/api/web && pnpm test', ['both']],
    ['cd "$(git rev-parse --show-toplevel)" && pnpm test', ['both']],
    ['pushd web && pnpm test && popd', ['both']],
    ['pnpm --dir web test', ['both']],
    ['make -C web test', ['both']],
    ['git stash list && pnpm test', ['both']],
    ['git status && pnpm test', ['both']],
    ['pnpm test && git push', ['pass']],
  ];
  it.each(KEPT)('%j', (line, tells) => {
    expect(checksIn(line, null, place).map((c) => c.tells)).toEqual(tells);
  });

  it('from a folder inside the repository, `..` stays in it; from its root, it leaves', () => {
    const line = 'cd .. && pnpm test';
    expect(checksIn(line, null, { cwd: '/work/api/web', root: '/work/api' })[0]!.tells).toBe(
      'both',
    );
    expect(checksIn(line, null, place)[0]!.tells).toBe('nothing');
    // Where nothing is known, `..` may leave it.
    expect(checksIn(line)[0]!.tells).toBe('nothing');
    expect(checksIn('cd web && cd .. && pnpm test')[0]!.tells).toBe('both');
  });

  it('a folder reached through a link, with its root as git names it: what is known is the folder', () => {
    // git names the real path; the session wrote the folder through a link.
    const linked = { cwd: '/home/ann/api', root: '/data/ann/api' };
    expect(checksIn('cd web && pnpm test', null, linked)[0]!.tells).toBe('both');
    expect(checksIn('cd /tmp && pnpm test', null, linked)[0]!.tells).toBe('nothing');
  });

  it('keeps the whole line with each check, as it was typed', () => {
    const line = 'cd web && pnpm lint && pnpm test 2>&1 | tail -5';
    expect(checksIn(`  ${line}\n`).map((c) => [c.command, c.line])).toEqual([
      ['pnpm lint', line],
      ['pnpm test', line],
    ]);
    expect(checksIn("bash -lc 'pnpm test'")[0]!.line).toBe("bash -lc 'pnpm test'");
  });

  it('agrees with hidesResult and checkKind on the command they judge', () => {
    for (const [line] of LINES) expect(hidesResult(line), line).toBe(true);
  });
});

describe('what a line says of one command in it (0.36)', () => {
  const CHECK = 'pnpm test imports';
  const says = (line: string, passed: boolean | null, printed = '', cwd = '/work/api') =>
    resultOf(line, CHECK, passed, { cwd, root: '/work/api' }, printedCodes(line, printed));
  it.each<[string, boolean | null, string, boolean | null]>([
    ['pnpm test imports', true, '', true],
    ['pnpm test imports', false, '', false],
    ['cd /work/api && pnpm test imports', false, '', false],
    ['CI=1 pnpm test imports', true, '', null],
    ['pnpm test imports --watch', true, '', null],
    ['pnpm test imports; pnpm lint', true, '', null],
    ['pnpm lint && pnpm test imports', true, '', true],
    ['pnpm lint && pnpm test imports', false, '', null],
    ['pnpm test imports | tail -5', true, 'ok', null],
    // Its own code, printed by the line.
    ['pnpm test imports; echo "exit=$?"', null, 'x\nexit=0', true],
    ['pnpm test imports; echo "exit=$?"', null, 'x\nexit=2\n', false],
    ['pnpm test imports >/dev/null 2>&1; echo $?', null, '1', false],
    ['pnpm test imports; echo "exit=$?"; pnpm lint; echo "exit=$?"', null, 'exit=1\nexit=0', false],
    ['pnpm lint; echo "exit=$?"; pnpm test imports; echo "exit=$?"', null, 'exit=1\nexit=0', true],
    ['pnpm test imports 2>&1 | tail -5; echo "exit=${PIPESTATUS[0]}"', null, 'exit=0', true],
    ['cd /work/api && pnpm test imports; echo "exit=$?"', null, 'exit=1', false],
    // Another command's, or nobody can say whose.
    ['pnpm test imports 2>&1 | tail -5; echo "exit=$?"', null, 'exit=0', null],
    ['pnpm test imports; pnpm lint; echo "exit=$?"', null, 'exit=0', null],
    ['pnpm lint && pnpm test imports; echo "exit=$?"', null, 'exit=1', null],
    ['pnpm test imports; echo "exit=$?"', null, 'exit=0\nexit=1', null],
    ['pnpm test imports; echo "exit=$?"', null, 'all is well', null],
    ["pnpm test imports; echo 'exit=$?'", null, 'exit=$?', null],
    ['cd ../web && pnpm test imports; echo "exit=$?"', null, 'exit=0', null],
    ['cd web && pnpm test imports; echo "exit=$?"', null, 'exit=0', null],
    ['true || pnpm test imports; echo "exit=$?"', null, 'exit=0', null],
    ['if false; then pnpm test imports; echo "exit=$?"; fi', null, 'exit=0', null],
  ])('%s, exit %s, printed %j: %s', (line, passed, printed, said) =>
    expect(says(line, passed, printed)).toBe(said),
  );
  it('in a folder below the repository it is another check', () => {
    expect(says(CHECK, true, '', '/work/api/web')).toBeNull();
  });
  it('reads any text without throwing', () => {
    for (const line of ['; echo $?', 'echo $?', '$?', 'echo "$?', '| ; echo ${PIPESTATUS[0]}', ''])
      expect(() => says(line, null, '0')).not.toThrow();
  });
});
