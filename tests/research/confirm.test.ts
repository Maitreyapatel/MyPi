import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinator } from '@mypi/research';
import { fakeAgent, setup } from '../helpers/research.js';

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
    expect(readFileSync(report, 'utf8')).toContain('**Checked again:**');
    expect(again.lanes).toEqual([]);
    expect(existsSync(join(deps.worktrees, task.id, 'l1'))).toBe(false);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
