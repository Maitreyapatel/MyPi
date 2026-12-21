import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  Board,
  Findings,
  htmlToText,
  parseSpec,
  publicAddress,
  questionSpec,
  runCoordinator,
  TaskStore,
  webFetch,
} from '@mypi/research';
import { fakeAgent, setup, waitFor } from '../helpers/research.js';
import { configureAgent, fakeOpenAI } from '../helpers/fake-openai.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

test('web fetch refuses http, credentials and private addresses', async () => {
  expect(publicAddress('8.8.8.8')).toBe(true);
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.1',
    '172.16.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
  ])
    expect(publicAddress(ip)).toBe(false);
  await expect(webFetch('http://example.com')).rejects.toThrow(/https/);
  await expect(webFetch('https://u:p@example.com')).rejects.toThrow(/credentials/);
  await expect(
    webFetch('https://metadata.internal/', { resolve: async () => '169.254.169.254' }),
  ).rejects.toThrow(/public address/);
  expect(
    htmlToText(
      '<html><head><title>x</title></head><body><script>bad()</script><p>Hello &amp; welcome</p><p>Bye</p></body></html>',
    ),
  ).toBe('Hello & welcome\n\nBye');
});

const runDeps = (dir: string, agentDir: string) => ({
  artifacts: join(dir, 'research'),
  worktrees: join(dir, 'worktrees'),
  agentDir,
  model: { provider: 'fixture', model: 'fixture', reasoning: 'off' },
  protect: [],
  tickMs: 30,
});

test('explore: an agent reads the repo, records cited findings and the report has a synthesis', async () => {
  const dir = await tempDir('mypi-ask-');
  const llm = await fakeOpenAI((request) => {
    const tools = request.messages.filter((m) => m.role === 'tool').length;
    if (tools === 0) return { toolCalls: [{ name: 'read', arguments: { path: 'README.md' } }] };
    if (tools === 1)
      return {
        toolCalls: [
          {
            name: 'record_finding',
            arguments: {
              text: 'The project uses pnpm.',
              sources: ['README.md:2'],
              confidence: 'high',
            },
          },
        ],
      };
    if (tools === 2)
      return {
        toolCalls: [
          {
            name: 'record_finding',
            arguments: { text: 'The project uses pnpm!', sources: ['package.json'] },
          },
        ],
      };
    return { toolCalls: [{ name: 'submit_report', arguments: { summary: 'It uses **pnpm**.' } }] };
  });
  try {
    const repo = await gitRepo(join(dir.path, 'toy'), {
      'README.md': '# Toy\nInstall with pnpm.\n',
    });
    const agentDir = join(dir.path, 'agent');
    await configureAgent(agentDir, llm.url);
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const store = new TaskStore(db);
    const task = store.create({
      id: 'ask-1',
      name: 'ask-pm',
      project: null,
      repo,
      specPath: '',
      specHash: 'h',
      spec: questionSpec('Which package manager?', 'ask-pm'),
      kind: 'explore',
      isolation: 'worktree',
      direction: null,
    });
    const saved: string[] = [];
    const marks: (boolean | undefined)[] = [];
    // What the run's worker hears (0.33), to credit the notes an agent's text cites.
    const heard: string[] = [];
    store.onText = (id, text) => void (id === task.id && heard.push(text));
    const final = await runCoordinator(task.id, {
      ...runDeps(dir.path, agentDir),
      store,
      board: new Board(db),
      memorySearch: async () => '- [m:7] fact · 3d ago — Install with pnpm.',
      summarize: async (_t, _e, _s, findings) => ({
        lessons: findings.map((f) => f.text),
        next: [],
        synthesis: 'Answer: pnpm (README.md:2).',
      }),
      saveLessons: async (_t, lessons, measured) => {
        saved.push(...lessons);
        marks.push(measured);
      },
    });
    expect(final).toMatchObject({ state: 'done', kept: 1 });
    const findings = new Findings(db).list(task.id);
    expect(findings).toHaveLength(1); // the near-duplicate merged its source
    expect(findings[0]!.sources).toEqual(['README.md:2', 'package.json']);
    const report = readFileSync(join(dir.path, 'research', task.id, 'report.md'), 'utf8');
    expect(report).toContain('# Which package manager?');
    expect(report).toContain('Answer: pnpm (README.md:2).');
    expect(report).toContain('The project uses pnpm. (README.md:2, package.json) · high');
    expect(report).toContain('It uses **pnpm**.');
    // An investigation's notes are its synthesis's facts, as before: not measured.
    expect(saved).toEqual(['The project uses pnpm.']);
    expect(marks).toEqual([false]);
    expect(
      llm.requests[1]!.messages.some((m) =>
        JSON.stringify(m.content).includes('Install with pnpm'),
      ),
    ).toBe(true);
    // An investigation can search memory, and is told once how to name a note it used (0.33).
    const asked = JSON.stringify(llm.requests[0]);
    expect(asked).toContain('memory_search');
    expect(asked.split('name it in your report by its [m:ID]')).toHaveLength(2);
    // Its report passes through the store as it ends, where the worker listens.
    expect(heard.some((text) => text.includes('It uses **pnpm**.'))).toBe(true);
    db.close();
  } finally {
    await llm.close();
    await dir.cleanup();
  }
}, 60_000);

