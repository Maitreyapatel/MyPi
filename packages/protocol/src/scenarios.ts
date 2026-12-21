import type { PushOp, PushResult } from './records.js';

/** One push in a scenario, and what must come back. `$ann` in ids stands for that person's id. */
export interface ScenarioStep {
  as: string;
  op: Omit<PushOp, 'opId' | 'project'>;
  ok: boolean;
  /** Part of the refusal text. */
  error?: string;
  /** Fields the stored record must have afterwards (`conflict` is checked by field name only). */
  data?: Record<string, unknown>;
  deleted?: boolean;
  version?: number;
}
export interface Scenario {
  name: string;
  /** Who takes part and their role in the project (null: not a member). */
  people: Record<string, 'owner' | 'member' | null>;
  /** Runs in a private workspace (servers with workspaces only). */
  personal?: boolean;
  steps: ScenarioStep[];
}
const note = (uid: string, patch: Record<string, unknown>, before?: Record<string, unknown>) => ({
  kind: 'note' as const,
  uid,
  patch,
  ...(before ? { before } : {}),
});
const base = { type: 'fact', status: 'active', source: 'session', learned: 1 };

const handoff = (uid: string, patch: Record<string, unknown>) => ({
  kind: 'handoff' as const,
  uid,
  patch,
});
const work = { goal: 'Fix the flaky upload test', done: 'Found the retry bug.', openThreads: [] };
/** One measured attempt as a run record carries it (0.30). */
const tried = (n: number) => ({
  n,
  cause: 'The cache is cold on each run',
  change: 'Keep the parsed config between runs',
  expected: 20,
  measured: n % 2 ? 15 : 22,
  base: 16,
  result: n % 2 ? 'discarded' : 'kept',
  gain: n % 2 ? -1 : 6,
  agent: 'pi',
  model: null,
  at: 1_765_000_000_000 + n,
});

/**
 * A run's evidence as a run record carries it (0.33). Its path reads as a long random string
 * when judged whole, and as a plain path one folder name at a time, as `evidenceProblem` does.
 */
const evidence = () => ({
  v: 1,
  source: 'run',
  ref: 'tests',
  goal: 'Make the test suite faster',
  repo: 'github.com/acme/api',
  branch: 'mypi/tests',
  base: '1f2e3d4c5b6a79880716253443526170a8b9c0d1',
  covers: {
    commit: '9c41e07a5b0d4f3e8a7c6b5d4e3f2a1b0c9d8e7f',
    files: [
      {
        path: 'src/components/InvoiceHeader2024Layout.tsx',
        id: '4444444444444444444444444444444444444444',
      },
    ],
    total: 1,
  },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: 1_765_000_000_000,
    },
  ],
  measure: null,
  tried: [],
  attempts: 1,
  kept: 1,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [{ kind: 'not-repeated' }],
  who: { person: 'Bob', agent: 'pi', model: null },
  made: 1_765_000_000_000,
  client: '0.33.0',
});

/**
 * The same evidence as version 2 (0.34, `evidence-2`): with `n` team rules for its file and one
 * teammate who knows the area.
 */
const evidence2 = (n = 1) => ({
  ...evidence(),
  v: 2,
  rules: Array.from({ length: n }, (_, i) => ({
    n: i + 1,
    uid: `n_rule${i + 1}`,
    first: 'Reset the database for each test file.',
    author: 'Ann',
    paths: ['src/components/'],
    had: i === 0,
  })),
  knows: [{ name: 'Ann', why: 'wrote 1 rule for src/components/' }],
});

