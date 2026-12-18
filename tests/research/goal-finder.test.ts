// `research/goals` as the service runs it (0.32): the measurement anyone asking joins, its
// progress for whoever asks without waiting, and the last report that found goals, kept an hour
// for the same commit and an unchanged tree. The newcomer waited 4.5 minutes, twice, seeing nothing.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { measuredAgo, measuringLine } from '@mypi/shared';
import { GoalFinder, type GoalProgress, type GoalReport } from '@mypi/research';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
beforeAll(async () => {
  dir = await tempDir('mypi-goal-finder-');
});
afterAll(() => dir.cleanup());

const goal = { name: 'test-time', title: 'Make the tests faster' } as GoalReport['goals'][number];
const report = (repo: string, extra: Partial<GoalReport> = {}): GoalReport => ({
  repo,
  goals: [goal],
  dropped: [],
  problems: [],
  line: 'Found 1 goal in 4 min 35 s.',
  ms: 275_000,
  ...extra,
});
/** A finder whose measurements finish when the test says, telling progress as it is set. */
function finder(file: string, now: { t: number }) {
  const calls: { repo: string; tell: (p: GoalProgress) => void; done: (r: GoalReport) => void }[] =
    [];
  const goals = new GoalFinder({
    file,
    now: () => now.t,
    find: (repo, tell) => new Promise((done) => calls.push({ repo, tell, done })),
  });
  return { goals, calls };
}
/** Wait until the finder has started measurement number `n`, and give it. */
async function started<T>(calls: T[], n: number): Promise<T> {
  for (let i = 0; i < 500 && calls.length < n; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  return calls[n - 1]!;
}

test('progress while measuring, then the report, which is kept for this commit', async () => {
  const repo = await gitRepo(join(dir.path, 'r1'), { 'a.txt': 'a\n' });
  const now = { t: 1_000_000 };
  const { goals, calls } = finder(join(dir.path, 'goals-1.json'), now);
  const first = await goals.ask(repo, { wait: false });
  expect(first).toMatchObject({ goals: [], measuring: { n: 0 }, line: 'Reading the repository…' });
  calls[0]!.tell({ title: 'Make the tests faster', n: 2, of: 3 });
  // Asked again, by the same job or by someone else: one measurement, its progress.
  const later = await goals.ask(repo, { wait: false, job: first.job! });
  expect(later.measuring).toEqual({ title: 'Make the tests faster', n: 2, of: 3 });
  expect(later.line).toBe('Measuring "Make the tests faster" (2 of 3)…');
  const other = await goals.ask(repo, { wait: false });
  expect(other).toMatchObject({ job: first.job, measuring: { n: 2 } });
  const waiting = goals.ask(repo, { job: first.job! });
  expect(calls).toHaveLength(1);
  now.t += 60_000;
  calls[0]!.done(report(repo));
  expect(await waiting).toMatchObject({ goals: [goal], measuredAt: 1_060_000, job: first.job });
  expect((await waiting).reused).toBeUndefined();
  const collected = await goals.ask(repo, { wait: false, job: first.job! });
  expect(collected).toMatchObject({ goals: [goal], job: first.job });
  expect(collected.measuring).toBeUndefined();

  // Asked again 12 minutes later: the kept report at once, saying when it was measured.
  now.t += 12 * 60_000;
  const again = await goals.ask(repo, { wait: false });
  expect(again).toMatchObject({ goals: [goal], reused: true, measuredAt: 1_060_000 });
  expect(measuredAgo(again.measuredAt!, now.t)).toBe('Measured 12 min ago');
  expect(calls).toHaveLength(1);
  // It outlives a restart of the service.
  const restarted = finder(join(dir.path, 'goals-1.json'), now);
  expect(await restarted.goals.ask(repo, { wait: false })).toMatchObject({ reused: true });

  // MyPi's own files do not count as a change; the person's do.
  await mkdir(join(repo, '.mypi', 'research'), { recursive: true });
  await writeFile(join(repo, '.mypi', 'research', 'test-time.md'), '# Goal\n');
  expect(await goals.ask(repo, { wait: false })).toMatchObject({ reused: true });
  await writeFile(join(repo, 'a.txt'), 'changed\n');
  expect((await goals.ask(repo, { wait: false })).measuring).toBeTruthy();
  expect(calls).toHaveLength(2);
});

test('--fresh, a new commit or an hour measure again; a report with a problem is never kept', async () => {
  const repo = await gitRepo(join(dir.path, 'r2'), { 'a.txt': 'a\n' });
  const now = { t: 5_000_000 };
  const { goals, calls } = finder(join(dir.path, 'goals-2.json'), now);
  const measure = async (request: { fresh?: boolean } = {}) => {
    const asked = goals.ask(repo, request);
    (await started(calls, calls.length + 1)).done(report(repo));
    return asked;
  };
  await measure();
  expect(await goals.ask(repo)).toMatchObject({ reused: true });
  expect((await measure({ fresh: true })).reused).toBeUndefined();
  expect(calls).toHaveLength(2);
  // A new commit.
  await writeFile(join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'b');
  expect((await measure()).reused).toBeUndefined();
  expect(calls).toHaveLength(3);
  expect(await goals.ask(repo)).toMatchObject({ reused: true });
  // An hour later.
  now.t += 60 * 60_000;
  expect((await measure()).reused).toBeUndefined();
  expect(calls).toHaveLength(4);
  // A problem's fix (packages, a newer Node) is often outside git: never kept.
  const asked = goals.ask(repo, { fresh: true });
  (await started(calls, 5)).done(
    report(repo, {
      goals: [],
      problems: [{ message: 'Its packages are not installed.', fix: 'x' }],
    }),
  );
  expect((await asked).problems).toHaveLength(1);
  const after = goals.ask(repo);
  (await started(calls, 6)).done(report(repo));
  expect((await after).reused).toBeUndefined();
});

test('the words: what it measures now, and how old a kept report is', () => {
  expect(measuringLine({ title: 'Make the benchmark faster', n: 1, of: 4 })).toBe(
    'Measuring "Make the benchmark faster" (1 of 4)…',
  );
  expect(measuringLine({ title: '', n: 0, of: 0 })).toBe('Reading the repository…');
  expect(measuredAgo(0, 59_000)).toBe('Measured under a minute ago');
  expect(measuredAgo(0, 5 * 60_000 + 1)).toBe('Measured 5 min ago');
});
