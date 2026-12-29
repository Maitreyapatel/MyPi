import { describe, expect, it } from 'vitest';
import {
  actProblem,
  actsOn,
  columnOf,
  filePathProblem,
  filesProblem,
  goalCard,
  goalProblem,
  lineText,
  mayAct,
  toldProblem,
  type Goal,
  type GoalCheck,
} from '@mypi/protocol';

const NAMES = { ann: 'Ann', ben: 'Ben', chen: 'Chen' };
const TESTS: GoalCheck = { kind: 'command', command: 'pnpm test imports' };
const FAST: GoalCheck = {
  kind: 'number',
  name: 'time of pnpm test',
  unit: 's',
  direction: 'lower',
  target: 30,
  now: 41.2,
  noise: 2,
  key: 'test-time',
};
/** Ann wrote it. */
const goal = (more: Partial<Goal> = {}): Goal => ({
  id: 'g_0123456789abcdef',
  project: 'p_web',
  n: 12,
  text: 'Say why an import failed',
  why: null,
  check: TESTS,
  from: 'person',
  author: 'ann',
  owner: null,
  offered: null,
  taken: null,
  run: null,
  branch: null,
  passed: null,
  failed: null,
  pull: null,
  done: null,
  aside: null,
  created: 1,
  updated: 1,
  seq: 1,
  ...more,
});
const open = (head: string, headAt: number) => ({
  number: 214,
  state: 'open' as const,
  head,
  headAt,
});
const person = (id: string, leads = false) => ({ id, leads });
const says = (more: Partial<Goal>, me = 'ben') => {
  const { line, beside } = goalCard(goal(more), NAMES, person(me));
  return [line.tone, lineText(line, () => 'Monday'), beside];
};

describe('the column follows from the facts', () => {
  it.each<[string, Partial<Goal>, string | null]>([
    ['nobody has it', {}, 'take'],
    ['offered to Ben, who has not taken it', { offered: 'ben' }, 'take'],
    ['somebody has it', { owner: 'ben' }, 'work'],
    ['its check failed', { owner: 'ben', failed: { at: 5 } }, 'work'],
    ['its check passed', { owner: 'ben', passed: { how: 'fresh', at: 5 } }, 'checked'],
    [
      'the pull request holds what passed',
      {
        owner: 'ben',
        passed: { how: 'session', at: 5, commit: 'abc1234' },
        pull: open('abc1234', 9),
      },
      'checked',
    ],
    [
      'a commit came after the check',
      {
        owner: 'ben',
        passed: { how: 'session', at: 5, commit: 'abc1234' },
        pull: open('def5678', 9),
      },
      'work',
    ],
    [
      'the check ran on a commit that the pull request held before',
      {
        owner: 'ben',
        passed: { how: 'session', at: 10, commit: 'abc1234' },
        pull: { ...open('def5678', 9), was: ['abc1234'] },
      },
      'work',
    ],
    [
      'the check ran on a commit that is not pushed yet',
      {
        owner: 'ben',
        passed: { how: 'session', at: 10, commit: 'fed4321' },
        pull: { ...open('def5678', 9), was: ['abc1234'] },
      },
      'checked',
    ],
    [
      'a commit came after the check, and the pull request was closed',
      {
        owner: 'ben',
        passed: { how: 'session', at: 5, commit: 'abc1234' },
        pull: { ...open('def5678', 9), state: 'closed' as const },
      },
      'work',
    ],
    [
      'the check came after the last commit, and no commit is known',
      { owner: 'ben', passed: { how: 'session', at: 10 }, pull: open('def5678', 9) },
      'checked',
    ],
    ['its pull request was merged', { owner: 'ben', done: { at: 9, how: 'merged' } }, 'done'],
    [
      'done, and given back by someone who left',
      { done: { at: 9, how: 'said', by: 'ben' } },
      'done',
    ],
    ['passed, and nobody has it', { passed: { how: 'fresh', at: 5 } }, 'take'],
    ['set aside', { owner: 'ben', aside: { at: 9, by: 'ben' } }, null],
  ])('%s', (_, facts, column) => expect(columnOf(goal(facts))).toBe(column));
});

