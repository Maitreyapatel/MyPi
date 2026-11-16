import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { addEpisode, evaluateRecall, Memory, type RecallCase } from '@mypi/memory';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { HashEmbedder } from '../helpers/hash-embedder.js';
import { OFF_TOPIC, SESSIONS, TASKS } from '../fixtures/memory-recall.js';

// Ten unrelated tasks in one folder, as in a benchmark: recall must bring each task's own notes and
// leave the others (and stale sessions) out.
const NOW = Date.UTC(2026, 10, 16, 12);
const DAY = 86_400_000;
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let project: string;
const notes = new Map<string, string[]>();
const sessions = new Map<string, string>();
beforeAll(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  repo = await gitRepo(join(dir.path, 'app'), { 'README.md': '# app' });
  memory = Memory.open({
    vault: join(dir.path, 'vault'),
    sessions: join(dir.path, 'sessions'),
    embedder: new HashEmbedder(),
  });
  project = memory.project(repo).id;
  memory.items.add(
    {
      kind: 'profile',
      type: 'preference',
      project: null,
      text: 'Prefers short answers.',
      source: 'test',
    },
    'test',
  );
  for (const task of TASKS)
    notes.set(
      task.key,
      task.notes.map(
        (text) =>
          `m:${memory.items.add({ kind: 'project', type: 'lesson', project, text, source: 'test' }, 'test').id}`,
      ),
    );
  for (const s of SESSIONS) {
    const at = NOW - s.daysAgo * DAY;
    const id = addEpisode(memory.db, {
      project,
      session: `old-${s.key}`,
      source: 'compaction',
      started: at - 3_600_000,
      ended: at,
      goal: s.goal,
      summary: s.goal,
      nextStep: s.next,
    })!;
    sessions.set(s.key, `e:${id}`);
  }
  await memory.embedPending(100);
});
afterAll(async () => {
  memory.close();
  await dir.cleanup();
});

const others = (key: string) => [
  ...TASKS.filter((t) => t.key !== key).flatMap((t) => notes.get(t.key)!),
  ...SESSIONS.filter((s) => s.task !== key).map((s) => sessions.get(s.key)!),
];
const cases = (): RecallCase[] => [
  ...TASKS.map((t) => ({
    name: `${t.key} first`,
    prompt: t.first,
    first: true,
    expected: notes.get(t.key)!,
    forbidden: others(t.key),
  })),
  ...TASKS.map((t) => ({
    name: `${t.key} later`,
    prompt: t.later,
    expected: notes.get(t.key)!,
    forbidden: others(t.key),
  })),
  ...OFF_TOPIC.map((prompt) => ({
    name: prompt,
    prompt,
    expected: [],
    forbidden: [...[...notes.values()].flat(), ...sessions.values()],
  })),
];
/** A "Next:" line from a session more than 7 days old. */
const staleNext = (text: string) =>
  SESSIONS.filter((s) => s.daysAgo > 7).some((s) =>
    text.split('\n').some((l) => l.includes(`[${sessions.get(s.key)}]`) && l.includes('Next:')),
  );

test('full recall eval: each task gets its own notes, not the other tasks’ or stale sessions', async () => {
  let stale = 0;
  const report = await evaluateRecall('v0.13', cases(), async (c) => {
    const r = await memory.recall(
      { session: `s-${c.name}`, cwd: repo, prompt: c.prompt, first: c.first ?? false },
      { now: NOW, dryRun: true },
    );
    if (staleNext(r.text)) stale++;
    return { refs: r.lines.map((l) => l.ref), tokens: r.tokens };
  });
  console.log(JSON.stringify({ ...report, staleNext: stale }));
  // 0.12.1 scored found 1.0, precision 0.58, wrong 0.79, 3.5 lines (recorded in the plan).
  expect(report.found).toBeGreaterThanOrEqual(0.9);
  expect(report.precision).toBeGreaterThanOrEqual(0.9);
  expect(report.wrong).toBeLessThanOrEqual(0.1);
  expect(stale).toBe(0);
});

