// Watches (0.31, ADR 0010): the decision, the schedule, the claim, and one watch measuring a real
// repository commit by commit in clean copies, with no model.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '@mypi/memory';
import {
  investigateSpec,
  judgeWatch,
  Measurements,
  nextAt,
  parseAt,
  parseEvery,
  parseSpec,
  scheduleText,
  tickWatch,
  unitOf,
  unmoved,
  WatchStore,
  type WatchFacts,
  type WatchObservation,
} from '@mypi/research';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const GOOD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const watching: WatchFacts = {
  state: 'watching',
  kind: 'optimize',
  specHash: 'h1',
  goodCommit: GOOD,
  goodValue: 100,
  noiseSd: 1,
  threshold: 0,
  repeat: 3,
  lastCommit: GOOD,
};
const seen = (o: Partial<WatchObservation> = {}): WatchObservation => ({
  commit: HEAD,
  hash: 'h1',
  kind: 'optimize',
  metric: {
    name: 'latency_ms',
    direction: 'minimize',
    minImprovement: { value: 0, percent: false },
  },
  runs: [100, 101, 99],
  runMs: 50,
  passed: true,
  check: null,
  error: null,
  at: 1000,
  ...o,
});
const saved = (step: ReturnType<typeof judgeWatch>) => {
  if (step.next !== 'save') throw new Error(`expected a decision, got ${step.next}`);
  return step;
};