describe('who may do what', () => {
  const can = (facts: Partial<Goal>, id: string, leads = false, looks = true) =>
    actsOn(goal(facts), person(id, leads), looks).join(' ');
  it('a free goal: anyone takes it; who wrote it changes it, offers it or sets it aside', () => {
    expect(can({}, 'chen')).toBe('take');
    expect(can({}, 'ann')).toBe('take offer aside edit');
    expect(can({}, 'chen', true)).toBe('take aside');
  });
  it('one that somebody has: only they hand it over, give it back or say it is done', () => {
    expect(can({ owner: 'ben' }, 'ben')).toBe('offer free aside done');
    expect(can({ owner: 'ben' }, 'ann')).toBe('');
    expect(can({ owner: 'ben' }, 'chen')).toBe('');
    expect(can({ owner: 'ben' }, 'chen', true)).toBe('aside');
  });
  it('one that is offered: it is theirs when they take it, and nobody else can', () => {
    expect(can({ owner: 'ben', offered: 'chen' }, 'chen')).toBe('take refuse');
    expect(can({ owner: 'ben', offered: 'chen' }, 'ann')).toBe('');
    expect(can({ owner: 'ben', offered: 'chen' }, 'ben')).toBe('offer free aside done');
  });
  it('one that someone looks at: who wrote it, or who is named, or an owner when those have left', () => {
    const look = { owner: 'ben', check: { kind: 'look' } as GoalCheck };
    expect(can(look, 'ann')).toBe('good not-good');
    expect(can(look, 'chen')).toBe('');
    expect(can({ ...look, check: { kind: 'look', who: 'chen' } }, 'chen')).toBe('good not-good');
    expect(can({ ...look, check: { kind: 'look', who: 'chen' } }, 'ann')).toBe('');
    expect(can(look, 'chen', true, false)).toBe('aside good not-good');
    expect(can(look, 'ann', false, false)).toBe('');
    // Nobody looks at what is not at work.
    expect(can({ check: { kind: 'look' } }, 'ann')).toBe('take offer aside edit');
  });
  it('one that is over, or set aside: it can only come back', () => {
    const done = { owner: 'ben', done: { at: 9, how: 'said' as const, by: 'ben' } };
    expect([can(done, 'ben'), can(done, 'ann'), can(done, 'chen')]).toEqual(['again', 'again', '']);
    const aside = { owner: 'ben', aside: { at: 9, by: 'ben' } };
    expect([can(aside, 'ben'), can(aside, 'ann'), can(aside, 'chen')]).toEqual([
      'back',
      'back',
      '',
    ]);
  });
  it('deleting: an owner of the project always, who wrote it only while nobody has it', () => {
    const may = (facts: Partial<Goal>, id: string, leads = false) =>
      mayAct('delete', goal(facts), person(id, leads));
    expect([may({}, 'ann'), may({ owner: 'ben' }, 'ann'), may({ owner: 'ben' }, 'ben')]).toEqual([
      true,
      false,
      false,
    ]);
    expect([may({}, 'chen'), may({ owner: 'ben' }, 'chen', true)]).toEqual([false, true]);
  });
});

