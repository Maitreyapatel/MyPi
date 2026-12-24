// 0.35 (STEP3 A9): a teammate's request in the terminal: the plan as `mypi team thread` prints it, and that
// `mypi team start` shows it, asks, and starts that very plan, or nothing. An agent has no way through it.
import { describe, expect, it } from 'vitest';
import { planLines, threadCli, type Cli } from '@mypi/team';
import type { PlanView, RequestView, ThreadPage } from '@mypi/shared';

const AT = new Date(2026, 11, 3, 12).getTime();
const ID = 'th_0123456789abcdefghijklmn';
const thread = {
  id: ID,
  kind: 'work',
  state: 'passed',
  title: 'Call it state',
  team: { id: 't', name: 'Acme' },
  project: null,
  mine: false,
  with: { id: 'u_ann', name: 'Ann' },
  words: 'Waiting for you.',
  needsYou: true,
  notSent: null,
  messages: [],
  quotes: [],
  draft: null,
} as unknown as ThreadPage;
const plan: PlanView = {
  goal: 'The orders route names its field state.',
  title: '',
  check: 'node .mypi/research/request-1a2b3c/state.test.js',
  test: { name: 'state.test.js', text: "const a = 1;\nif (a) throw new Error('no');\n" },
  files: ['src/**', 'test/**'],
  tests: 'npm test',
  condition: 'Keep the old name too.',
  network: false,
  pr: false,
  at: AT,
  print: 'print-1',
  project: { key: 'github.com/acme/api', name: 'api' },
  base: { branch: 'main', commit: 'abcdef0123456789', at: AT },
  why: 'It is set in one place.',
  unsure: 'Who reads the old name?',
  trial: { state: 'fails', text: 'It fails today, as it should.', tail: '' },
  stops: null,
  marks: [],
  repeatsRequest: false,
  keeps: [],
  used: [],
  read: [],
};
const view = (patch: Partial<RequestView> = {}, of: Partial<PlanView> = {}): RequestView => ({
  state: 'ready',
  plan: { ...plan, ...of },
  why: null,
  run: null,
  standards: ['Every change has a test'],
  limits: { attempts: 3, minutes: 30, attemptMinutes: 10 },
  sandbox: true,
  opinion: null,
  projects: [],
  ...patch,
});
/** A command line whose person says these answers, one to each question. */
function cli(request: RequestView, answers: boolean[], started: object[] = []) {
  const calls: [string, Record<string, unknown>][] = [];
  const asked: string[] = [];
  const said: string[] = [];
  const turns = [...started];
  const made = {
    command: 'mypi',
    flags: { json: false, values: new Map(), positionals: [ID.slice(0, 11)] },
    flag: () => undefined,
    out: (text = '') => void said.push(text),
    emit: (_flags: unknown, _value: unknown, render: () => string | string[]) =>
      void said.push([render()].flat().join('\n')),
    confirm: async (question: string, yes: boolean) => {
      asked.push(question);
      return yes || (answers.shift() ?? false);
    },
    call: async (path: string, body: Record<string, unknown> = {}) => {
      calls.push([path, body]);
      if (path === '/threads/get' || path === '/threads/read') return thread;
      if (path === '/threads/plan') return request;
      if (path === '/threads/start') return turns.shift() ?? { started: true, run: 'run-12345678' };
      return { sent: true };
    },
  } as unknown as Cli;
  return { made, calls, asked, said, starts: () => calls.filter(([p]) => p === '/threads/start') };
}