describe('what a watch decides (W3)', () => {
  it('the first tick calibrates: the good value, the noise, the threshold and the repeats', () => {
    const first: WatchFacts = { ...watching, specHash: null, goodCommit: null, goodValue: null };
    const step = saved(judgeWatch(first, seen({ runs: [100, 101, 99, 100.5, 99.5] })));
    expect(step.tripped).toBe(false);
    expect(step.patch).toMatchObject({
      state: 'watching',
      specHash: 'h1',
      goodCommit: HEAD,
      goodValue: 100,
      threshold: 0,
      metric: 'latency_ms',
      direction: 'minimize',
      lastCommit: HEAD,
      lastError: null,
    });
    expect(step.patch.noiseSd).toBeCloseTo(0.79, 2);
    expect(step.patch.repeat).toBeGreaterThanOrEqual(1);
    expect(step.patch.reason).toMatch(/^Calibrated at bbbbbbb: 100 ms ± 0.79\d* over 5 runs$/);
  });

  it('an unmoved branch is skipped; a watch that could not measure tries again', () => {
    expect(unmoved(watching, GOOD)).toBe(true);
    expect(unmoved(watching, HEAD)).toBe(false);
    expect(unmoved({ ...watching, state: 'failing' }, GOOD)).toBe(false);
    expect(unmoved({ ...watching, goodValue: null }, GOOD)).toBe(false);
  });

  it('noise stays quiet, and the good commit stays so a slow creep still trips later', () => {
    const step = saved(judgeWatch(watching, seen({ runs: [101.5, 101.5, 101.5] })));
    expect(step.tripped).toBe(false);
    expect(step.patch.state).toBe('watching');
    expect(step.patch.goodCommit).toBeUndefined();
    expect(step.patch.reason).toBe('Within the noise at bbbbbbb: 101.5 ms against 100 ms');
  });

  it('a head better beyond the noise becomes the good commit', () => {
    const step = saved(judgeWatch(watching, seen({ runs: [90, 90, 90] })));
    expect(step.patch).toMatchObject({ state: 'watching', goodCommit: HEAD, goodValue: 90 });
  });

  it('a head that looks worse is measured in pairs, and trips only when they say worse', () => {
    expect(judgeWatch(watching, seen({ runs: [130, 130, 130] }))).toEqual({
      next: 'pairs',
      margin: 2,
    });
    const confirmed = saved(
      judgeWatch(
        watching,
        seen({
          runs: [130, 130, 130],
          pairs: [
            [100, 130],
            [101, 131],
            [99, 129],
          ],
        }),
      ),
    );
    expect(confirmed.tripped).toBe(true);
    expect(confirmed.patch).toMatchObject({
      state: 'tripped',
      trippedCommit: HEAD,
      trippedValue: 130,
      trippedAt: 1000,
      alerted: false,
      investigation: null,
      reason: 'latency_ms got worse: 100 → 130 ms at bbbbbbb',
    });
    // A busy machine made the head look worse: alternating runs say it is not.
    const busy = saved(
      judgeWatch(
        watching,
        seen({
          runs: [130, 130, 130],
          pairs: [
            [100, 101],
            [104, 99],
            [98, 102],
          ],
        }),
      ),
    );
    expect(busy.tripped).toBe(false);
    expect(busy.patch.state).toBe('watching');
    expect(busy.patch.reason).toBe(
      'Looked worse at bbbbbbb, but 3 pairs with aaaaaaa did not confirm it',
    );
  });

  it('a higher-is-better metric trips when it falls; the minimum improvement is the threshold', () => {
    const up: WatchFacts = { ...watching, threshold: 5 };
    const metric = {
      name: 'score',
      direction: 'maximize' as const,
      minImprovement: { value: 5, percent: false },
    };
    expect(saved(judgeWatch(up, seen({ metric, runs: [96, 96, 96] }))).patch.state).toBe(
      'watching',
    );
    expect(judgeWatch(up, seen({ metric, runs: [90, 90, 90] }))).toEqual({
      next: 'pairs',
      margin: 5,
    });
    expect(saved(judgeWatch(up, seen({ metric, runs: [110, 110, 110] }))).patch.goodValue).toBe(
      110,
    );
  });

  it('a trip that goes on keeps its first bad commit and its alert; a good head clears it', () => {
    const tripped: WatchFacts = { ...watching, state: 'tripped', lastCommit: HEAD };
    const next = 'c'.repeat(40);
    const pairs: [number, number][] = [
      [100, 140],
      [100, 141],
      [100, 139],
    ];
    const still = saved(judgeWatch(tripped, seen({ commit: next, runs: [140], pairs })));
    expect(still.patch.state).toBe('tripped');
    for (const key of ['trippedCommit', 'alerted', 'reason', 'investigation'] as const)
      expect(still.patch[key]).toBeUndefined();
    const cleared = saved(judgeWatch(tripped, seen({ commit: next, runs: [100, 100, 100] })));
    expect(cleared).toMatchObject({ tripped: false, patch: { state: 'watching' } });
    expect(cleared.patch.alerted).toBeUndefined();
  });

  it('the check failing trips; a Build trips when acceptance fails twice, once is flaky', () => {
    expect(saved(judgeWatch(watching, seen({ check: false }))).patch).toMatchObject({
      state: 'tripped',
      reason: 'The check fails at bbbbbbb',
    });
    const build: WatchFacts = { ...watching, kind: 'build', goodValue: 1, noiseSd: 0, repeat: 1 };
    const accept = (o: Partial<WatchObservation>) =>
      judgeWatch(build, seen({ kind: 'build', runs: [0], passed: false, ...o }));
    expect(accept({})).toEqual({ next: 'again' });
    expect(saved(accept({ again: false }))).toMatchObject({
      tripped: true,
      patch: { state: 'tripped', reason: 'Acceptance fails at bbbbbbb', trippedValue: 0 },
    });
    expect(saved(accept({ runs: [0, 1], again: true })).patch).toMatchObject({
      state: 'watching',
      reason: 'Acceptance failed once at bbbbbbb, then passed: it may be flaky',
    });
    expect(saved(accept({ runs: [1], passed: true })).patch).toMatchObject({
      state: 'watching',
      goodCommit: HEAD,
      goodValue: 1,
    });
    // At the start: acceptance already fails, so there is nothing good to watch yet.
    const fresh = { ...build, goodValue: null, specHash: null };
    const start = judgeWatch(fresh, seen({ kind: 'build', runs: [0], passed: false }));
    expect(saved(start).patch).toMatchObject({
      state: 'failing',
      lastError: 'Acceptance already fails at bbbbbbb.',
      alerted: false,
    });
  });

  it('an error is "could not measure", alerted once per spell; a good measurement clears it', () => {
    const broke = saved(judgeWatch(watching, seen({ runs: [], error: 'The metric exited 1.' })));
    expect(broke.patch).toMatchObject({
      state: 'failing',
      lastError: 'The metric exited 1.',
      alerted: false,
      reason: 'Could not measure at bbbbbbb',
    });
    const failing: WatchFacts = { ...watching, state: 'failing' };
    const again = saved(judgeWatch(failing, seen({ runs: [], error: 'The metric exited 1.' })));
    expect(again.patch.alerted).toBeUndefined();
    expect(saved(judgeWatch(failing, seen())).patch).toMatchObject({
      state: 'watching',
      lastError: null,
    });
  });

  it('a changed spec starts again from calibration and says so', () => {
    const step = saved(judgeWatch(watching, seen({ hash: 'h2', runs: [200, 200, 200] })));
    expect(step.patch).toMatchObject({ specHash: 'h2', goodValue: 200, goodCommit: HEAD });
    expect(step.patch.reason).toMatch(/^The spec changed, so it was calibrated again at bbbbbbb/);
  });
});

