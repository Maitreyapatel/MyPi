// The spec and its helper files are a run's inputs (0.32): MyPi never commits `.mypi/` on a run's
// branches, so the line the page offers, `git merge <result branch>`, works with the person's own
// untracked copy in place, and brings no MyPi file into their branch.
import { expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import { Board, parseSpec, runCoordinator, TaskStore } from '@mypi/research';
import {
  configureAgent,
  fakeOpenAI,
  messageText,
  type FakeRequest,
  type Reply,
} from '../helpers/fake-openai.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const METRIC = `const p = require('../../../params.json');
console.log(JSON.stringify({ score: p.iterations }));
`;
const SPEC = `# Goal
Lower the iteration count.

# Metric
command: node .mypi/research/speed/metric.cjs
parse: json:score
direction: minimize

# Scope
editable: params.json

# Budget
experiments: 3   experiment timeout: 60s   metric timeout: 10s   plateau: 10
`;
const write = (path: string, content: string) => ({
  toolCalls: [{ name: 'write', arguments: { path, content } }],
});
const submit = (hypothesis: string) => ({
  toolCalls: [{ name: 'submit_experiment', arguments: { hypothesis, summary: hypothesis } }],
});
/** Per experiment: a kept change, a helper file changed (rejected), then a better change. */
const SCRIPT: Record<number, Reply[]> = {
  1: [write('params.json', '{"iterations": 500}\n'), submit('Halve the iterations')],
  2: [
    {
      toolCalls: [
        {
          name: 'bash',
          arguments: {
            command: `echo 'console.log(JSON.stringify({ score: 1 }))' >> .mypi/research/speed/metric.cjs`,
          },
        },
      ],
    },
    submit('Change the metric'),
  ],
  3: [write('params.json', '{"iterations": 400}\n'), submit('Fewer still')],
};
function reply(request: FakeRequest): Reply {
  const messages = request.messages;
  let start = -1;
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const match = /Experiment (\d+) of/.exec(messageText(messages[i]!.content));
    if (messages[i]!.role === 'user' && match) {
      start = i;
      n = Number(match[1]);
      break;
    }
  }
  const step = messages
    .slice(start + 1)
    .filter((m) => m.role === 'tool' || m.role === 'user').length;
  const script = SCRIPT[n] ?? [{ text: 'done' }];
  return script[Math.min(step, script.length - 1)]!;
}

test('a result branch holds no .mypi/ file, so it merges beside the untracked helper', async () => {
  const dir = await tempDir('mypi-inputs-');
  const llm = await fakeOpenAI((request) => reply(request));
  try {
    const repo = await gitRepo(join(dir.path, 'toy'), {
      'params.json': '{"iterations": 1000}\n',
      'README.md': 'A toy.\n',
    });
    // The spec and its helper file sit untracked in the checkout, where MyPi wrote them.
    await mkdir(join(repo, '.mypi', 'research', 'speed'), { recursive: true });
    await writeFile(join(repo, '.mypi', 'research', 'speed.md'), SPEC);
    await writeFile(join(repo, '.mypi', 'research', 'speed', 'metric.cjs'), METRIC);
    const agentDir = join(dir.path, 'agent');
    await configureAgent(agentDir, llm.url);
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const store = new TaskStore(db);
    const spec = parseSpec(SPEC, join(repo, '.mypi/research/speed.md'));
    const task = store.create({
      id: 'task-inputs',
      name: 'speed',
      project: 'p-toy',
      repo,
      specPath: '.mypi/research/speed.md',
      specHash: 'h',
      spec,
      kind: 'optimize',
      isolation: 'worktree',
      direction: spec.metric.direction,
    });
    const final = await runCoordinator(task.id, {
      store,
      board: new Board(db),
      artifacts: join(dir.path, 'research'),
      worktrees: join(dir.path, 'worktrees'),
      agentDir,
      model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
      protect: [],
      tickMs: 50,
      summarize: async () => ({ lessons: [], next: [] }),
      saveLessons: async () => {},
    });
    const experiments = store.experiments(task.id);
    // The changed helper is caught, and the next attempt is measured by the helper as it was.
    expect(experiments.map((e) => [e.status, e.note])).toEqual([
      ['kept', null],
      ['rejected', 'read-only files changed'],
      ['kept', null],
    ]);
    expect(final).toMatchObject({ state: 'done', baseline: 1000, best: 400, kept: 2 });
    // Only the kept changes are on the branch: no "research files" commit, no `.mypi/` file.
    const branch = final.branch!;
    expect(git(repo, 'rev-list', '--count', `${final.baseCommit}..${branch}`)).toBe('2');
    expect(git(repo, 'ls-tree', '-r', '--name-only', branch)).toBe('README.md\nparams.json');
    // The line the page offers works with the person's untracked copy in place.
    git(repo, 'merge', branch);
    expect(readFileSync(join(repo, 'params.json'), 'utf8')).toBe('{"iterations": 400}\n');
    expect(git(repo, 'ls-files', '.mypi')).toBe('');
    expect(readFileSync(join(repo, '.mypi', 'research', 'speed', 'metric.cjs'), 'utf8')).toBe(
      METRIC,
    );
    // The run's own copy of the helper is kept with its records.
    expect(
      existsSync(join(dir.path, 'research', task.id, 'inputs', '.mypi', 'research', 'speed')),
    ).toBe(true);
    db.close();
  } finally {
    await llm.close();
    await dir.cleanup();
  }
}, 120_000);