describe('what a card says', () => {
  it('to take', () => {
    expect(says({})).toEqual(['plain', 'done when `pnpm test imports` passes', 'written by Ann']);
    expect(says({ check: FAST, from: 'mypi' })).toEqual([
      'plain',
      'now 41.2 s ± 2, under 30 s wanted',
      'found by MyPi',
    ]);
    expect(says({ check: { ...FAST, target: null, noise: null } })[1]).toBe(
      'now 41.2 s, lower is better',
    );
    expect(says({ check: { kind: 'look' } })[1]).toBe('done when Ann looks at it');
    expect(says({ offered: 'ben' })[1]).toBe('offered to Ben');
    expect(says({ author: 'gone' })[2]).toBe('written by Former member');
  });
  it('at work', () => {
    const own = (more: Partial<Goal>) => says({ owner: 'ben', ...more });
    expect(own({})).toEqual(['work', 'done when `pnpm test imports` passes', null]);
    expect(own({ run: { uid: 'ben:t1', attempt: 4, of: 10 } })[1]).toBe('attempt 4 of 10');
    expect(own({ failed: { at: 5 } })[1]).toBe('`pnpm test imports` fails');
    const kb: GoalCheck = { ...FAST, unit: 'KB', now: 412, target: 300, noise: null };
    expect(own({ check: kb, failed: { at: 5, value: 366 } })[1]).toBe(
      '412 KB, now 366 KB, under 300 KB wanted',
    );
    expect(own({ pull: open('abc1234', 9) }).slice(1)).toEqual([
      'open, not checked yet',
      '#214 is open',
    ]);
    expect(own({ passed: { how: 'session', at: 5 }, pull: open('abc1234', 9) })[1]).toBe(
      'changed since it was checked',
    );
    expect(own({ offered: 'chen' })[1]).toBe('offered to Chen');
  });
  it('checked, and done', () => {
    const own = (more: Partial<Goal>) => says({ owner: 'ben', ...more });
    expect(own({ passed: { how: 'session', at: 5 } }).slice(0, 2)).toEqual([
      'good',
      '`pnpm test imports` passed',
    ]);
    const ms: GoalCheck = { ...FAST, unit: 'ms', now: 1240, target: 400 };
    expect(own({ check: ms, passed: { how: 'fresh', at: 5, of: [3, 3], value: 310 } })[1]).toBe(
      '1,240 ms, now 310 ms, 3 of 3 in a fresh copy',
    );
    expect(own({ check: { kind: 'look' }, passed: { how: 'look', at: 5, by: 'ann' } })[1]).toBe(
      'Ann looked at it',
    );
    const merged = { ...open('abc1234', 9), state: 'merged' as const };
    expect(own({ pull: merged, done: { at: 9, how: 'merged' } })).toEqual([
      'good',
      'merged Monday',
      '#214',
    ]);
    // Its owner's word is no check, and the card says so.
    expect(own({ done: { at: 9, how: 'said', by: 'ben' } }).slice(0, 2)).toEqual([
      'plain',
      'Ben says it is done, not checked',
    ]);
  });
});

