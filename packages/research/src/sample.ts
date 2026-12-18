import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { UserError } from '@mypi/shared';
import { run } from './process.js';

/**
 * The sample project (0.32, STEP6 R8): a tiny Node project with real tests and one plainly slow
 * function, for a first run when no repository of one's own is at hand. `mypi try --sample`
 * copies it to ~/mypi-sample as a fresh git repository. It needs no build and no packages.
 */
export const SAMPLE_MARK = '.mypi/sample';
export const SAMPLE_SPEC = 'speed';

const DUPES = `/**
 * The addresses that appear more than once in a list, in the order their second copy appears.
 * Case and spaces around an address do not count, and each address is listed once.
 */
export function findDuplicates(emails) {
  const seen = [];
  const duplicates = [];
  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    if (seen.includes(email)) {
      if (!duplicates.includes(email)) duplicates.push(email);
    } else {
      seen.push(email);
    }
  }
  return duplicates;
}
`;

const TESTS = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDuplicates } from '../src/dupes.js';

test('finds each address that appears more than once', () => {
  assert.deepEqual(findDuplicates(['a@x.io', 'b@x.io', 'a@x.io', 'c@x.io', 'b@x.io']), [
    'a@x.io',
    'b@x.io',
  ]);
});

test('lists an address once, however many copies it has', () => {
  assert.deepEqual(findDuplicates(['a@x.io', 'a@x.io', 'a@x.io', 'a@x.io']), ['a@x.io']);
});

test('keeps the order in which the second copies appear', () => {
  assert.deepEqual(findDuplicates(['c@x.io', 'b@x.io', 'a@x.io', 'a@x.io', 'c@x.io', 'b@x.io']), [
    'a@x.io',
    'c@x.io',
    'b@x.io',
  ]);
});

test('ignores case and spaces around an address', () => {
  assert.deepEqual(findDuplicates(['Ann@Example.com', '  ann@example.com ']), ['ann@example.com']);
});

test('finds nothing in a list without copies, or in an empty one', () => {
  assert.deepEqual(findDuplicates(['a@x.io', 'b@x.io', 'c@x.io']), []);
  assert.deepEqual(findDuplicates([]), []);
});

test('agrees with a plain count on a larger list', () => {
  const emails = Array.from({ length: 3000 }, (_, i) => \`user\${(i * 7919) % 2000}@example.com\`);
  const counts = new Map();
  const expected = [];
  for (const email of emails) {
    counts.set(email, (counts.get(email) ?? 0) + 1);
    if (counts.get(email) === 2) expected.push(email);
  }
  assert.deepEqual(findDuplicates(emails), expected);
});
`;

const BENCH = `// Times findDuplicates on 30,000 addresses and prints the milliseconds it took (lower is better).
import { findDuplicates } from './src/dupes.js';

let seed = 42;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const emails = Array.from(
  { length: 30000 },
  () => \`User\${Math.floor(random() * 20000)}@Example.com\`,
);
findDuplicates(emails.slice(0, 500));
const started = performance.now();
const found = findDuplicates(emails);
const ms = performance.now() - started;
if (found.length !== 8485) throw new Error(\`Expected 8485 duplicates, found \${found.length}.\`);
console.log(ms.toFixed(1));
`;

const SPEC = `# Goal
Make \`findDuplicates\` in src/dupes.js faster. It must return the same addresses in the same order: the tests check it.

# Metric
command: node bench.mjs
parse: last-number
direction: minimize
name: bench ms

# Check
command: node --test

# Scope
editable: src/**
read-only: test/**, bench.mjs, package.json, .mypi/research/speed/**
network: on

# Budget
experiments: 10   hours: 0.5   agents: 2   plateau: 6
experiment timeout: 10m   metric timeout: 2m

# Ideas
- Look at how the function remembers the addresses it has seen.
- Keep the order of the result: the tests check it.
`;

const README = `# MyPi's sample project

A tiny project with tests and one slow function, \`findDuplicates\` in src/dupes.js. MyPi made it
so you can watch a first run without a repository of your own.

- \`node --test\` runs the tests.
- \`node bench.mjs\` prints how many milliseconds the function takes on 30,000 addresses.
- \`.mypi/research/speed.md\` is a run spec: make the function faster, with the tests as the check.

Start a run here with \`mypi try\`, or with \`mypi research run speed\`. Delete this folder whenever
you like.
`;

/** The sample's files, by path. */
export const SAMPLE_FILES: Record<string, string> = {
  'package.json': `${JSON.stringify(
    {
      name: 'mypi-sample',
      version: '1.0.0',
      private: true,
      description: "MyPi's sample project: one slow function and its tests.",
      type: 'module',
      scripts: { test: 'node --test', bench: 'node bench.mjs' },
    },
    null,
    2,
  )}\n`,
  'README.md': README,
  'src/dupes.js': DUPES,
  'test/dupes.test.js': TESTS,
  'bench.mjs': BENCH,
  [`.mypi/research/${SAMPLE_SPEC}.md`]: SPEC,
  [SAMPLE_MARK]: "This folder is MyPi's sample project (mypi try --sample).\n",
};

/**
 * Write the sample into `dir` as a fresh git repository with one commit. A folder that is there
 * already is used again when it is an earlier sample; any other folder with files is refused.
 */
export async function createSample(dir: string): Promise<{ dir: string; created: boolean }> {
  if (existsSync(dir) && readdirSync(dir).length) {
    if (existsSync(join(dir, SAMPLE_MARK)) && existsSync(join(dir, '.git')))
      return { dir, created: false };
    throw new UserError(
      `${dir} already exists and is not MyPi's sample.`,
      'Move it away, then try again.',
    );
  }
  for (const [path, content] of Object.entries(SAMPLE_FILES)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  // A fresh home has no git identity, and the person's own settings must not sign or hook it.
  const git = async (...args: string[]) => {
    const result = await run(
      'git',
      [
        '-c',
        'user.name=MyPi',
        '-c',
        'user.email=mypi@localhost',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: dir, timeout: 60_000 },
    );
    if (result.code !== 0)
      throw new UserError(
        `Could not make the sample's git repository: ${(result.stderr || result.stdout).trim()}`,
      );
  };
  await git('init', '-q');
  await git('symbolic-ref', 'HEAD', 'refs/heads/main');
  await git('add', '-A');
  await git('commit', '-q', '-m', "MyPi's sample project");
  return { dir, created: true };
}