describe('the schedule (W4)', () => {
  it('an interval from now: a missed tick is not replayed', () => {
    expect(nextAt({ everyMs: 6 * 3_600_000, atMinute: null }, 1_000)).toBe(1_000 + 6 * 3_600_000);
    expect(scheduleText({ everyMs: 86_400_000, atMinute: null })).toBe('every 1 d');
    expect(scheduleText({ everyMs: 6 * 3_600_000, atMinute: null })).toBe('every 6 h');
  });

  it('a time of day: later today, or tomorrow once it has passed', () => {
    const morning = new Date(2026, 11, 17, 1, 30).getTime();
    expect(nextAt({ everyMs: null, atMinute: 120 }, morning)).toBe(
      new Date(2026, 11, 17, 2, 0).getTime(),
    );
    const evening = new Date(2026, 11, 17, 2, 0).getTime();
    expect(nextAt({ everyMs: null, atMinute: 120 }, evening)).toBe(
      new Date(2026, 11, 18, 2, 0).getTime(),
    );
    expect(scheduleText({ everyMs: null, atMinute: 125 })).toBe('daily at 02:05');
  });

  it('reads how often and when, with a floor of an hour', () => {
    expect(parseEvery('24h')).toBe(86_400_000);
    expect(parseEvery('1d')).toBe(86_400_000);
    expect(parseEvery('90m')).toBe(5_400_000);
    expect(() => parseEvery('30m')).toThrow('A watch can run at most once an hour.');
    expect(() => parseEvery('soon')).toThrow('Say how often');
    expect(parseAt('02:00')).toBe(120);
    expect(parseAt('23:59')).toBe(1439);
    for (const bad of ['24:00', '2:60', 'noon']) expect(() => parseAt(bad)).toThrow('02:00');
  });

  it('reads a unit from the metric name, when it has one', () => {
    expect(unitOf('latency_ms')).toBe('ms');
    expect(unitOf('peak-mb')).toBe('MB');
    expect(unitOf('error_pct')).toBe('%');
    expect(unitOf('score')).toBe('');
  });
});

describe('the watch store', () => {
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let db: DatabaseSync;
  let store: WatchStore;
  beforeEach(async () => {
    dir = await tempDir('mypi-watch-store-');
    db = openDb(join(dir.path, 'mypi.sqlite'));
    store = new WatchStore(db);
  });
  afterEach(async () => {
    db.close();
    await dir.cleanup();
  });
  const add = (id: string) =>
    store.create({
      id,
      name: 'speed',
      repo: '/repo',
      project: null,
      branch: id,
      kind: 'optimize',
      everyMs: 86_400_000,
      atMinute: null,
      nextAt: 0,
    });

  it('a stale claim is taken over; a live one is not', () => {
    add('w1');
    expect(store.claim('w1', 111)).toBe(true);
    expect(store.claim('w1', 222)).toBe(false);
    expect(store.get('w1')!.measuring).toBe(true);
    db.prepare('UPDATE watches SET heartbeat = ? WHERE id = ?').run(Date.now() - 200_000, 'w1');
    expect(store.claim('w1', 222)).toBe(true);
    expect(store.get('w1')!.pid).toBe(222);
    store.release('w1', 111);
    expect(store.get('w1')!.pid).toBe(222);
    store.release('w1', 222);
    expect(store.get('w1')).toMatchObject({ pid: null, measuring: false });
  });

  it('a watch paused while it measured stays paused; removing it forgets its measurements', () => {
    add('w2');
    store.update('w2', { state: 'paused' });
    store.apply('w2', { state: 'tripped', reason: 'x' });
    expect(store.get('w2')).toMatchObject({ state: 'paused', reason: 'x' });
    new Measurements(db).record(
      'w2',
      'watch',
      { commit: GOOD },
      {
        value: 1,
        ms: 1,
        error: null,
        output: '',
      },
    );
    store.remove('w2');
    expect(store.get('w2')).toBeUndefined();
    expect(new Measurements(db).list('w2')).toEqual([]);
  });
});

it("Investigate it's spec: the commits to bisect and the command, as an Investigate run", () => {
  const log = Array.from({ length: 40 }, (_, i) => `${String(i).padStart(7, '0')} change ${i}`);
  const text = investigateSpec(
    {
      name: 'speed',
      branch: 'main',
      kind: 'optimize',
      metric: 'latency_ms',
      goodCommit: GOOD,
      goodValue: 100,
      trippedCommit: HEAD,
      trippedValue: 130,
      reason: 'latency_ms got worse',
    },
    log,
    'node metric.js',
  );
  const spec = parseSpec(text, '/r/.mypi/research/speed-why-bbbbbbb.md');
  expect(spec.kind).toBe('explore');
  expect(spec.name).toBe('speed-why-bbbbbbb');
  expect(spec.goal).toContain('latency_ms was 100 at aaaaaaa and 130 at bbbbbbb');
  expect(spec.ideas).toContain('0000000 change 0');
  expect(spec.ideas).toContain('0000029 change 29');
  expect(spec.ideas).not.toContain('change 30');
  expect(spec.ideas).toContain('the newest 30 of 40');
  expect(spec.ideas).toContain('`node metric.js`');
});

