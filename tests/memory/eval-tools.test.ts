import { afterEach, beforeEach, expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import * as memoryLib from '@mypi/memory';
import * as sharedLib from '@mypi/shared';
import type { JudgeReport, LearningReplay, LoggedUse, ReplayResult } from '@mypi/memory';
import { mypi, ROOT, testEnv } from '../helpers/cli.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { HashEmbedder } from '../helpers/hash-embedder.js';
import { git, tempDir } from '../helpers/tmp.js';

// 0.27: the memory eval tools in evals/memory, on a made-up memory: no model, no private data.
interface Meta {
  commit: string | null;
  version: string;
  end: string;
  judgeModel: string | null;
  learningModel: string | null;
}
interface Report {
  meta: Meta;
  cases: number;
  agents: { agent: string; prompts: number }[];
  logged: LoggedUse[];
  judged: JudgeReport | null;
  learning?: LearningReplay;
}
type Deps = { lib: unknown; embedder?: unknown; llm?: unknown };
interface Tools {
  runEval(options: Record<string, unknown>, deps: Deps): Promise<Report>;
  audit(vault: string): Record<string, unknown>;
  buildSynthetic(dir: string, deps: Deps): Promise<{ end: string; ids: Record<string, number> }>;
  END: string;
}
const tool = (name: string) =>
  import(pathToFileURL(join(ROOT, 'evals', 'memory', name)).href) as Promise<Tools>;
const lib = { memory: memoryLib, shared: sharedLib };
const deps = { lib, embedder: new HashEmbedder() };
const DAY = 86_400_000;
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const use = (agent: string, counts: Partial<LoggedUse>): LoggedUse => ({
  agent,
  recalls: 0,
  shown: 0,
  cited: 0,
  applied: 0,
  searches: 0,
  found: 0,
  foundCited: 0,
  ...counts,
});

let dir: Awaited<ReturnType<typeof tempDir>>;
let vault: string;
let ids: Record<string, number>;
let END: string;
let before: string;
let runEval: Tools['runEval'];
beforeEach(async () => {
  dir = await tempDir('mypi-eval-tools-');
  vault = join(dir.path, 'home', 'MyPi', 'Personal');
  ({ runEval } = await tool('run.mjs'));
  const synthetic = await tool('synthetic.mjs');
  ({ END } = synthetic);
  ({ ids } = await synthetic.buildSynthetic(vault, deps));
  before = sha(join(vault, 'mypi.sqlite'));
});
afterEach(async () => {
  // Whatever a tool did, the memory it was given is as it was: no migration, no rows, no sidecars.
  expect(sha(join(vault, 'mypi.sqlite'))).toBe(before);
  expect(readdirSync(vault).filter((name) => name.startsWith('mypi.sqlite'))).toEqual([
    'mypi.sqlite',
  ]);
  await dir.cleanup();
});

test('the runner replays each message as of when it was typed, up to the end it is given', async () => {
  const out = join(dir.path, 'out', 'run.json');
  const report = await runEval({ vault, end: END, out }, deps);
  expect(report.meta).toMatchObject({
    commit: git(ROOT, 'rev-parse', 'HEAD'),
    version: (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Meta).version,
    end: END,
    days: 14,
    hookBrief: 'prompt',
    embedder: 'hash-bow-2048',
    judgeModel: null,
    learningModel: null,
  });
  // Not the session from 40 days before, not the message typed after the end.
  expect(report.cases).toBe(6);
  expect(report.agents.map((a) => [a.agent, a.prompts]).sort()).toEqual([
    ['claude-code', 2],
    ['codex', 1],
    ['pi', 3],
  ]);
  const { results } = JSON.parse(readFileSync(out, 'utf8')) as { results: ReplayResult[] };
  const notes = (prompt: string) => results.find((r) => r.prompt.startsWith(prompt))!.notes;
  expect(notes('how do I run the pear integration suite')).toContain(ids.pears);
  expect(notes('the pear importer times out')).toContain(ids.batches);
  expect(notes('where are prices kept')).toContain(ids.cents);
  // Short follow-ups get nothing, and a retired note never comes.
  expect(notes('thanks')).toEqual([]);
  expect(notes('yes do it')).toEqual([]);
  expect(results.flatMap((r) => r.notes)).not.toContain(ids.port);
  // The note about the apple importer was learned three days after this was asked.
  expect(notes('what does the apple importer need')).not.toContain(ids.region);
  // The recall log for the same days: sessions never read take their agent from their id, and
  // searches are counted apart from what MyPi showed unasked. A research run's search (0.33) is
  // the agent `research`: it adds to no number of a person's agent, and it is never "unknown".
  expect(report.logged).toEqual([
    use('claude-code', { recalls: 1, shown: 3, applied: 1, searches: 1, found: 2, foundCited: 1 }),
    use('codex', { recalls: 1, shown: 1, searches: 1, found: 1, foundCited: 1 }),
    use('pi', { recalls: 1, shown: 2, cited: 1 }),
    use('research', { searches: 1, found: 2, foundCited: 1 }),
    use('unknown', { recalls: 1, shown: 2 }),
  ]);

  // Two days later the same question was asked again, and by then the note was known.
  const later = join(dir.path, 'out', 'later.json');
  const end = new Date(Date.parse(END) + 2 * DAY).toISOString();
  expect((await runEval({ vault, end, out: later }, deps)).cases).toBe(7);
  const asked = (JSON.parse(readFileSync(later, 'utf8')) as { results: ReplayResult[] }).results;
  expect(asked.find((r) => r.at > Date.parse(END))!.notes).toContain(ids.region);
});

test('--review first flags notes as the daily job would at the end, so replay ranks with them (0.30)', async () => {
  // A copy where the lesson about batches was shown unasked often, never used, for two months.
  const copy = join(dir.path, 'copy');
  mkdirSync(copy);
  copyFileSync(join(vault, 'mypi.sqlite'), join(copy, 'mypi.sqlite'));
  const db = memoryLib.openDb(join(copy, 'mypi.sqlite'));
  const old = Date.parse(END) - 61 * DAY;
  db.prepare(
    `UPDATE items SET injected = 12, use_count = 0, cited = 0, applied = 0, helpful = 0, votes = 0,
       last_used = NULL, created = ?, updated = ? WHERE id = ?`,
  ).run(old, old, ids.batches!);
  db.close();
  const flagged = async (review: boolean) => {
    const out = join(dir.path, 'out', `review-${review}.json`);
    const report = await runEval({ vault: copy, end: END, out, review }, deps);
    const { results } = JSON.parse(readFileSync(out, 'utf8')) as { results: ReplayResult[] };
    const asked = results.find((r) => r.prompt.startsWith('the pear importer times out'))!;
    expect(asked.notes).toContain(ids.batches);
    return { review: (report.meta as Meta & { review: unknown }).review, flagged: asked.flagged };
  };
  expect(await flagged(false)).toEqual({ review: null, flagged: [] });
  const after = await flagged(true);
  expect(after.review).toMatchObject({ unused: 1 });
  expect(after.flagged).toContain(ids.batches);
});

test('the judge asks the model once per message; its verdicts are saved by the vault and reused', async () => {
  const helpful = [ids.pears, ids.batches, ids.cents];
  const llm = fakeLlm([JSON.stringify({ helpful })]);
  const first = await runEval({ vault, end: END, judge: true, max: 10 }, { ...deps, llm });
  // Four of the six messages say enough to judge.
  expect(first.judged).toMatchObject({ model: 'fake/model', judged: 4, calls: 4 });
  expect(first.meta.judgeModel).toBe('fake/model');
  expect(first.judged!.precision).toBeGreaterThan(0);
  expect(first.judged!.precision).toBeLessThan(1);
  expect(first.judged!.noise.map((n) => n.id)).not.toContain(ids.pears);
  const cache = readFileSync(join(vault, 'eval', 'judged.jsonl'), 'utf8');
  expect(cache).toContain(`"note":${ids.pears},"helpful":true,"model":"fake/model"`);
  const again = await runEval({ vault, end: END, judge: true, max: 10 }, { ...deps, llm });
  expect(again.judged).toMatchObject({ judged: 4, calls: 0, precision: first.judged!.precision });
  expect(llm.calls).toHaveLength(4);
});

test('learning again reads the session file and reports what it would add', async () => {
  const llm = fakeLlm([
    JSON.stringify({
      ops: [
        {
          op: 'add',
          kind: 'project',
          type: 'fact',
          text: 'The pear suite needs the orchard database on port 5433.',
          quote: 'The suite needs the orchard database on port 5433',
        },
      ],
      episode: { summary: 'Asked how to run the pear suite.' },
    }),
  ]);
  const report = await runEval({ vault, end: END, learning: true }, { ...deps, llm });
  expect(report.meta).toMatchObject({ end: END, learningModel: 'fake/model' });
  // Only one session has a file to read; the session that went on after the end is left out.
  expect(report.learning).toMatchObject({ sessions: 1, windows: 1, calls: 1 });
  expect(report.learning!.added.map((a) => a.text)).toEqual([
    'The pear suite needs the orchard database on port 5433.',
  ]);
  expect(llm.calls[0]!.user).toContain('pear integration suite');
});

test('the audit counts notes, recalls and searches per agent, from the command line too', async () => {
  const { audit } = await tool('audit.mjs');
  const counts = {
    // `batches` is cited by the run alone: a run's citation counts for the note.
    notes: { active: 6, used: 4, cited: 4, applied: 1 },
    // What MyPi showed unasked is what it was before a run searched (0.33).
    recalls: { rows: 5, shown: 9, cited: 2, applied: 1 },
    searches: { rows: 3, found: 5, cited: 3 },
    agents: [
      {
        ...use('claude-code', {
          recalls: 1,
          shown: 3,
          applied: 1,
          searches: 1,
          found: 2,
          foundCited: 1,
        }),
        unread: 0,
      },
      // One of its rows is under an id its MCP server made up before 0.27; no session was read.
      {
        ...use('codex', { recalls: 1, shown: 1, searches: 1, found: 1, foundCited: 1 }),
        unread: 1,
      },
      { ...use('pi', { recalls: 2, shown: 3, cited: 2 }), unread: 0 },
      // A run has no transcript to read: its row is under its own name, and never "unread".
      { ...use('research', { searches: 1, found: 2, foundCited: 1 }), unread: 0 },
      { ...use('unknown', { recalls: 1, shown: 2 }), unread: 1 },
    ],
  };
  expect(audit(vault)).toMatchObject({ meta: { schema: memoryLib.SCHEMA_VERSION }, ...counts });
  const { stdout } = await promisify(execFile)(process.execPath, [
    join(ROOT, 'evals', 'memory', 'audit.mjs'),
    '--vault',
    vault,
  ]);
  expect(JSON.parse(stdout)).toMatchObject(counts);

  // A memory from before 0.26 has no `applied` column: read as it is, and left as it is.
  const old = join(dir.path, 'mypi-0.23.0.sqlite');
  copyFileSync(join(ROOT, 'tests', 'fixtures', 'vault', 'mypi-0.23.0.sqlite'), old);
  const was = sha(old);
  expect(audit(old)).toMatchObject({
    meta: { schema: 17 },
    recalls: { applied: 0 },
    searches: { rows: 0 },
  });
  expect(sha(old)).toBe(was);
  expect(readdirSync(dir.path).filter((name) => name.startsWith('mypi-0.23.0'))).toEqual([
    'mypi-0.23.0.sqlite',
  ]);
});

test('mypi memory eval --replay --until gives the numbers the runner gives', async () => {
  const env = testEnv(dir.path);
  await mypi(env, dir.path, 'setup');
  await mypi(env, dir.path, 'daemon', 'stop');
  // What changed the file was MyPi opening its own memory, not a tool.
  before = sha(join(vault, 'mypi.sqlite'));
  const cli = JSON.parse(
    await mypi(env, dir.path, 'memory', 'eval', '--replay', '--until', END, '--json'),
  ) as Report & { until: string };
  // The command has no search model in this home, so the runner gets none either.
  const report = await runEval({ vault, end: END }, { lib, embedder: null });
  expect(cli.until).toBe(END);
  expect({ cases: cli.cases, agents: cli.agents, logged: cli.logged }).toEqual({
    cases: report.cases,
    agents: report.agents,
    logged: report.logged,
  });
  expect(cli.cases).toBe(6);
  await expect(
    mypi(env, dir.path, 'memory', 'eval', '--replay', '--until', 'someday'),
  ).rejects.toThrow(/--until takes a time/);
  await expect(
    mypi(env, dir.path, 'memory', 'eval', '--replay', '--until', '2025-01-01T00:00:00Z'),
  ).rejects.toThrow(/No messages from the 14 days before 2025-01-01T00:00:00.000Z/);
}, 60_000);