describe('what a body may hold', () => {
  const body = (more: object = {}) => ({
    id: 'g_0123456789abcdef',
    text: 'Retry failed uploads',
    check: TESTS,
    ...more,
  });
  it('takes a goal, and says in a sentence why not', () => {
    expect(goalProblem(body())).toBeNull();
    expect(goalProblem(body({ check: FAST, from: 'mypi', offer: 'ben' }))).toBeNull();
    for (const [more, why] of [
      [{ id: 'x' }, 'The id of the goal is not valid.'],
      [{ text: ' ' }, 'The goal is empty.'],
      [{ text: 'a'.repeat(201) }, 'The goal has more than 200 characters.'],
      [{ text: 'two\nlines' }, 'The goal holds a line break or a character that cannot be seen.'],
      [
        { text: 'the key is sk-ant-0123456789abcdef' },
        'Not sent: the goal seems to contain an API key or token.',
      ],
      [{ take: true, offer: 'ben' }, 'It is yours, or for a teammate. Not both.'],
      [
        {
          check: {
            kind: 'command',
            command: 'curl -H "Authorization: Bearer 0123456789abcdef0123"',
          },
        },
        'Not sent: the command seems to contain a bearer token.',
      ],
      [
        { check: { kind: 'command', command: 'pnpm test', output: 'x' } },
        'Say when it is done: a command, a number, or that someone looks at it.',
      ],
      [{ check: { ...FAST, now: Number.NaN } }, 'A number of the goal is not valid.'],
      [{ check: { ...FAST, key: '../x' } }, 'The name of the measure is not valid.'],
      [{ notes: 'more' }, 'A new goal is { id, text, why, check, from, take, offer }.'],
    ] as const)
      expect(goalProblem(body(more)), JSON.stringify(more)).toBe(why);
  });
  it('an act names what it needs and nothing else', () => {
    expect(actProblem({ act: 'take' })).toBeNull();
    expect(actProblem({ act: 'good', saw: 'abc1234' })).toBeNull();
    expect(actProblem({ act: 'take', saw: 'abc1234' })).toBe('Say which commit you saw.');
    expect(actProblem({ act: 'offer', to: 'ben' })).toBeNull();
    expect(actProblem({ act: 'offer' })).toBe('Say which teammate it is for.');
    expect(actProblem({ act: 'take', to: 'ben' })).toBe('Say which teammate it is for.');
    expect(actProblem({ act: 'move' })).toBe('There is no such thing to do with a goal.');
    expect(actProblem({ act: 'done', text: 'x' })).toBe('Only "edit" changes the words.');
    expect(actProblem({ act: 'edit' })).toBe('Nothing is changed.');
  });
  it('a computer tells of the check alone: no output, no other command', () => {
    expect(
      toldProblem({ passed: { how: 'fresh', ago: 0, of: [3, 3], commit: 'abc1234' } }),
    ).toBeNull();
    expect(
      toldProblem({ run: { uid: 'ben:t1', attempt: 4, of: 10 }, branch: 'uploads' }),
    ).toBeNull();
    expect(toldProblem({ run: null, failed: { ago: 5, value: 3.5 } })).toBeNull();
    for (const odd of [
      {},
      { output: 'x' },
      { failed: { ago: 1, output: 'Error: …' } },
      { passed: { how: 'look', ago: 0 } },
      { passed: { how: 'fresh', ago: 0, of: [4, 3] } },
      { passed: { how: 'fresh', ago: 0, commit: 'main' } },
      { passed: { how: 'fresh', ago: -5 } },
      { branch: 'a\nb' },
    ])
      expect(toldProblem(odd), JSON.stringify(odd)).not.toBeNull();
  });
  it('names of files: no secret, nothing outside the project', () => {
    expect(filePathProblem('src/orders.ts')).toBeNull();
    for (const path of [
      '.env',
      'config/.env.local',
      'keys/id_rsa',
      '.ssh/config',
      '/etc/passwd',
      '../x.ts',
      'a//b',
      'a\\b',
      '',
      'a\nb',
      'x'.repeat(301),
      // Names that only sound like a secret, too.
      'deploy/production.env',
      'config/secrets.yml',
      'secrets.json',
      'client_secret.json',
      'infra/prod.tfvars',
      'terraform.tfstate.backup',
      'service-account.json',
      'gcp-key.json',
      '.vault-token',
      'token.txt',
      '.htpasswd',
      'ops/passwords.txt',
      'kubeconfig',
      'secring.gpg',
      '.SSH/config',
    ])
      expect(filePathProblem(path), path).not.toBeNull();
    // Code about them is no secret.
    for (const path of [
      'src/secrets.ts',
      'src/token.ts',
      'src/password-field.tsx',
      'docs/tokens.md',
      'src/keyboard.json',
      'env/readme.md',
    ])
      expect(filePathProblem(path), path).toBeNull();
    expect(filesProblem({ files: [{ path: 'src/a.ts', ago: 0 }] })).toBeNull();
    expect(filesProblem({ files: [{ path: 'src/a.ts', ago: 0, text: 'x' }] })).not.toBeNull();
    expect(
      filesProblem({ files: Array.from({ length: 101 }, () => ({ path: 'a', ago: 0 })) }),
    ).toBe('Send at most 100 files at once.');
  });
});