describe('a watch on a real repository', () => {
  // The metric prints a number read from value.txt, plus a fixed sequence of noise: each copy
  // counts its runs, so every measurement is the same and the test never depends on chance.
  const METRIC = `const fs = require('fs');
const n = fs.existsSync('.runs') ? Number(fs.readFileSync('.runs', 'utf8')) : 0;
fs.writeFileSync('.runs', String(n + 1));
const noise = [0, 1, -1, 0.5, -0.5][n % 5];
console.log(JSON.stringify({ latency_ms: Number(fs.readFileSync('value.txt', 'utf8')) + noise }));
`;
  const SPEC = `# Goal
Keep it fast.

# Metric
command: node metric.js
parse: json:latency_ms
direction: minimize

# Scope
editable: value.txt
read-only: metric.js
`;
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let db: DatabaseSync;
  let repo: string;
  beforeEach(async () => {
    dir = await tempDir('mypi-watch-tick-');
    db = openDb(join(dir.path, 'mypi.sqlite'));
    repo = await gitRepo(join(dir.path, 'toy'), {
      'metric.js': METRIC,
      'value.txt': '100\n',
      '.gitignore': '.runs\n',
      '.mypi/research/speed.md': SPEC,
    });
  });
  afterEach(async () => {
    db.close();
    await dir.cleanup();
  });
  const commit = (file: string, content: string, message: string) => {
    writeFileSync(join(repo, file), content);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', message);
    return git(repo, 'rev-parse', 'HEAD');
  };

  it('calibrates, skips an unmoved branch, stays quiet on harmless commits and trips on a worse one', async () => {
    const store = new WatchStore(db);
    store.create({
      id: 'w1',
      name: 'speed',
      repo,
      project: null,
      branch: 'main',
      kind: 'optimize',
      everyMs: 86_400_000,
      atMinute: null,
      nextAt: 0,
    });
    const tick = () =>
      tickWatch({
        db,
        id: 'w1',
        dir: join(dir.path, 'watches', 'w1'),
        signal: new AbortController().signal,
        retry: { waits: [], retryMs: 0 },
        sandbox: (copy) => ({
          isolation: 'worktree',
          worktree: copy,
          readOnly: [],
          data: [],
          network: false,
          cache: join(dir.path, 'cache'),
          protect: [],
        }),
      });
    const first = await tick();
    expect(first.watch).toMatchObject({
      state: 'watching',
      goodValue: 100,
      metric: 'latency_ms',
      goodCommit: git(repo, 'rev-parse', 'HEAD'),
    });
    expect(first.watch.noiseSd).toBeGreaterThan(0);
    expect((await tick()).skipped).toBe(true);
    // A commit that changes nothing the metric reads, and one that adds only noise.
    commit('README.md', 'A toy.\n', 'docs');
    expect((await tick()).watch).toMatchObject({ state: 'watching', goodValue: 100 });
    commit('value.txt', '100.4\n', 'noise');
    const noise = await tick();
    expect(noise).toMatchObject({ tripped: false, watch: { state: 'watching', goodValue: 100 } });
    // Clearly worse: measured against the good commit in pairs, and trips.
    const bad = commit('value.txt', '130\n', 'slower');
    const worse = await tick();
    expect(worse.tripped).toBe(true);
    expect(worse.watch).toMatchObject({
      state: 'tripped',
      trippedCommit: bad,
      trippedValue: 130,
      alerted: false,
      reason: `latency_ms got worse: 100 → 130 ms at ${bad.slice(0, 7)}`,
    });
    // Every run is recorded against the watch, with the commit it measured; the copies are gone.
    const rows = new Measurements(db).list('w1');
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(['watch']));
    expect(rows.filter((r) => r.commit === bad).length).toBeGreaterThanOrEqual(4);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  }, 60_000);

  it('a metric that breaks is "could not measure", with what failed', async () => {
    const store = new WatchStore(db);
    store.create({
      id: 'w2',
      name: 'speed',
      repo,
      project: null,
      branch: 'main',
      kind: 'optimize',
      everyMs: 86_400_000,
      atMinute: null,
      nextAt: 0,
    });
    commit('metric.js', 'process.exit(3);\n', 'break the metric');
    const result = await tickWatch({
      db,
      id: 'w2',
      dir: join(dir.path, 'watches', 'w2'),
      signal: new AbortController().signal,
      retry: { waits: [], retryMs: 0 },
      sandbox: (copy) => ({
        isolation: 'worktree',
        worktree: copy,
        readOnly: [],
        data: [],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      }),
    });
    expect(result.watch).toMatchObject({ state: 'failing', alerted: false });
    expect(result.watch.lastError).toMatch(/^The metric command exited with code 3\./);
  }, 60_000);
});