describe('the plan in the terminal', () => {
  const lines = (patch: Partial<RequestView>, of: Partial<PlanView> = {}) =>
    planLines(view(patch, of), thread).join('\n');
  it('says all that would be started, and how', () => {
    expect(planLines(view(), thread)).toEqual([
      '',
      "Your MyPi's plan for it in api (only you see this):",
      '  Goal: The orders route names its field state.',
      '  Title of the pull request: The orders route names its field state',
      '  Done when this passes: node .mypi/research/request-1a2b3c/state.test.js',
      '    It fails today, as it should.',
      '    It runs a test of its own, state.test.js:',
      '      | const a = 1;',
      "      | if (a) throw new Error('no');",
      '      | ',
      '  And this, on every change: npm test',
      '  May change: src/**, test/**',
      '  Starts from: main, fetched first (last seen abcdef0 of 2026-12-03)',
      '  Why:',
      '    It is set in one place.',
      '  Decide first:',
      '    Who reads the old name?',
      '  You ask of it:',
      '    Keep the old name too.',
      '  Your standards go with it:',
      '    Every change has a test',
      '  Network: off. Pull request when it passes: you open it.',
      '  At most 3 attempts and 30 minutes, 10 for each attempt.',
      '  It works in a copy, in a sandbox.',
      '  At the end the check runs 3 times. No second opinion here.',
      '',
      'Start it: `mypi team start th_01234567`.',
      'Not now: `mypi team decline th_01234567 ["why"]`.',
      'Change the plan in your browser: `mypi ui`.',
    ]);
  });
  it('names who gives a second opinion, when somebody here can', () => {
    expect(planLines(view({ opinion: 'Codex' }), thread)).toContain(
      '  At the end the check runs 3 times, and Codex gives a second opinion.',
    );
  });
  it('shows what hides in a command, and steers no screen', () => {
    const text = planLines(
      view({}, { check: 'npm test\u001b[8m; rm x', goal: 'A\u001b[2J goal', why: 'x\u202ey' }),
      thread,
    ).join('\n');
    expect(text).toContain('npm test\\x1b[8m; rm x');
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u202e]/);
  });
  it('says why there is none, why it cannot be started, and what became of the work', () => {
    expect(lines({ state: 'none', plan: null, why: 'No folder is here.' })).toContain(
      'There is no plan. No folder is here.',
    );
    expect(lines({ state: 'writing', plan: null })).toContain('is writing a plan');
    expect(lines({}, { stops: 'Change the check first. It passes already.' })).toContain(
      'It cannot be started: Change the check first. It passes already.',
    );
    expect(lines({}, { stops: 'x' })).not.toContain('mypi team start');
    expect(lines({ sandbox: false })).toContain("The agent's commands run as you.");
    const run = {
      ...{ id: 'r', name: 'request-1a2b3c', line: 'The work has begun.', ended: false },
      ...{ passed: false, pull: null },
    };
    expect(lines({ state: 'started', run })).toBe(
      '\nThe work has begun.\n  See it: `mypi research status request-1a2b3c`.',
    );
  });
  it('under work that passed: how to open its pull request, why it did not go, or where it is', () => {
    const run = {
      ...{ id: 'r', name: 'request-1a2b3c', line: 'The check passed 3 of 3 times.', ended: true },
      ...{ passed: true, pull: null },
    };
    const open = 'Open its pull request: `mypi research pr request-1a2b3c`.';
    expect(lines({ run })).toContain(open);
    const problem = { text: 'Nothing was pushed.', fix: 'Try again.', at: 1 };
    const failed = lines({ run: { ...run, pull: { problem, noTest: true } } });
    expect(failed).toContain('Nothing was pushed. Try again.');
    expect(failed).toContain('The change brings no test of the project’s own.');
    expect(failed).toContain(open);
    const url = 'https://github.com/acme/api/pull/7';
    const there = lines({ run: { ...run, pull: { url, number: 7 } } });
    expect(there).toContain(`The pull request: ${url}`);
    expect(there).not.toContain(open);
    // Work that did not pass has none.
    expect(lines({ run: { ...run, passed: false } })).not.toMatch(/(?:The|its) pull request:/);
  });
  it('is under a thread only for the person it came to, at a terminal', async () => {
    const own = cli(view(), []);
    await threadCli('thread', own.made, () => true);
    expect(own.said.join('\n')).toContain("Your MyPi's plan");
    expect(own.said.join('\n')).toContain('Answer instead: `mypi team reply');
    const agent = cli(view(), []);
    await threadCli('thread', agent.made, () => false);
    expect(agent.calls.map(([path]) => path)).toEqual(['/threads/read']);
  });
});