test('a dry run changes nothing: no injection counts, no recall log', async () => {
  const before = memory.db.prepare('SELECT count(*) AS n FROM recalls').get() as { n: number };
  const injected = memory.db.prepare('SELECT sum(injected) AS n FROM items').get() as {
    n: number;
  };
  await memory.recall(
    { session: 'dry', cwd: repo, prompt: TASKS[0]!.first, first: true },
    { now: NOW, dryRun: true },
  );
  expect(memory.db.prepare('SELECT count(*) AS n FROM recalls').get()).toEqual(before);
  expect(memory.db.prepare('SELECT sum(injected) AS n FROM items').get()).toEqual(injected);
});

test('the old brief returns with relevant-brief off and for an explicit brief request', async () => {
  const projectLines = (r: { lines: { ref: string; label: string }[] }) =>
    r.lines.filter((l) => l.ref.startsWith('m:') && l.label === 'lesson').length;
  const ask = (prompt: string, fullBrief = false) =>
    memory.recall(
      { session: 'b', cwd: repo, prompt, first: true, fullBrief },
      { now: NOW, dryRun: true },
    );
  // A session start (no message yet) gets profile notes and the recent last session, not lessons.
  const start = await ask('');
  expect(projectLines(start)).toBe(0);
  expect(start.lines.some((l) => l.label === 'last session')).toBe(true);
  expect(projectLines(await ask('', true))).toBe(5);
  memory.updateSettings({ relevantBrief: false });
  try {
    expect(projectLines(await ask(TASKS[0]!.first))).toBeGreaterThanOrEqual(5);
  } finally {
    memory.updateSettings({ relevantBrief: null as never });
  }
});

test('session summaries: an old one is never the last session; "Next:" only on a recent latest', async () => {
  const later = NOW + 10 * DAY; // the newest session is now 11 days old
  const brief = await memory.recall(
    { session: 'n', cwd: repo, prompt: '', first: true },
    { now: later, dryRun: true },
  );
  expect(brief.lines.some((l) => l.label === 'last session')).toBe(false);
  const git = await memory.recall(
    { session: 'n', cwd: repo, prompt: 'Recover the lost commit from the broken git history' },
    { now: NOW, dryRun: true },
  );
  const old = git.lines.find((l) => l.ref === sessions.get('old'));
  if (old) expect(old.text).not.toContain('Next:');
  const kv = await memory.recall(
    { session: 'n', cwd: repo, prompt: 'Start the gRPC key-value store server and run the client' },
    { now: NOW, dryRun: true },
  );
  expect(kv.lines.find((l) => l.ref === sessions.get('recent'))?.text).toContain('Next:');
});

// Last: this one writes the recall log.
test('each recalled line says why it came', async () => {
  await memory.recall(
    { session: 'why', cwd: repo, prompt: 'Which port should the gRPC key-value server listen on?' },
    { now: NOW },
  );
  const last = memory.lastRecall('why')!;
  const match = last.why.find((w) => w.via === 'match');
  expect(match).toBeDefined();
  expect(notes.get('kv')).toContain(match!.ref);
  expect(match!.matched).toBeGreaterThan(0);
  expect(match!.terms).toBeGreaterThan(match!.matched!);
  expect(last.why.map((w) => w.ref)).toEqual(last.refs);
  const brief = await memory.recall(
    { session: 'why2', cwd: repo, prompt: '', first: true },
    { now: NOW },
  );
  expect(brief.lines.length).toBeGreaterThan(0);
  const vias = memory.lastRecall('why2')!.why.map((w) => w.via);
  expect(vias).toContain('about you');
  expect(vias).toContain('last session');
  expect(memory.lastRecall('why2')!.episodes).toHaveLength(1);
});
