// A question never offers what the run cannot do (0.32). In cookie's first run an agent offered
// "Allow restructuring the BMP it.each spec"; the owner chose it, the tools then refused the edit,
// and the report learned "Do not try this again". The spec's scope and read-only files are fixed
// for a run: the prompts say so, and ask_owner refuses an option that names a read-only file.
import { expect, test } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { leadTools, readOnlyOption, runCoordinator } from '@mypi/research';
import { ROOT } from '../helpers/cli.js';
import { fakeAgent, seen, setup } from '../helpers/research.js';

const COOKIE_READ_ONLY = ['package.json', '*.config.*', '**/*.spec.*', 'test/**'];

test('an option that names a read-only file is found; one inside the scope is not', () => {
  expect(
    readOnlyOption(
      ['Keep scope as is', 'Allow editing package.json test script', 'Use default'],
      COOKIE_READ_ONLY,
    ),
  ).toEqual({ option: 'Allow editing package.json test script', path: 'package.json' });
  // Paths in code or quotes, and with a leading ./, are paths too.
  expect(
    readOnlyOption(['Restructure `src/stringify-cookie.spec.ts`'], COOKIE_READ_ONLY)?.path,
  ).toBe('src/stringify-cookie.spec.ts');
  expect(readOnlyOption(['Edit "./vitest.config.ts".'], COOKIE_READ_ONLY)?.path).toBe(
    'vitest.config.ts',
  );
  expect(readOnlyOption(['Rewrite test/parse.js'], COOKIE_READ_ONLY)?.path).toBe('test/parse.js');
  // Editable files, words with a dot that are no read-only path, and no read-only list.
  expect(
    readOnlyOption(['Inline decode in src/index.ts', 'Use e.g. a table'], COOKIE_READ_ONLY),
  ).toBe(null);
  expect(readOnlyOption(['Allow editing package.json'], [])).toBe(null);
});

test("an agent's question that offers a read-only file is refused and never reaches the owner", async () => {
  const { dir, db, inbox, task, deps, planner } = await setup('experiments: 1   agents: 1', 'auto');
  const agent = fakeAgent(
    {
      1: {
        calls: [
          {
            tool: 'ask_owner',
            args: {
              question: 'Real savings need the metric script. Open it up?',
              options: ['Keep scope as is', 'Allow editing metric.js'],
              default: 'Keep scope as is',
            },
          },
          {
            tool: 'ask_owner',
            args: {
              question: 'Try x first or y first?',
              options: ['x in a.json', 'y in b.json'],
              default: 'x in a.json',
            },
          },
        ],
        files: { 'a.json': '{"x": 90}\n' },
        submit: 'x to 90',
      },
    },
    new Map(),
  );
  try {
    await runCoordinator(task.id, { ...deps, agent, plan: planner() });
    const [refused, asked] = seen.get(1)!;
    expect(refused).toContain('Not asked: the option "Allow editing metric.js" opens metric.js');
    expect(refused).toContain('only the owner can, by editing the spec');
    expect(asked).toContain('Sent as question #');
    // Only the question inside the scope was asked.
    expect(inbox.list({ task: task.id }).map((q) => q.text)).toEqual(['Try x first or y first?']);
    db.close();
  } finally {
    await dir.cleanup();
  }
}, 30_000);

test("the lead's question that offers a read-only file is refused too", async () => {
  const { dir, db, store, board, inbox, ideas, task } = await setup('experiments: 1   agents: 1');
  try {
    const ask = leadTools(
      {
        id: task.id,
        emit: (type, data = {}) => void board.event(task.id, type, data),
        store,
        board,
        inbox,
        ideas,
        actor: 'lead',
      },
      { done: false },
    ).find((t) => t.name === 'ask_owner')!;
    const call = async (options: string[]) => {
      const args = { question: 'Widen the scope?', options, default: options[0] };
      const r = await ask.execute('c', args as never, undefined, undefined, undefined as never);
      return r.content.map((c) => ('text' in c ? c.text : '')).join('');
    };
    expect(await call(['Keep scope', 'Let agents edit `metric.js`'])).toContain(
      'which the spec keeps read-only',
    );
    expect(inbox.list({ task: task.id })).toEqual([]);
    expect(await call(['Keep scope', 'Stop the run'])).toContain('Asked as #');
    expect(inbox.list({ task: task.id })).toHaveLength(1);
    db.close();
  } finally {
    await dir.cleanup();
  }
});

test("the prompts and the tools say an answer cannot change the spec's scope or read-only files", async () => {
  const prompt = (name: string) =>
    readFile(join(ROOT, 'packages/research/src/prompts', `${name}.md`), 'utf8').then((t) =>
      t.replace(/\s+/g, ' '),
    );
  for (const name of ['experiment', 'lead']) {
    const text = (await prompt(name)).toLowerCase();
    expect(text, name).toContain('scope and its read-only files are fixed for the whole run');
    expect(text, name).toContain('never offer to edit a read-only file or to widen the scope');
    expect(text, name).toContain('the owner edits the spec and starts a new run');
  }
  const { dir, db, store, board, inbox, ideas, task, planner } = await setup(
    'experiments: 1   agents: 1',
  );
  try {
    const lead = leadTools(
      { id: task.id, emit: () => {}, store, board, inbox, ideas, actor: 'lead' },
      { done: false },
    ).find((t) => t.name === 'ask_owner')!;
    const worker = planner().tools!(
      { id: task.id, spec: store.get(task.id)!.spec } as never,
      'a1',
      null,
    ).find((t) => t.name === 'ask_owner')!;
    for (const tool of [lead, worker])
      expect(tool.description).toContain(
        "an answer cannot make a read-only file editable or widen the spec's scope",
      );
    db.close();
  } finally {
    await dir.cleanup();
  }
});
