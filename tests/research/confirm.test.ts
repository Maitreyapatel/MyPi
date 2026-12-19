import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmedResult, runCoordinator, type Board } from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';

/** Call `then` once, when the run starts its end checks: after its attempts, before it confirms. */
function atTheEnd(board: Board, then: () => void) {
  const event = board.event.bind(board);
  board.event = (task, type, data) => {
    if (type === 'research.state' && data?.state === 'finishing') then();
    return event(task, type, data);
  };
}
const halve = () =>
  fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map());

test('"Check again" adds confirmation pairs to a finished run and rewrites its report', async () => {
  const { dir, store, task, deps, repo, db } = await setup('experiments: 1   agents: 1');
  try {
    // The score wobbles by ±1 between runs, so the run calibrates and confirms with pairs.
    writeFileSync(
      join(repo, 'metric.js'),
      `const fs = require('fs'); const a = require('./a.json'); const b = require('./b.json');
const f = ${JSON.stringify(join(dir.path, 'n'))}; let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
console.log(JSON.stringify({ score: a.x + b.y + (n % 2 ? 1 : -1) }));`,
    );
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'j'], {
      cwd: repo,
    });
    const done = await runCoordinator(task.id, {
      ...deps,
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, new Map()),
    });
    expect(done.state).toBe('done');
    const before = done.confirmation!.pairs.length;
    expect(before).toBeGreaterThanOrEqual(3);
    // The confirmation names the code it measured (0.33): the result, and what it was set against.
    expect(done.bestCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(done.bestCommit).not.toBe(done.baseCommit);
    const measured = { commit: done.bestCommit, baseCommit: done.calibration!.commit };
    expect(measured.baseCommit).toBe(done.baseCommit);
    expect(done.confirmation).toMatchObject(measured);
    const report = join(deps.artifacts, task.id, 'report.md');
    writeFileSync(report, 'old report');
    // What /research/confirm does: a stored request, then the worker runs.
    store.update(task.id, { confirmRequest: { pairs: 2, from: 'done' }, state: 'finishing' });
    const again = await runCoordinator(task.id, deps);
    expect(again.state).toBe('done');
    expect(again.confirmRequest).toBeNull();
    expect(again.confirmation!.pairs).toHaveLength(before + 2);
    expect(again.confirmation!.pairs.slice(0, before)).toEqual(done.confirmation!.pairs);
    expect(again.confirmation!.verdict).toBe('confirmed');
    expect(again.confirmation).toMatchObject(measured);
    expect(readFileSync(report, 'utf8')).toContain('**Checked again:**');
    expect(again.lanes).toEqual([]);
    expect(existsSync(join(deps.worktrees, task.id, 'l1'))).toBe(false);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a confirmation that stops early still names the code it measured', async () => {
  const { dir, db, board, task, deps, repo } = await setup('experiments: 1   agents: 1');
  try {
    // Once BROKEN exists, every metric run exits 1: the first run of the end check, and its retry.
    const broken = join(dir.path, 'BROKEN');
    writeFileSync(
      join(repo, 'metric.js'),
      `const fs = require('fs'); if (fs.existsSync(${JSON.stringify(broken)})) process.exit(1);
const f = ${JSON.stringify(join(dir.path, 'n'))}; let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
const a = require('./a.json'); const b = require('./b.json');
console.log(JSON.stringify({ score: a.x + b.y + (n % 2 ? 1 : -1) }));`,
    );
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'j'], {
      cwd: repo,
    });
    atTheEnd(board, () => writeFileSync(broken, ''));
    const done = await runCoordinator(task.id, { ...deps, agent: halve() });
    expect(done.state).toBe('done');
    expect(done.kept).toBe(1);
    expect(done.confirmation).toMatchObject({
      verdict: 'incomplete',
      pairs: [],
      commit: done.bestCommit,
      baseCommit: done.calibration!.commit,
    });
    expect(done.confirmation!.error).toContain('the metric failed');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a confirmation that MyPi could not run names the code it was for', async () => {
  const { dir, db, board, task, deps, repo } = await setup('experiments: 1   agents: 1');
  try {
    writeFileSync(
      join(repo, 'metric.js'),
      `const fs = require('fs'); const a = require('./a.json'); const b = require('./b.json');
const f = ${JSON.stringify(join(dir.path, 'n'))}; let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')); } catch {}
fs.writeFileSync(f, String(n + 1));
console.log(JSON.stringify({ score: a.x + b.y + (n % 2 ? 1 : -1) }));`,
    );
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'j'], {
      cwd: repo,
    });
    // The run's own copy is gone when the end check starts: git cannot reset it.
    atTheEnd(board, () => rmSync(join(deps.worktrees, task.id), { recursive: true, force: true }));
    const done = await runCoordinator(task.id, { ...deps, agent: halve() });
    expect(done.state).toBe('done');
    expect(done.confirmation).toMatchObject({
      verdict: 'incomplete',
      commit: done.bestCommit,
      baseCommit: done.calibration!.commit,
    });
    expect(done.confirmation!.error).toContain('MyPi hit an error');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a confirmation stored before 0.33, without a commit, still reads', async () => {
  const { dir, db, store, task } = await setup('experiments: 1   agents: 1');
  try {
    // As 0.32 wrote it: the pairs and the verdict, and no word on the code.
    const old = {
      pairs: [
        [200, 150],
        [201, 151],
        [199, 150],
      ],
      effect: 49.67,
      relative: 24.8,
      ci: [48.2, 51.1],
      verdict: 'confirmed',
      note: null,
      line: '200 → 150.3 (-24.8% ± 0.7%, 95% CI, 3 pairs): confirmed',
    };
    db.prepare('UPDATE tasks SET confirmation = ? WHERE id = ?').run(JSON.stringify(old), task.id);
    const read = store.get(task.id)!;
    expect(read.confirmation).toEqual(old);
    expect(read.confirmation!.commit).toBeUndefined();
    expect(read.confirmation!.baseCommit).toBeUndefined();
    expect(confirmedResult(read)).toContain('3 paired runs): confirmed.');
    db.close();
  } finally {
    await dir.cleanup();
  }
});