describe('mypi team start', () => {
  it('shows the plan, asks, and starts the plan it showed', async () => {
    const { made, said, asked, starts } = cli(view(), [true]);
    await threadCli('start', made, () => true);
    expect(said.join('\n')).toContain('  Goal: The orders route names its field state.');
    expect(asked).toEqual(['Start it?']);
    expect(starts()).toEqual([['/threads/start', { id: ID, print: 'print-1' }]]);
    expect(said.at(-1)).toContain('Started. Ann reads that your MyPi is working on it.');
  });
  it('starts nothing without a yes, and an agent is not even asked', async () => {
    for (const answers of [[], [false]]) {
      const { made, said, starts } = cli(view(), answers);
      await threadCli('start', made, () => true);
      expect([starts(), said.at(-1)]).toEqual([[], 'Nothing started.']);
    }
    for (const sub of ['start', 'decline']) {
      const { made, calls, asked } = cli(view(), [true, true, true]);
      await expect(threadCli(sub, made, () => false)).rejects.toThrow('Only you');
      expect([calls, asked]).toEqual([[], []]);
    }
  });
  it('asks by itself about no sandbox, a private note, and the last code that is here', async () => {
    const note = {
      kind: 'note' as const,
      id: 1,
      text: 'It is sold in March.',
      project: 'api',
      at: AT,
      private: true,
      cited: true,
    };
    const marked = view({ sandbox: false }, { marks: [{ part: 'goal', source: note }] });
    const offer = { branch: 'main', commit: 'abcdef0123', at: AT, why: 'It could not be reached.' };
    const all = cli(marked, [true, true, true, true], [{ started: false, offer }]);
    await threadCli('start', all.made, () => true);
    expect(all.asked).toEqual([
      "The project's people will read those words of a private note. Let them go?",
      "The agent's commands would run as you, for this request. Go on?",
      'Start it?',
      'Start from the code that is here, main at abcdef0 of 2026-12-03?',
    ]);
    const body = { id: ID, print: 'print-1', private: true, unsandboxed: true };
    expect(all.starts().map(([, sent]) => sent)).toEqual([body, { ...body, base: 'abcdef0123' }]);
    // Each no is a no.
    for (let yes = 0; yes < 3; yes++) {
      const { made, starts } = cli(marked, Array<boolean>(yes).fill(true));
      await threadCli('start', made, () => true);
      expect(starts()).toEqual([]);
    }
    const kept = cli(marked, [true, true, true, false], [{ started: false, offer }]);
    await threadCli('start', kept.made, () => true);
    expect(kept.starts()).toHaveLength(1);
    expect(kept.said.at(-1)).toBe('Nothing started.');
  });
  it('a plan that cannot be started is shown, and nothing is asked', async () => {
    const { made, asked, starts } = cli(view({}, { stops: 'It passes already.' }), [true]);
    await expect(threadCli('start', made, () => true)).rejects.toThrow('It cannot be started');
    expect([asked, starts()]).toEqual([[], []]);
    const none = cli(view({ state: 'none', plan: null }), [true]);
    await expect(threadCli('start', none.made, () => true)).rejects.toThrow('There is no plan');
  });
});

it('mypi team decline says "not now", with why', async () => {
  const { made, calls, said } = cli(view(), []);
  made.flags.positionals.push('After', 'the', 'release');
  await threadCli('decline', made, () => true);
  expect(calls.at(-1)).toEqual(['/threads/decline', { id: ID, why: 'After the release' }]);
  expect(said).toEqual(['Ann reads: not now, and why.']);
});