/** The sync rules as examples. Every server (and the stand-in used in client tests) must pass them. */
export const SCENARIOS: Scenario[] = [
  {
    name: 'a hand-off goes to a team project; only its author changes it (0.26)',
    people: { ann: 'owner', bob: 'member' },
    steps: [
      { as: 'ann', op: handoff('h1', { ...work, to: 'u_bob', nextStep: 'Add a test' }), ok: true },
      {
        as: 'bob',
        op: handoff('h1', { nextStep: 'Ship it' }),
        ok: false,
        error: 'Only its author',
      },
      { as: 'ann', op: handoff('h1', { nextStep: 'Add a regression test' }), ok: true },
    ],
  },
  {
    name: 'a hand-off is refused in a private workspace (0.26)',
    people: { ann: 'owner' },
    personal: true,
    steps: [{ as: 'ann', op: handoff('h1', { ...work, to: null }), ok: false, error: 'hand-off' }],
  },
  {
    name: 'an author creates and edits a note; a teammate may only change its status',
    people: { ann: 'owner', bob: 'member' },
    steps: [
      { as: 'ann', op: note('n1', { ...base, text: 'Use pnpm.' }), ok: true, version: 1 },
      {
        as: 'ann',
        op: note('n1', { text: 'Use pnpm 10.' }, { text: 'Use pnpm.' }),
        ok: true,
        data: { text: 'Use pnpm 10.' },
        version: 2,
      },
      { as: 'bob', op: note('n1', { text: 'Use npm.' }), ok: false, error: "note's text" },
      { as: 'bob', op: note('n1', { status: 'retired' }), ok: true, data: { status: 'retired' } },
    ],
  },
  {
    // 0.34 (`note-paths`): where a note applies. Only its author changes it; null clears it.
    name: 'a note may name where it applies; only its author changes that, and bad patterns are refused (0.34)',
    people: { ann: 'owner', bob: 'member' },
    steps: [
      {
        as: 'ann',
        op: note('n1', {
          ...base,
          type: 'convention',
          text: 'Reset the database for each test file.',
          paths: ['tests/**', 'src/db/*.ts'],
        }),
        ok: true,
        data: { paths: ['tests/**', 'src/db/*.ts'] },
        version: 1,
      },
      // A change of the paths alone is an ordinary update.
      {
        as: 'ann',
        op: note('n1', { paths: ['tests/'] }, { paths: ['tests/**', 'src/db/*.ts'] }),
        ok: true,
        data: { paths: ['tests/'], text: 'Reset the database for each test file.' },
        version: 2,
      },
      { as: 'bob', op: note('n1', { paths: ['src/**'] }), ok: false, error: "note's paths" },
      { as: 'ann', op: note('n1', { paths: null }), ok: true, data: { paths: null }, version: 3 },
      ...[
        ['/etc/**'],
        ['C:/repo/**'],
        ['src\\db'],
        ['../other/**'],
        ['src/./db'],
        ['src//db'],
        [''],
        ['x'.repeat(201)],
        ['tests/**', 'tests/**'],
        Array.from({ length: 9 }, (_, i) => `src/m${i}/**`),
        [],
        ['tests/\u202e**'],
        [`keys/${['ghp', 'abcdefghij0123456789'].join('_')}/**`],
        'tests/**',
      ].map((paths, i) => ({
        as: 'ann',
        op: note(`n${i + 2}`, { ...base, text: 'Keep it short.', paths }),
        ok: false,
        error: 'not valid',
      })),
    ],
  },
  {
    name: 'someone outside the project is refused',
    people: { ann: 'owner', out: null },
    steps: [
      { as: 'ann', op: note('n1', { ...base, text: 'Deploy on Fridays.' }), ok: true },
      { as: 'out', op: note('n1', { status: 'retired' }), ok: false, error: 'not a member' },
      { as: 'out', op: note('n2', { ...base, text: 'Hello.' }), ok: false, error: 'not a member' },
    ],
  },
  {
    name: 'two edits of the same text at once: the first stays, the second is kept as a conflict',
    people: { ann: 'owner' },
    steps: [
      { as: 'ann', op: note('n1', { ...base, text: 'Port 8080.' }), ok: true },
      { as: 'ann', op: note('n1', { text: 'Port 9090.' }, { text: 'Port 8080.' }), ok: true },
      {
        as: 'ann',
        op: note('n1', { text: 'Port 7070.' }, { text: 'Port 8080.' }),
        ok: true,
        data: { text: 'Port 9090.', conflict: { field: 'text', value: 'Port 7070.' } },
      },
    ],
  },
  {
    name: 'research and web notes wait for a teammate, who can OK them; the author cannot',
    people: { ann: 'owner', bob: 'member' },
    steps: [
      {
        as: 'ann',
        op: note('n1', { ...base, source: 'research', text: 'Batch 64 is faster.' }),
        ok: true,
        data: { held: true },
      },
      { as: 'ann', op: note('n1', { held: false }), ok: false, error: 'teammate has to OK' },
      { as: 'bob', op: note('n1', { held: true }), ok: false, error: 'Only the author can hold' },
      { as: 'bob', op: note('n1', { held: false }), ok: true, data: { held: false } },
    ],
  },
  {
    name: 'in a private workspace nothing waits for an OK',
    people: { ann: 'owner' },
    personal: true,
    steps: [
      {
        as: 'ann',
        op: note('n1', { ...base, source: 'web', text: 'The docs moved.' }),
        ok: true,
        data: { source: 'web' },
      },
    ],
  },
  {
    name: "a note's source never changes, and an edit from another computer is still accepted",
    people: { ann: 'owner' },
    steps: [
      { as: 'ann', op: note('n1', { ...base, source: 'manual', text: 'Tabs.' }), ok: true },
      {
        as: 'ann',
        op: note('n1', { text: 'Spaces.', source: 'session' }, { text: 'Tabs.' }),
        ok: true,
        data: { text: 'Spaces.', source: 'manual' },
      },
    ],
  },
  {
    name: 'a deleted note keeps no text; only its author can bring it back',
    people: { ann: 'owner', bob: 'member' },
    steps: [
      { as: 'bob', op: note('n1', { ...base, text: 'A draft idea.' }), ok: true },
      { as: 'bob', op: { kind: 'note', uid: 'n1', deleted: true }, ok: true, deleted: true },
      { as: 'bob', op: { kind: 'note', uid: 'n1', deleted: true }, ok: true, deleted: true },
      { as: 'ann', op: note('n1', { ...base, text: 'Mine now.' }), ok: false, error: 'deleted' },
      {
        as: 'bob',
        op: note('n1', { ...base, text: 'Back again.' }),
        ok: true,
        data: { text: 'Back again.' },
      },
    ],
  },
  {
    name: 'an owner can delete a teammate’s note; a member cannot',
    people: { ann: 'owner', bob: 'member', cat: 'member' },
    steps: [
      { as: 'bob', op: note('n1', { ...base, text: 'Wrong note.' }), ok: true },
      { as: 'cat', op: { kind: 'note', uid: 'n1', deleted: true }, ok: false, error: 'author' },
      { as: 'ann', op: { kind: 'note', uid: 'n1', deleted: true }, ok: true, deleted: true },
    ],
  },
  {
    name: 'votes and runs carry their owner in the id; unknown fields and secrets are refused',
    people: { ann: 'owner', bob: 'member' },
    steps: [
      { as: 'ann', op: note('n1', { ...base, text: 'Cache the build.' }), ok: true },
      {
        as: 'bob',
        op: { kind: 'vote', uid: 'n1:$ann', patch: { note: 'n1', value: 1 } },
        ok: false,
        error: 'your id',
      },
      {
        as: 'bob',
        op: { kind: 'vote', uid: 'n1:$bob', patch: { note: 'n1', value: 1 } },
        ok: true,
      },
      {
        as: 'bob',
        op: { kind: 'run', uid: '$ann:r1', patch: { name: 'speed' } },
        ok: false,
        error: 'your id',
      },
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r1', patch: { name: 'speed', goal: 'faster', best: 3.5 } },
        ok: true,
      },
      {
        as: 'ann',
        op: { kind: 'run', uid: '$bob:r1', patch: { name: 'x' } },
        ok: false,
        error: 'author',
      },
      // 0.29 (`run-kind`): a run may say its kind, one of three.
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r2', patch: { name: 'tests', kind: 'build' } },
        ok: true,
        data: { kind: 'build' },
      },
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r3', patch: { name: 'tests', kind: 'poem' } },
        ok: false,
        error: 'not valid',
      },
      // 0.30 (`run-tried`): a run may carry its measured attempts, at most 40 flat rows.
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r4', patch: { name: 'tests', tried: [tried(1), tried(2)] } },
        ok: true,
        data: { tried: [tried(1), tried(2)] },
      },
      {
        as: 'bob',
        op: {
          kind: 'run',
          uid: '$bob:r5',
          patch: { name: 'tests', tried: Array.from({ length: 41 }, (_, i) => tried(i + 1)) },
        },
        ok: false,
        error: 'not valid',
      },
      {
        as: 'bob',
        op: {
          kind: 'run',
          uid: '$bob:r6',
          patch: { name: 'tests', tried: [{ ...tried(1), measured: { value: 15 } }] },
        },
        ok: false,
        error: 'not valid',
      },
      // 0.33 (`run-evidence`): a run may carry its evidence, a record `evidenceProblem` accepts.
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r7', patch: { name: 'tests', evidence: evidence() } },
        ok: true,
        data: { evidence: evidence() },
      },
      {
        as: 'bob',
        op: {
          kind: 'run',
          uid: '$bob:r8',
          patch: { name: 'tests', evidence: { ...evidence(), colour: 'red' } },
        },
        ok: false,
        error: 'not valid',
      },
      {
        as: 'bob',
        op: {
          kind: 'run',
          uid: '$bob:r9',
          patch: {
            name: 'tests',
            evidence: {
              ...evidence(),
              checks: [
                {
                  ...evidence().checks[0],
                  command: `export TOKEN=${['ghp', 'abcdefghij0123456789'].join('_')}`,
                },
              ],
            },
          },
        },
        ok: false,
        error: 'not valid',
      },
      // 0.34 (`evidence-2`): the evidence may be version 2, with at most 5 team rules.
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r10', patch: { name: 'tests', evidence: evidence2(2) } },
        ok: true,
        data: { evidence: evidence2(2) },
      },
      {
        as: 'bob',
        op: { kind: 'run', uid: '$bob:r11', patch: { name: 'tests', evidence: evidence2(6) } },
        ok: false,
        error: 'not valid',
      },
      { as: 'ann', op: note('n2', { ...base, text: 'x', colour: 'red' }), ok: false },
      {
        as: 'ann',
        op: note('n3', { ...base, text: 'key sk-ant-abcdefgh12345678' }),
        ok: false,
        error: 'seems to contain',
      },
      {
        as: 'ann',
        op: { kind: 'comment', uid: 'c1', patch: { on: 'note:n1', text: 'Thanks.' } },
        ok: true,
      },
    ],
  },
];

