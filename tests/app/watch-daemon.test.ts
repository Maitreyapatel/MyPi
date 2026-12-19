// Watches in the background service (0.31, ADR 0010): only the leading service starts them, one at
// a time, never while a run works in the same repository; a stale worker is replaced; each trip
// is alerted once; and adding one keeps to the floor, the cap and the kinds that can be watched.
// A watch's page reads one watch with its measurements and recent commits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { Measurements, TaskStore, WatchStore, type WatchRecord } from '@mypi/research';
import type { WatchesView } from '@mypi/shared';
import type { DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { researchPlugin } from '../../apps/mypi/src/daemon/research.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const SPEC = `# Goal
Keep it fast.

# Metric
command: node metric.js
parse: last-number
direction: minimize

# Scope
editable: value.txt
`;
const ASK = `# Goal
Why is it slow?
`;
type Handler = (body: Record<string, unknown>) => unknown;
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let started: string[];
let emitted: { type: string; [key: string]: unknown }[];
let routes: Map<string, Handler>;
let becomeLeader: () => void;
const call = async (route: string, body: Record<string, unknown>) => routes.get(route)!(body);
/** The background service around one memory; it leads only once `becomeLeader` is called. */
function service(leading: boolean) {
  const leaders: (() => void)[] = [];
  let leads = leading;
  routes = new Map();
  const d = {
    memory,
    routes,
    events: {
      emit: (type: string, data: Record<string, unknown> = {}) => emitted.push({ type, ...data }),
      on: () => () => {},
    },
    context: {
      id: 'test',
      vault: join(dir.path, 'vault'),
      paths: { config: join(dir.path, 'config'), data: join(dir.path, 'data') },
      dirs: {
        research: join(dir.path, 'research'),
        worktrees: join(dir.path, 'worktrees'),
        state: join(dir.path, 'state'),
        socket: join(dir.path, 'mypi.sock'),
        agent: join(dir.path, 'pi'),
      },
    },
    log: () => {},
    addAlive: () => {},
    lead: (start: () => void) => (leads ? start() : void leaders.push(start)),
  } as unknown as DaemonContext;
  becomeLeader = () => {
    leads = true;
    for (const start of leaders.splice(0)) start();
  };
  researchPlugin(d, {
    spawnWatch: (watch: WatchRecord) => {
      started.push(watch.branch);
      return null;
    },
  });
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
  dir = await tempDir('mypi-watch-daemon-');
  await mkdir(join(dir.path, 'vault'), { recursive: true });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
  repo = await gitRepo(join(dir.path, 'toy'), {
    'metric.js': 'console.log(100);\n',
    'value.txt': '100\n',
    '.mypi/research/speed.md': SPEC,
    '.mypi/research/why.md': ASK,
  });
  started = [];
  emitted = [];
});
afterEach(async () => {
  vi.clearAllTimers();
  vi.useRealTimers();
  memory.close();
  await dir.cleanup();
});

describe('who starts a watch', () => {
  it('a saved pid that now names another program is never ended', async () => {
    service(true);
    const { watch } = (await call('/research/watch', { repo, name: 'speed' })) as {
      watch: WatchRecord;
    };
    expect(started).toEqual(['main']);
    // The worker crashed long ago; its pid now belongs to something else, and the watch is due.
    const other = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    const watches = new WatchStore(memory.db);
    watches.update(watch.id, { pid: other.pid!, heartbeat: Date.now() - 10 * 60_000, nextAt: 0 });
    vi.advanceTimersByTime(30_000);
    expect(started).toEqual(['main', 'main']);
    // Removing the watch leaves it alone too.
    watches.update(watch.id, { pid: other.pid! });
    await call('/research/watch/remove', { id: watch.id });
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();
    other.kill('SIGKILL');
  });

  it('a service that is not leading starts none; once it leads, the due watch starts', async () => {
    service(false);
    const { watch } = (await call('/research/watch', { repo, name: 'speed' })) as {
      watch: WatchRecord;
    };
    expect(watch).toMatchObject({ branch: 'main', everyMs: 86_400_000, state: 'watching' });
    expect(watch.nextAt).toBeLessThanOrEqual(Date.now());
    // Several of the watchdog's turns go by: an upgrade's new service answers, but leads not yet.
    vi.advanceTimersByTime(5 * 60_000);
    expect(started).toEqual([]);
    becomeLeader();
    vi.advanceTimersByTime(2500);
    expect(started).toEqual(['main']);
    // Its next time is set as it starts, so a worker that dies is not started again at once.
    expect(new WatchStore(memory.db).get(watch.id)!.nextAt).toBeGreaterThan(
      Date.now() + 86_000_000,
    );
  });

  it('one measures at a time, a run in the repository holds it back, and a stale worker is replaced', async () => {
    service(true);
    git(repo, 'branch', 'other');
    const a = ((await call('/research/watch', { repo, name: 'speed' })) as { watch: WatchRecord })
      .watch;
    // Adding it while leading starts its first measurement at once.
    expect(started).toEqual(['main']);
    const watches = new WatchStore(memory.db);
    // The first worker is alive and beats: the second watch waits for it. (A stand-in with the
    // worker's arguments: only a process that is this watch's worker is ever ended.)
    const worker = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60_000)', 'watch-worker', '--watch', a.id],
      { detached: true, stdio: 'ignore' },
    );
    watches.update(a.id, { pid: worker.pid!, heartbeat: Date.now() });
    await call('/research/watch', { repo, name: 'speed', branch: 'other' });
    vi.advanceTimersByTime(31_000);
    expect(started).toEqual(['main']);
    // It stopped beating, and its watch is due again: the old worker is ended, a new one starts.
    watches.update(a.id, { heartbeat: Date.now() - 10 * 60_000, nextAt: 0 });
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    vi.advanceTimersByTime(30_000);
    expect(started).toEqual(['main', 'main']);
    expect(await exited).toBeNull();
    // Then the other one, at the watchdog's next turn.
    vi.advanceTimersByTime(30_000);
    expect(started).toEqual(['main', 'main', 'other']);
    // A run working in the repository: a due watch waits ten minutes.
    const store = new TaskStore(memory.db);
    store.create({
      id: 'r1',
      name: 'speed',
      project: null,
      repo,
      specPath: '.mypi/research/speed.md',
      specHash: 'h',
      spec: {},
      kind: 'optimize',
      isolation: 'worktree',
      direction: 'minimize',
    });
    store.update('r1', { state: 'running', pid: process.pid, heartbeat: Date.now() });
    for (const w of watches.list()) watches.update(w.id, { nextAt: 0, pid: null });
    vi.advanceTimersByTime(30_000);
    expect(started).toEqual(['main', 'main', 'other']);
    for (const w of watches.list()) expect(w.nextAt).toBeGreaterThan(Date.now() + 9 * 60_000);
  });

  it('a trip and a spell of "could not measure" are each alerted once', async () => {
    service(true);
    const { watch } = (await call('/research/watch', { repo, name: 'speed' })) as {
      watch: WatchRecord;
    };
    const watches = new WatchStore(memory.db);
    watches.update(watch.id, {
      state: 'tripped',
      reason: 'metric got worse: 100 → 130 at bbbbbbb',
      alerted: false,
      nextAt: Date.now() + 86_400_000,
    });
    vi.advanceTimersByTime(61_000);
    expect(emitted.filter((e) => e.type === 'research.watch')).toEqual([
      expect.objectContaining({
        watch: watch.id,
        name: 'speed',
        state: 'tripped',
        text: 'metric got worse: 100 → 130 at bbbbbbb',
        branch: 'main',
      }),
    ]);
    expect(watches.get(watch.id)!.alerted).toBe(true);
    watches.update(watch.id, { state: 'failing', lastError: 'The metric exited 1.\nmore' });
    vi.advanceTimersByTime(61_000);
    expect(emitted.filter((e) => e.type === 'research.watch')).toHaveLength(1);
    watches.update(watch.id, { alerted: false });
    vi.advanceTimersByTime(31_000);
    expect(emitted.filter((e) => e.type === 'research.watch').at(-1)).toMatchObject({
      state: 'failing',
      text: 'Could not measure: The metric exited 1.',
    });
  });
});

describe('adding a watch', () => {
  it('keeps to the floor and the cap, and refuses an Investigate spec', async () => {
    service(false);
    await expect(call('/research/watch', { repo, name: 'speed', every: '30m' })).rejects.toThrow(
      'A watch can run at most once an hour.',
    );
    await expect(call('/research/watch', { repo, name: 'why' })).rejects.toThrow(
      'An Investigate spec has nothing to measure. Watch an Improve or Build spec.',
    );
    await expect(call('/research/watch', { repo, name: 'nope' })).rejects.toThrow(
      'No spec named "nope"',
    );
    await expect(
      call('/research/watch', { repo, name: 'speed', every: '2h', at: '02:00' }),
    ).rejects.toThrow('Choose --every or --at, not both.');
    for (let i = 0; i < 10; i++) {
      git(repo, 'branch', `b${i}`);
      await call('/research/watch', { repo, name: 'speed', branch: `b${i}`, every: '6h' });
    }
    git(repo, 'branch', 'b10');
    await expect(call('/research/watch', { repo, name: 'speed', branch: 'b10' })).rejects.toThrow(
      'This computer has 10 watches, the most it keeps.',
    );
    // The same spec and branch again changes its schedule; it is not a new watch.
    const { watch, created } = (await call('/research/watch', {
      repo,
      name: 'speed',
      branch: 'b3',
      at: '02:00',
    })) as { watch: WatchRecord; created: boolean };
    expect(created).toBe(false);
    expect(watch).toMatchObject({ everyMs: null, atMinute: 120 });
    const listed = (await call('/research/watches', { repo })) as { watches: WatchRecord[] };
    expect(listed.watches).toHaveLength(10);
    expect(listed.watches[0]).not.toHaveProperty('pid');
  });

  it('pauses and resumes; a paused watch is not measured now, and is not started', async () => {
    service(true);
    const { watch } = (await call('/research/watch', {
      repo,
      name: 'speed',
      state: 'paused',
    })) as { watch: WatchRecord };
    expect(watch.state).toBe('paused');
    vi.advanceTimersByTime(31_000);
    expect(started).toEqual([]);
    await expect(call('/research/watch/now', { id: watch.id })).rejects.toThrow('is paused');
    await call('/research/watch', { repo, name: 'speed', state: 'watching' });
    vi.advanceTimersByTime(31_000);
    expect(started).toEqual(['main']);
    await call('/research/watch/remove', { id: watch.id.slice(0, 8) });
    expect(new WatchStore(memory.db).list()).toEqual([]);
  });
});

describe("a watch's page", () => {
  it('reads one watch, its measurements and the commits since its good one; without id nothing changes', async () => {
    service(false);
    const { watch } = (await call('/research/watch', { repo, name: 'speed', state: 'paused' })) as {
      watch: WatchRecord;
    };
    const good = git(repo, 'rev-parse', 'HEAD');
    for (const n of [1, 2, 3]) {
      await writeFile(join(repo, 'value.txt'), `${100 + n}\n`);
      git(repo, 'commit', '-qam', `Change ${n}`);
    }
    const head = git(repo, 'rev-parse', 'HEAD');
    const watches = new WatchStore(memory.db);
    watches.update(watch.id, { goodCommit: good, goodValue: 100, lastCommit: head });
    const measurements = new Measurements(memory.db);
    const run = (value: number | null) => ({
      value,
      ms: 5,
      error: value === null ? 'metric command exited 1' : null,
      output: '',
    });
    measurements.record(watch.id, 'watch', { commit: good }, run(100));
    measurements.record(watch.id, 'watch', { commit: good }, run(101));
    measurements.record(watch.id, 'watch', { commit: head }, run(null));
    // Another watch's runs, and runs of another kind, are not this watch's.
    measurements.record('another', 'watch', { commit: good }, run(7));
    measurements.record(watch.id, 'calibration', { commit: good }, run(9));

    // Without an id the answer is what it was: every watch, and the most a computer keeps.
    const plain = (await call('/research/watches', {})) as WatchesView;
    expect(Object.keys(plain).sort()).toEqual(['max', 'watches']);
    expect(plain.watches.map((w) => w.id)).toEqual([watch.id]);

    const one = (await call('/research/watches', { id: watch.id })) as WatchesView;
    expect(one.watches.map((w) => w.id)).toEqual([watch.id]);
    expect(one.max).toBe(10);
    // Its measurements, newest last; one that failed says why.
    expect(one.history).toEqual([
      { at: expect.any(Number), commit: good, value: 100, error: null },
      { at: expect.any(Number), commit: good, value: 101, error: null },
      { at: expect.any(Number), commit: head, value: null, error: 'metric command exited 1' },
    ]);
    // The commits after the good one up to the branch head, newest first, then the good one.
    expect(one.commits!.map((c) => c.subject)).toEqual([
      'Change 3',
      'Change 2',
      'Change 1',
      'initial',
    ]);
    expect(one.commits![0]!.sha).toBe(head);
    expect(one.commits!.at(-1)!.sha).toBe(good);
    // Filters still apply: the watch of another repository is not there.
    expect(
      ((await call('/research/watches', { id: watch.id, repo: dir.path })) as WatchesView).watches,
    ).toEqual([]);

    // At most 300 measurements, the newest; at most 20 commits after the good one.
    for (let i = 0; i < 310; i++) measurements.record(watch.id, 'watch', { commit: head }, run(i));
    for (let n = 4; n < 30; n++) {
      await writeFile(join(repo, 'value.txt'), `${100 + n}\n`);
      git(repo, 'commit', '-qam', `Change ${n}`);
    }
    const many = (await call('/research/watches', { id: watch.id })) as WatchesView;
    expect(many.history).toHaveLength(300);
    expect(many.history!.at(-1)!.value).toBe(309);
    expect(many.commits).toHaveLength(21);
    expect(many.commits![0]!.subject).toBe('Change 29');

    // No good commit yet, or a repository git cannot read: no commits, and no error.
    watches.update(watch.id, { goodCommit: null });
    expect(((await call('/research/watches', { id: watch.id })) as WatchesView).commits).toEqual(
      [],
    );
    watches.update(watch.id, { goodCommit: 'f'.repeat(40) });
    expect(((await call('/research/watches', { id: watch.id })) as WatchesView).commits).toEqual(
      [],
    );
    // A watch that is not there: nothing, never an error.
    expect(await call('/research/watches', { id: 'gone' })).toEqual({
      watches: [],
      max: 10,
      history: [],
      commits: [],
    });
  });
});