const BUILD = `# Goal
Make the tests pass.

# Acceptance
command: node test.js
parse: regex:(\\d+) passed

# Scope
editable: lib.js
read-only: test.js

# Budget
experiments: 5
`;
const TEST = `const lib = require('./lib.js');
let passed = 0;
const check = (f) => { try { if (f()) passed++; } catch {} };
check(() => lib.add(1, 2) === 3);
check(() => lib.mul(2, 3) === 6);
console.log(passed + ' passed');
process.exit(passed === 2 ? 0 : 1);
`;
test('build: acceptance score must rise; the run finishes once the acceptance command passes', async () => {
  const dir = await tempDir('mypi-build-');
  try {
    const repo = await gitRepo(join(dir.path, 'toy'), {
      'test.js': TEST,
      'lib.js': 'module.exports = {};\n',
    });
    const db = openDb(join(dir.path, 'mypi.sqlite'));
    const store = new TaskStore(db);
    const spec = parseSpec(BUILD, join(repo, '.mypi/research/tests.md'));
    expect(spec).toMatchObject({
      kind: 'build',
      metric: { direction: 'maximize', allowFailure: true },
    });
    const task = store.create({
      id: 'b1',
      name: 'tests',
      project: null,
      repo,
      specPath: 's',
      specHash: 'h',
      spec,
      kind: 'build',
      isolation: 'worktree',
      direction: 'maximize',
    });
    const final = await runCoordinator(task.id, {
      ...runDeps(dir.path, join(dir.path, 'agent')),
      store,
      board: new Board(db),
      agent: fakeAgent(
        {
          1: { files: { 'lib.js': 'module.exports = { add: (a, b) => a + b };\n' }, submit: 'add' },
          2: {
            files: {
              'lib.js': 'module.exports = { add: (a, b) => a + b, mul: (a, b) => a * b };\n',
            },
            submit: 'mul',
          },
        },
        new Map(),
      ),
    });
    expect(store.experiments(task.id).map((e) => [e.status, e.metric, e.note])).toEqual([
      ['kept', 1, null],
      ['kept', 2, 'acceptance passes'],
    ]);
    expect(final).toMatchObject({
      state: 'done',
      baseline: 0,
      best: 2,
      stopReason: 'the acceptance command passes',
    });
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 30_000);

test('the reviewer flags a suspicious win: held in Ask mode, and approving it queues a redo', async () => {
  const { dir, db, store, inbox, ideas, task, deps, planner } = await setup(
    'experiments: 2   agents: 1',
    'ask',
  );
  try {
    const running = runCoordinator(task.id, {
      ...deps,
      plan: planner(),
      critic: async (input) => (input.diff.includes('9999') ? 'it hard-codes the answer' : null),
      agent: fakeAgent(
        {
          1: { files: { 'a.json': '{"x": -9999}\n' }, submit: 'negative x' },
          2: {
            until: () => ideas.list(task.id).length > 0,
            files: { 'a.json': '{"x": 90}\n' },
            submit: 'x 90',
          },
        },
        new Map(),
      ),
    });
    await waitFor(() =>
      inbox.list({ task: task.id, status: 'open' }).some((q) => q.kind === 'flag'),
    );
    const flag = inbox.list({ task: task.id, status: 'open' }).find((q) => q.kind === 'flag')!;
    expect(flag.text).toContain('it hard-codes the answer');
    inbox.answer(flag.id, 'Apply it', 'owner', 'test');
    const final = await running;
    expect(store.experiments(task.id)[0]).toMatchObject({
      status: 'discarded',
      note: 'held for your review: it hard-codes the answer',
    });
    expect(ideas.list(task.id)[0]).toMatchObject({
      title: 'Re-apply experiment #1 (you approved it)',
      priority: 1,
    });
    expect(final.best).toBe(190);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 30_000);
