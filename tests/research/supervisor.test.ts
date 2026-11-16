import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ideas, Playbook, runCoordinator } from '@mypi/research';
import { fakeAgent, setup, waitFor } from '../helpers/research.js';

test('the playbook learns from results and reaches every prompt; a digest arrives', async () => {
  const { dir, db, store, board, task, deps, planner } = await setup('experiments: 5   agents: 1');
  const prompts = new Map<number, string>();
  try {
    await runCoordinator(task.id, {
      ...deps,
      plan: planner(),
      agent: fakeAgent(
        {
          1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' },
          2: { files: { 'a.json': '{"x": 80}\n' }, submit: 'x to 80 is worse' },
          3: { files: { 'b.json': '{"y": 90}\n' }, submit: 'y to 90' },
          4: { files: { 'b.json': '{"y": 95}\n' }, submit: 'y to 95' },
          5: { files: { 'b.json': '{"y": 80}\n' }, submit: 'y to 80' },
        },
        prompts,
      ),
    });
    const book = new Playbook(db).list(task.id);
    expect(book.find((e) => e.section === 'worked')?.text).toContain('halve x');
    expect(book.find((e) => e.section === 'failed')?.text).toContain('x to 80 is worse');
    expect(prompts.get(3)).toContain('# Playbook');
    expect(prompts.get(3)).toContain('halve x');
    expect(board.since(0, 500, task.id).some((e) => e.type === 'research.digest')).toBe(true);
    expect(store.get(task.id)!.state).toBe('done');
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);

test('a broken environment pauses the run and asks the owner; untried ideas get a share of agents', async () => {
  const { dir, db, store, inbox, task, deps, planner } = await setup('experiments: 8   agents: 1');
  try {
    const repo = store.get(task.id)!.repo;
    const marker = join(dir.path, 'env-ok');
    writeFileSync(marker, '1');
    writeFileSync(
      join(repo, 'metric.js'),
      `if (!require('fs').existsSync(${JSON.stringify(marker)})) { console.error('dataset missing'); process.exit(3); }
const a = require('./a.json'); const b = require('./b.json');
console.log(JSON.stringify({ score: a.x + b.y }));
`,
    );
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'env'], {
      cwd: repo,
    });
    const step = (n: number) => ({
      onStart: () => (n === 1 ? rmSync(marker, { force: true }) : undefined),
      files: { 'a.json': `{"x": ${100 - n}}\n` },
      submit: `try ${n}`,
    });
    const running = runCoordinator(task.id, {
      ...deps,
      plan: planner(),
      agent: fakeAgent({ 1: step(1), 2: step(2), 3: step(3), 4: step(4) }, new Map()),
    });
    await waitFor(
      () => inbox.list({ task: task.id, status: 'open' }).some((q) => q.kind === 'environment'),
      40_000,
    );
    const final = await running;
    expect(final.state).toBe('paused');
    expect(store.experiments(task.id).filter((e) => e.status === 'crashed')).toHaveLength(3);
    const q = inbox.list({ task: task.id, status: 'open' }).find((x) => x.kind === 'environment')!;
    expect(q.text).toContain('dataset missing');
    expect(new Playbook(db).list(task.id).some((e) => e.section === 'env')).toBe(true);
    // Diversity: with two busy, the third agent takes an idea nobody tried.
    const ideas = new Ideas(db);
    const tried = ideas.add({ task: task.id, title: 'Tried idea', priority: 1, createdBy: 't' })!;
    db.prepare('UPDATE nodes SET experiments = 2 WHERE id = ?').run(tried.id);
    const fresh = ideas.add({ task: task.id, title: 'Fresh angle', priority: 3, createdBy: 't' })!;
    expect(ideas.pick(task.id, [tried.id, tried.id])?.id).toBe(fresh.id);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 60_000);
