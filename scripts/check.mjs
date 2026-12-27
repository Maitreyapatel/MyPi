// Everything a change has to pass (`pnpm check`): the build first, then types, lint, format, docs, words and
// colours beside the tests. It prints the time of each step and the slowest test files.
//   pnpm check            all of it, unless this exact code passed today; only words changed: a short check
//   pnpm check --again    all of it, also when it passed
//   pnpm check:quick      while working: types, and lint, format and tests for what changed. No note, no push
//   pnpm check --rounds N    only the tests, N times over: is one of them unreliable? No note
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  changedHere,
  codeIn,
  passed,
  passedButForWords,
  runRounds,
  runSteps,
  scratch,
  summary,
  testReport,
  testsFor,
  whatFailed,
  writePass,
} from './checks.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const has = (flag) => process.argv.includes(flag);
const { name } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const node = (script, ...args) => ['node', `scripts/${script}`, ...args];
const vitest = (...args) => ['pnpm', 'exec', 'vitest', 'run', ...args];
const began = Date.now();
const at = (when) => new Date(when).toTimeString().slice(0, 5);

const TYPES = { name: 'types', run: ['pnpm', 'typecheck'] };
const WORDS = [
  { name: 'docs', run: node('check-docs.mjs') },
  { name: 'style', run: node('check-style.mjs') },
];
const BUILD = { name: 'build', run: ['pnpm', 'build'] };
// The tests start the program that was just built: what a release holds.
const built = { MYPI_TEST_BUILT: '1' };
const REPO = { name: 'repository tests', run: ['pnpm', 'test:repo'], after: ['build'] };

function finish(result, tests) {
  summary(result.took, tests, (Date.now() - began) / 1000);
  if (!result.failed.length) return true;
  whatFailed(result);
  process.exitCode = 1;
  return false;
}

/** While working: the tests of the packages that changed. The slow ones, tests/e2e and tests/sessions, wait. */
async function quick() {
  const files = changedHere(root);
  const code = files.filter((file) => /\.(ts|tsx|mjs|js)$/.test(file));
  const tests = testsFor(files, { apps: 'tests/app/' });
  const report = testReport();
  const steps = [TYPES, ...WORDS];
  // Some tests open the page, or start the program, as it was built. It has types of its own, too.
  const never = !existsSync(resolve(root, 'apps/mypi/dist/main.js'));
  const page = code.some((file) => file.startsWith('apps/web/'));
  if (never) steps.push(BUILD);
  else if (page) steps.push({ ...BUILD, run: ['pnpm', '--filter', './apps/web', 'build'] });
  const after = never || page ? ['build'] : [];
  if (code.length) steps.push({ name: 'lint', run: ['pnpm', 'exec', 'eslint', ...code] });
  if (files.length)
    steps.push({
      name: 'format',
      run: ['pnpm', 'exec', 'prettier', '--check', '--ignore-unknown', ...files],
    });
  if (files.some((file) => /^(scripts|bin|tests\/repository)\//.test(file)))
    steps.push({ name: 'repository tests', run: ['pnpm', 'test:repo'], after });
  if (tests.length)
    steps.push({
      name: 'tests',
      live: true,
      after,
      env: { TMPDIR: scratch() },
      run: vitest(...report.args, ...tests),
    });
  console.log(
    tests.length ? `The tests of what changed: ${tests.join(' ')}` : 'No tests for this.',
  );
  finish(await runSteps(root, steps), report.read(root));
}

async function full() {
  const code = codeIn(root);
  const before = !has('--again') && code.clean && passed(name, code.tree);
  if (before) {
    console.log(
      `This exact code passed the full check at ${at(before.at)}. \`pnpm check --again\` runs it once more.`,
    );
    return;
  }
  const words = !has('--again') && passedButForWords(root, name);
  const report = testReport();
  const format = { name: 'format', run: ['pnpm', 'format:check'] };
  if (words)
    console.log(`Only words changed since the full check at ${at(words.at)}: a short check.`);
  const steps = words
    ? [
        BUILD,
        format,
        ...WORDS,
        REPO,
        {
          name: 'tests',
          live: true,
          after: ['build'],
          env: { ...built, TMPDIR: scratch() },
          run: vitest(...report.args, 'tests/docs'),
        },
      ]
    : [
        BUILD,
        TYPES,
        { name: 'lint', run: ['pnpm', 'lint'] },
        format,
        ...WORDS,
        { name: 'colours', run: ['pnpm', 'check:colours'] },
        REPO,
        {
          name: 'tests',
          live: true,
          after: ['build'],
          env: { ...built, TMPDIR: scratch() },
          run: vitest(...report.args),
        },
      ];
  const result = await runSteps(root, steps);
  const tests = report.read(root);
  if (!finish(result, tests)) return;
  const now = codeIn(root);
  if (!code.clean || !now.clean || now.tree !== code.tree) {
    console.log('The folder holds changes that are not committed, so this pass is not noted.');
    return;
  }
  writePass(name, {
    ...code,
    with: {},
    at: Date.now(),
    // A pass for words alone counts as long as the full one it stands on.
    ...(words ? { full: words.at } : {}),
    seconds: Math.round((Date.now() - began) / 1000),
    tests: tests && { passed: tests.passed, skipped: tests.skipped },
  });
}
const rounds = process.argv.indexOf('--rounds');
if (rounds > 0) {
  const run = (args) => vitest(...args);
  if (!(await runRounds(root, Number(process.argv[rounds + 1]), { env: built, run })))
    process.exitCode = 1;
} else await (has('--quick') ? quick() : full());
