// Everything a change has to pass (`pnpm check`): the build first, then types, lint, format, docs, words and
// colours beside the tests. It prints the time of each step and the slowest test files.
//   pnpm check            all of it, unless this exact code passed today; only words changed: a short check
//   pnpm check --again    all of it, also when it passed
//   pnpm check:quick      while working: types, and lint, format and tests for what changed. No note, no push
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  changedSince,
  codeIn,
  passed,
  passedButForWords,
  runSteps,
  scratch,
  summary,
  testReport,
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
const built = () => ({ MYPI_TEST_BUILT: '1', TMPDIR: scratch() });
const REPO = { name: 'repository tests', run: ['pnpm', 'test:repo'], after: ['build'] };

function finish({ took, failed, skipped }, tests) {
  summary(took, tests, (Date.now() - began) / 1000);
  if (!failed.length) return true;
  console.error(
    `\nFailed: ${failed.join(', ')}${skipped.length ? `. Not run: ${skipped.join(', ')}` : ''}.`,
  );
  process.exitCode = 1;
  return false;
}

/** While working: what the changes touch, without the slow tests in tests/e2e and tests/sessions. */
async function quick() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const main = ['origin/main', 'main'].find((ref) => {
    try {
      return git('rev-parse', '--verify', '--quiet', ref);
    } catch {
      return false;
    }
  });
  const files = changedSince(root, main ? git('merge-base', 'HEAD', main) : 'HEAD').filter((file) =>
    existsSync(resolve(root, file)),
  );
  const code = files.filter((file) => /\.(ts|tsx|mjs|js)$/.test(file));
  const report = testReport();
  const steps = [TYPES, ...WORDS];
  if (code.length) steps.push({ name: 'lint', run: ['pnpm', 'exec', 'eslint', ...code] });
  if (files.length)
    steps.push({
      name: 'format',
      run: ['pnpm', 'exec', 'prettier', '--check', '--ignore-unknown', ...files],
    });
  if (code.length)
    steps.push({
      name: 'tests',
      live: true,
      run: [
        'pnpm',
        'exec',
        'vitest',
        'related',
        '--run',
        '--passWithNoTests',
        ...report.args,
        '--exclude=tests/e2e/**',
        '--exclude=tests/sessions/**',
        ...code,
      ],
    });
  const result = await runSteps(root, steps);
  finish(result, report.read(root));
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
          env: built(),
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
        { name: 'tests', live: true, after: ['build'], env: built(), run: vitest(...report.args) },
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
await (has('--quick') ? quick() : full());
