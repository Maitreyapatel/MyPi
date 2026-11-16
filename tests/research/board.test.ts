import { expect, test } from 'vitest';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  allowance,
  Board,
  hardLimit,
  maybeRaise,
  needsDaemon,
  paceFull,
  providerLimit,
  readPace,
  softLimit,
  TaskStore,
} from '@mypi/research';
import { tempDir } from '../helpers/tmp.js';

async function fixture() {
  const dir = await tempDir('mypi-board-');
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const store = new TaskStore(db);
  const task = store.create({
    id: 't1',
    name: 'speed',
    project: null,
    repo: dir.path,
    specPath: 's.md',
    specHash: 'h',
    spec: {},
    kind: 'optimize',
    isolation: 'worktree',
    direction: 'minimize',
  });
  return { dir, db, store, board: new Board(db), task };
}

test('provider limits: ChatGPT usage limits and 429s are recognized, with reset times', () => {
  const now = 1_000_000;
  expect(
    providerLimit('You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.', now),
  ).toMatchObject({ hard: true, resetAt: now + 42 * 60_000 });
  expect(providerLimit('429 Too Many Requests', now)).toMatchObject({ resetAt: null });
  expect(providerLimit('Rate limit reached for requests', now)).not.toBeNull();
  expect(providerLimit('quota exceeded for this month', now)).not.toBeNull();
  expect(providerLimit('Connection reset by peer', now)).toBeNull();
});

test('pace: halve on a hard limit, cool down, step down on retries, raise after a quiet period', async () => {
  const { dir, db, store, task } = await fixture();
  try {
    const now = 10_000_000;
    expect(readPace(db, now)).toMatchObject({ limit: 3, cooldownUntil: 0 });
    store.update(task.id, { state: 'running', agentsBusy: 1 });
    expect(allowance(db, now)).toBe(2);
    const hit = hardLimit(db, { hard: true, resetAt: now + 5 * 60_000, message: 'x' }, now);
    expect(hit).toMatchObject({ limit: 2, strikes: 1, cooldownUntil: now + 6 * 60_000 });
    expect(allowance(db, now + 60_000)).toBe(0);
    expect(allowance(db, now + 7 * 60_000)).toBe(1);
    // Without a reset time the backoff doubles per strike.
    const again = hardLimit(db, { hard: true, resetAt: null, message: 'x' }, now + 7 * 60_000);
    expect(again).toMatchObject({ limit: 1, strikes: 2, cooldownUntil: now + 9 * 60_000 });
    expect(softLimit(db, now).limit).toBe(1);
    // Quiet for 20+ minutes with every slot busy: one more agent, and strikes are forgiven.
    const later = now + 7 * 60_000 + 31 * 60_000;
    expect(maybeRaise(db, 6, true, later)).toMatchObject({ limit: 2, strikes: 0 });
    expect(maybeRaise(db, 6, true, later + 60_000).limit).toBe(2);
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('board: events replay by sequence, notes deliver once, directions stay, numbering is atomic', async () => {
  const { dir, db, store, board, task } = await fixture();
  try {
    const first = board.event(task.id, 'research.state', { state: 'running' });
    board.event(task.id, 'research.note', { text: 'hi' });
    board.event('other', 'research.state', {});
    expect(board.since(first).map((e) => e.type)).toEqual(['research.note', 'research.state']);
    expect(board.since(0, 10, task.id)).toHaveLength(2);
    expect(board.recent(task.id, 1).map((e) => e.type)).toEqual(['research.note']);
    expect(board.latestSeq()).toBe(first + 2);

    const team = board.addNote({
      task: task.id,
      target: 'task',
      text: 'Focus on memory',
      author: 'owner',
    });
    board.addNote({ task: task.id, target: 'agent:a1', text: 'Try fp16', author: 'owner' });
    expect(team.sticky).toBe(true);
    expect(board.undelivered(task.id)).toHaveLength(2);
    board.delivered(team.id);
    expect(board.undelivered(task.id).map((n) => n.target)).toEqual(['agent:a1']);
    expect(board.directions(task.id)).toEqual(['Focus on memory']);
    board.retireNote(team.id);
    expect(board.directions(task.id)).toEqual([]);

    const numbers = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        Promise.resolve().then(() => store.startExperiment(task.id, { lane: i })),
      ),
    );
    expect(numbers.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    store.finishExperiment(task.id, 1, { status: 'kept' });
    store.finishExperiment(task.id, 2, { status: 'cancelled' });
    expect(store.get(task.id)!.experiments).toBe(1);
    store.cancelRunning(task.id);
    expect(store.experiments(task.id).filter((e) => e.status === 'running')).toHaveLength(0);

    expect(store.claim(task.id, 111)).toBe(true);
    expect(store.claim(task.id, 222)).toBe(false);
    store.release(task.id, 111);
    expect(store.claim(task.id, 222)).toBe(true);

    board.startAgent({ id: 'a1', task: task.id, role: 'experiment', lane: 1 });
    board.activity('a1', 'bash: pytest -q', 'running');
    expect(board.agents(task.id)[0]).toMatchObject({ activity: 'bash: pytest -q', ended: null });
    board.closeOrphans(task.id);
    expect(board.agents(task.id)[0]).toMatchObject({ state: 'interrupted' });
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test('the pace counts as full when the provider limit, not the target, keeps slots empty', () => {
  expect(paceFull(2, 2, 1)).toBe(true);
  expect(paceFull(1, 2, 0)).toBe(true);
  expect(paceFull(1, 2, 1)).toBe(false);
  expect(paceFull(0, 0, 0)).toBe(false);
});

test('runs paused until a provider reset keep the daemon alive', () => {
  const task = (state: string, resumeAt: number | null) =>
    ({ state, resumeAt }) as Parameters<typeof needsDaemon>[0];
  expect(needsDaemon(task('running', null))).toBe(true);
  expect(needsDaemon(task('paused', Date.now() + 60_000))).toBe(true);
  expect(needsDaemon(task('paused', null))).toBe(false);
  expect(needsDaemon(task('done', null))).toBe(false);
});
