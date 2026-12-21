// `mypi evidence` (0.33, STEP1 E2): the card of the work on this branch, from the command line,
// through a real background service. A Pi session ran the tests here; nothing leaves the computer.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import { parseSpec, reportForPullRequest, reportMarkdown, TaskStore } from '@mypi/research';
import {
  cardText,
  contextDirs,
  mypiPaths,
  pickContext,
  readCard,
  type EvidenceV1,
} from '@mypi/shared';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { spec } from '../helpers/research.js';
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
  // A change after the check makes it partial once committed, and names the file. Before, it
  // is only in the folder, and no pull request holds it (0.33).
  writeFileSync(join(repo, 'src/due.ts'), 'export const due = 3;\n');
  try {
    const folder = JSON.parse(await mypi(env, repo, 'evidence', '--json')) as { why: string[] };
    expect(folder.why).toEqual([]);
    git(repo, 'commit', '-q', '-am', 'later');
    const later = JSON.parse(await mypi(env, repo, 'evidence', '--json')) as { why: string[] };
    expect(later.why).toEqual(['files-changed']);
    expect(await mypi(env, repo, 'evidence')).toContain(
      '**1 file changed after the check:** `src/due.ts`.',
    );
  } finally {
    git(repo, 'reset', '-q', '--hard', head);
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

test('research pr opens a draft with the run’s card first and its report folded away', async () => {
  // The run's result, on its own branch from main.
  const base = git(repo, 'rev-parse', 'main');
  git(repo, 'checkout', '-q', '-b', 'mypi/speed', 'main');
  writeFileSync(join(repo, 'bench.json'), '{"workers": 4}\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'four workers');
  const best = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'ann/due');
  const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
  let report: string;
  try {
    const store = new TaskStore(db);
    store.create({
      id: 'speed-1',
      name: 'speed',
      project: null,
      repo,
      specPath: '.mypi/research/speed.md',
      specHash: 'h',
      spec: parseSpec(spec('experiments: 1   agents: 1'), join(repo, '.mypi/research/speed.md')),
      kind: 'optimize',
      isolation: 'worktree',
      direction: 'minimize',
    });
    store.update('speed-1', {
      state: 'done',
      branch: 'mypi/speed',
      baseCommit: base,
      bestCommit: best,
      baseline: 412,
      best: 338,
      kept: 1,
      confirmation: {
        pairs: [
          [412, 338],
          [410, 340],
          [414, 336],
        ],
        effect: 74,
        relative: 18,
        ci: [70, 78],
        verdict: 'confirmed',
        note: null,
        line: '412 → 338 (-18% ± 1%, 95% CI, 3 pairs): confirmed',
        commit: best,
        baseCommit: base,
      },
      ended: Date.now(),
    });
    report = reportMarkdown(store.get('speed-1')!, store.experiments('speed-1'), {
      diffStat: '',
      lessons: [],
      nextIdeas: [],
    });
  } finally {
    db.close();
  }
  const paths = mypiPaths(env);
  const research = contextDirs(paths, pickContext(paths)!.id, env).research;
  mkdirSync(join(research, 'speed-1'), { recursive: true });
  writeFileSync(join(research, 'speed-1', 'report.md'), report);
  // The person's own git and gh, as stand-ins: a push is only noted, and gh keeps what it was given.
  const bin = join(dir.path, 'bin');
  const log = join(dir.path, 'log');
  mkdirSync(bin);
  mkdirSync(log);
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\nif [ "$1" = push ]; then echo "$*" >> '${log}/git.log'; exit 0; fi\nexec '${realGit}' "$@"\n`,
  );
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(join(log, 'gh.json'))}, JSON.stringify(process.argv.slice(2)));\n`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);
  await mypi({ ...env, PATH: `${bin}:${env.PATH}` }, repo, 'research', 'pr', 'speed');

  expect(readFileSync(join(log, 'git.log'), 'utf8')).toBe('push -u origin mypi/speed\n');
  const args = JSON.parse(readFileSync(join(log, 'gh.json'), 'utf8')) as string[];
  expect(args.slice(0, 7)).toEqual([
    'pr',
    'create',
    '--draft',
    '--head',
    'mypi/speed',
    '--title',
    'research: speed (score 412 → 338)',
  ]);
  expect(args[7]).toBe('--body');
  const body = args[8]!;
  // The card, judged against the branch as it is pushed: the very commit the run confirmed.
  expect(body).toMatch(/^<!-- mypi-evidence v1 -->\n### MyPi evidence: complete\n/);
  expect(body).toContain(`Covers commit \`${best.slice(0, 7)}\`.`);
  expect(readCard(body)).toMatchObject({
    source: 'run',
    ref: 'speed',
    covers: { commit: best, total: 1 },
    relied: { shared: [] },
  });
  // Then the report, folded away, without the chart and the names of local files.
  expect(body).toContain(
    `\n<details><summary>Full report</summary>\n\n${reportForPullRequest(report)}\n\n</details>\n`,
  );
  expect(body.endsWith('</details>\n')).toBe(true);
  expect(body).not.toContain('chart.svg');
  expect(body).not.toContain('results.tsv');
});
