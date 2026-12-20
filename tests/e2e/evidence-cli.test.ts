// `mypi evidence` (0.33, STEP1 E2): the card of the work on this branch, from the command line,
// through a real background service. A Pi session ran the tests here; nothing leaves the computer.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cardText,
  contextDirs,
  mypiPaths,
  pickContext,
  readCard,
  type EvidenceV1,
} from '@mypi/shared';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { git, gitRepo, tempDir, writeSession } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let env: Env;
let repo: string;
let head: string;

/** A shell call and its result, as Pi writes them. */
const ran = (command: string) => {
  const timestamp = new Date().toISOString();
  return [
    {
      type: 'message',
      id: 'a-1',
      timestamp,
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command } }],
      },
    },
    {
      type: 'message',
      id: 'r-1',
      timestamp,
      message: {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      },
    },
  ];
};

beforeAll(async () => {
  dir = await tempDir('mypi-evidence-cli-');
  env = testEnv(dir.path);
  repo = await gitRepo(join(dir.path, 'api'), { 'src/due.ts': 'export const due = 1;\n' });
  await mypi(env, repo, 'setup');
  git(repo, 'checkout', '-q', '-b', 'ann/due');
  writeFileSync(join(repo, 'src/due.ts'), 'export const due = 2;\n');
  git(repo, 'commit', '-qam', 'the fix');
  head = git(repo, 'rev-parse', 'HEAD');
  const paths = mypiPaths(env);
  const sessions = contextDirs(paths, pickContext(paths)!.id, env).sessions;
  await writeSession(sessions, 's-bob', repo, ran('pnpm test'));
}, 60_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

test('prints the card of the session that checked this branch, the same with --print', async () => {
  const card = await mypi(env, repo, 'evidence');
  expect(card).toMatch(/^<!-- mypi-evidence v1 -->\n### MyPi evidence: complete\n/);
  expect(card).toContain('| `pnpm test` | passed | after the last edit |');
  expect(card).toContain(
    `Covers 1 changed file, exactly as they are in commit \`${head.slice(0, 7)}\`.`,
  );
  const record = readCard(card);
  expect(record).toMatchObject({ source: 'session', ref: 's-bob', branch: 'ann/due' });
  // The same card; only the time the record was made differs.
  expect(cardText(await mypi(env, repo, 'evidence', '--print'))).toBe(cardText(card));
});

test('--json gives the word, its reasons and the record', async () => {
  const answer = JSON.parse(await mypi(env, repo, 'evidence', '--json')) as {
    status: string;
    why: string[];
    evidence: EvidenceV1;
  };
  expect(Object.keys(answer)).toEqual(['status', 'why', 'evidence']);
  expect(answer).toMatchObject({ status: 'complete', why: [] });
  expect(answer.evidence.covers).toMatchObject({ commit: head, total: 1 });
  // A change after the check makes it partial, and names the file.
  writeFileSync(join(repo, 'src/due.ts'), 'export const due = 3;\n');
  try {
    const later = JSON.parse(await mypi(env, repo, 'evidence', '--json')) as { why: string[] };
    expect(later.why).toEqual(['files-changed']);
    expect(await mypi(env, repo, 'evidence')).toContain(
      '**1 file changed after the check:** `src/due.ts`.',
    );
  } finally {
    git(repo, 'checkout', '-q', '--', 'src/due.ts');
  }
});

test('says why there is none, and what makes some; a run that does not exist is an error', async () => {
  git(repo, 'checkout', '-q', '-b', 'ann/other');
  try {
    expect(await mypi(env, repo, 'evidence')).toBe(
      'MyPi has no evidence of the work on this branch yet. Run a check here in an agent session, such as the tests, or start a run with `mypi research setup`.\n',
    );
    expect(JSON.parse(await mypi(env, repo, 'evidence', '--json'))).toEqual({
      status: 'none',
      why: ['no-check'],
      evidence: null,
    });
  } finally {
    git(repo, 'checkout', '-q', 'ann/due');
  }
  await expect(mypi(env, repo, 'evidence', '--run', 'nope')).rejects.toThrow('No run "nope".');
  await expect(mypi(env, repo, 'evidence', 'extra')).rejects.toThrow('Usage: mypi evidence');
});