/**
 * Run one scenario. `push` sends an op as a person and returns the server's answer; `id` gives a
 * person's user id. Returns a list of what went wrong (empty when the scenario passes).
 */
export async function runScenario(
  scenario: Scenario,
  io: {
    id(person: string): string;
    push(person: string, op: Omit<PushOp, 'opId' | 'project'>): Promise<PushResult>;
  },
): Promise<string[]> {
  const problems: string[] = [];
  const fill = (text: string) => text.replace(/\$(\w+)/g, (_, name: string) => io.id(name));
  for (const [i, step] of scenario.steps.entries()) {
    const where = `${scenario.name}, step ${i + 1}`;
    const result = await io.push(step.as, { ...step.op, uid: fill(step.op.uid) });
    if (result.ok !== step.ok) {
      problems.push(`${where}: expected ok=${step.ok}, got ${JSON.stringify(result)}`);
      continue;
    }
    if (step.error && !(result.error ?? '').includes(step.error))
      problems.push(`${where}: expected "${step.error}" in "${result.error}"`);
    const record = result.record;
    if (step.version !== undefined && record?.version !== step.version)
      problems.push(`${where}: expected version ${step.version}, got ${record?.version}`);
    if (step.deleted !== undefined) {
      if (!!record?.deleted !== step.deleted) problems.push(`${where}: deleted flag differs`);
      if (step.deleted && Object.keys(record?.data ?? {}).length)
        problems.push(`${where}: a deleted record still carries data`);
    }
    for (const [key, value] of Object.entries(step.data ?? {})) {
      const got = record?.data[key];
      const matches =
        key === 'conflict' && value && typeof value === 'object'
          ? Object.entries(value).every(
              ([k, v]) => (got as Record<string, unknown> | undefined)?.[k] === v,
            )
          : JSON.stringify(got) === JSON.stringify(value);
      if (!matches)
        problems.push(`${where}: ${key} is ${JSON.stringify(got)}, not ${JSON.stringify(value)}`);
    }
  }
  return problems;
}
