import { describe, expect, it } from 'vitest';
import {
  firstMessageId,
  mayMove,
  MESSAGE_ID,
  messageProblem,
  seenProblem,
  sourceProblem,
  THREAD_ID,
  THREAD_KINDS,
  THREAD_LIMITS,
  THREAD_MOVES,
  THREAD_STATES,
  threadBodyProblem,
  threadTitle,
  type ThreadActor,
  type ThreadKind,
  type ThreadState,
} from '@mypi/protocol';

// 0.35 (STEP3 A5): the words a client and a server share for threads between two people.
const TOKEN = ['ghp', 'abcdefghij0123456789'].join('_');
const thread = 'th_0123456789abcdefghijkl';
const start = { id: thread, to: 'u_ben', kind: 'ask', text: 'Which port does the API use?' };
const message = { id: 'tm_0123456789abcdefghijkl', text: 'Port 8080.', via: 'mypi' };
const note = {
  kind: 'note',
  uid: 'n_1',
  project: 'api',
  text: 'The API listens on port 8080.',
  at: 1_765_000_000_000,
};

/**
 * Every allowed move, written out by hand: for each state, where it may go and who may send it
 * there (a asker, o owner, c the owner's computer). What is not here must be refused.
 */
const ASK: Partial<Record<ThreadState, Partial<Record<ThreadState, string>>>> = {
  waiting: { answered: 'oc', passed: 'c', closed: 'ao' },
  passed: { answered: 'o', waiting: 'a', closed: 'ao' },
  answered: { passed: 'o', waiting: 'a', closed: 'ao' },
};
const WORK: typeof ASK = {
  waiting: { answered: 'o', passed: 'c', declined: 'o', closed: 'ao' },
  passed: { answered: 'o', waiting: 'a', declined: 'o', working: 'c', closed: 'ao' },
  answered: { passed: 'o', waiting: 'a', closed: 'ao' },
  working: { checked: 'c', failed: 'c', declined: 'c', closed: 'ao' },
  checked: { proposed: 'c', declined: 'o', working: 'c', closed: 'ao' },
  proposed: { waiting: 'a', closed: 'ao' },
  declined: { waiting: 'a', working: 'c', closed: 'ao' },
  failed: { waiting: 'a', working: 'c', closed: 'ao' },
};
const ACTORS: [string, ThreadActor][] = [
  ['a', 'asker'],
  ['o', 'owner'],
  ['c', 'computer'],
];

describe('the moves of a thread', () => {
  for (const [kind, table] of [
    ['ask', ASK],
    ['work', WORK],
  ] as [ThreadKind, typeof ASK][])
    for (const from of THREAD_STATES)
      it(`${kind}: from ${from}, exactly the moves in the table, each by exactly who may`, () => {
        for (const to of THREAD_STATES)
          for (const [letter, actor] of ACTORS)
            expect(mayMove(kind, from, to, actor), `${from} → ${to} by ${actor}`).toBe(
              !!table[from]?.[to]?.includes(letter),
            );
      });

  it('a caller who is both the owner and their computer may do what either may', () => {
    expect(mayMove('work', 'passed', 'working', ['owner'])).toBe(false);
    expect(mayMove('work', 'passed', 'working', ['owner', 'computer'])).toBe(true);
    expect(mayMove('work', 'passed', 'answered', ['owner', 'computer'])).toBe(true);
    expect(mayMove('ask', 'waiting', 'answered', [])).toBe(false);
  });

  it('the asker never answers, passes on or starts work; work is never answered by a computer', () => {
    for (const kind of THREAD_KINDS)
      for (const from of THREAD_STATES)
        for (const to of ['answered', 'passed', 'working', 'checked', 'proposed'] as const)
          expect(mayMove(kind, from, to, 'asker'), `${kind} ${from} → ${to}`).toBe(false);
    for (const from of THREAD_STATES)
      expect(mayMove('work', from, 'answered', 'computer'), from).toBe(false);
  });

  it('lists each move once, none to where it is, and none for a state a question never has', () => {
    const seen = new Set<string>();
    for (const move of THREAD_MOVES)
      for (const kind of move.kind ? [move.kind] : THREAD_KINDS) {
        const key = `${kind} ${move.from} ${move.to}`;
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
        expect(move.from).not.toBe(move.to);
        if (kind === 'ask')
          expect(['waiting', 'passed', 'answered', 'closed']).toEqual(
            expect.arrayContaining([move.from, move.to]),
          );
      }
  });
});

describe('a new thread', () => {
  it('names a person, a kind and a message, and maybe a project by its key', () => {
    expect(threadBodyProblem(start)).toBeNull();
    expect(threadBodyProblem({ ...start, kind: 'work' })).toBeNull();
    for (const project of ['github.com/acme/api', 'folder:0a1b2c3d4e5f6a7b8c', 'handbook:t_acme'])
      expect(threadBodyProblem({ ...start, project }), project).toBeNull();
    for (const project of ['', 'api', 'me:', 'home:', 'legacy:unknown', 7, null])
      expect(threadBodyProblem({ ...start, project }), String(project)).toContain('not a project');
    for (const id of ['', 'th_short', 'tm_0123456789abcdefghijkl', `${thread}/x`, 5])
      expect(threadBodyProblem({ ...start, id }), String(id)).toContain('thread id');
    for (const to of ['', 'ben@example.com', 'a/b', null])
      expect(threadBodyProblem({ ...start, to }), String(to)).toContain('teammate');
    expect(threadBodyProblem({ ...start, kind: 'chat' })).toContain('ask or to request');
    for (const body of [null, 'ask', [], { ...start, title: 'x' }, { ...start, via: 'mypi' }])
      expect(threadBodyProblem(body), JSON.stringify(body)).toContain('A new thread is');
  });

  it('its message has something in it, fits, hides nothing and holds no secret', () => {
    const says = (text: unknown) => threadBodyProblem({ ...start, text });
    expect(says('Two lines:\n\t- and a tab')).toBeNull();
    expect(says('x'.repeat(THREAD_LIMITS.text))).toBeNull();
    expect(says('x'.repeat(THREAD_LIMITS.text + 1))).toBe(
      'A message has at most 4,000 characters.',
    );
    for (const empty of ['', ' \n ', undefined, 3])
      expect(says(empty)).toContain('Write a message');
    for (const hidden of ['\u001b[2J', '\u202e', '\u200b', '\r'])
      expect(says(`a${hidden}b`)).toContain('hides text');
    expect(says(`Use ${TOKEN}`)).toBe('Not sent: it seems to contain an API key or token.');
  });

  it('is called by the first line that says something, cut to 120', () => {
    expect(threadTitle('\n  Which   port?\nI need it today.')).toBe('Which port?');
    expect(threadTitle('x'.repeat(120))).toBe('x'.repeat(120));
    expect(threadTitle('x'.repeat(121))).toBe(`${'x'.repeat(119)}…`);
    const emoji = threadTitle('👍'.repeat(100));
    expect(emoji.length).toBeLessThanOrEqual(THREAD_LIMITS.title);
    expect(emoji).toBe(`${'👍'.repeat(59)}…`);
  });

  it('has a first message with an id both sides can work out', () => {
    expect(thread).toMatch(THREAD_ID);
    expect(firstMessageId(thread)).toBe('tm_0123456789abcdefghijkl');
    expect(firstMessageId(thread)).toMatch(MESSAGE_ID);
  });
});

it('looking at a thread says up to which change, and nothing else', () => {
  expect(seenProblem({ seq: 0 })).toBeNull();
  expect(seenProblem({ seq: 41 })).toBeNull();
  for (const body of [null, {}, { seq: -1 }, { seq: 1.5 }, { seq: '4' }, { seq: 4, at: 1 }])
    expect(seenProblem(body), JSON.stringify(body)).toContain('{ seq }');
});

describe('a message', () => {
  it('has an id, a text and who wrote it', () => {
    expect(messageProblem(message)).toBeNull();
    expect(messageProblem({ ...message, via: 'person', sources: [] })).toBeNull();
    expect(messageProblem({ ...message, id: thread })).toContain('message id');
    expect(messageProblem({ ...message, via: 'bot' })).toContain('who wrote it');
    expect(messageProblem({ ...message, text: `Use ${TOKEN}` })).toContain('API key or token');
    for (const body of [undefined, [], { ...message, draft: true }, { ...message, opened: 1 }])
      expect(messageProblem(body), JSON.stringify(body)).toContain('A message is');
  });

  it('names at most 20 sources, and only an answer names any', () => {
    const many = (n: number) => ({ ...message, sources: Array.from({ length: n }, () => note) });
    expect(messageProblem(many(20))).toBeNull();
    expect(messageProblem(many(21))).toContain('at most 20 sources');
    expect(messageProblem({ ...message, sources: note })).toContain('at most 20 sources');
    expect(messageProblem(many(1), 'owner')).toBeNull();
    expect(messageProblem(many(1), 'asker')).toContain('Only an answer');
    expect(messageProblem(many(0), 'asker')).toBeNull();
    expect(messageProblem({ ...message, sources: [note, { kind: 'secret' }] })).toContain(
      'not valid',
    );
  });
});

describe('a source', () => {
  it('is a shared note quoted, one of their own notes, their page, or a file', () => {
    for (const source of [
      note,
      { kind: 'own' },
      { kind: 'page' },
      { kind: 'file', path: 'src/server/port.ts' },
    ])
      expect(sourceProblem(source), JSON.stringify(source)).toBeNull();
  });

  it('a private note or the page can carry nothing: not its words, its id, its project or date', () => {
    for (const kind of ['own', 'page'])
      for (const extra of [
        { uid: 'n_1' },
        { text: 'I am looking for another job.' },
        { project: 'api' },
        { at: 1 },
        { note: 42 },
      ])
        expect(sourceProblem({ kind, ...extra }), `${kind} ${JSON.stringify(extra)}`).toBe(
          `A source of kind "${kind}" says nothing else.`,
        );
  });

  it('refuses what is not whole, too long, hidden, outside the project, or a secret', () => {
    for (const source of [
      null,
      'own',
      {},
      { kind: 'summary' },
      { ...note, uid: 'a/b' },
      { ...note, uid: undefined },
      { ...note, project: '' },
      { ...note, project: 'x'.repeat(201) },
      { ...note, project: 'a\nb' },
      { ...note, text: '' },
      { ...note, text: 'x'.repeat(601) },
      { ...note, text: 'a\u202eb' },
      { ...note, at: 'today' },
      { ...note, private: true },
      { kind: 'file' },
      { kind: 'file', path: '' },
      { kind: 'file', path: '/etc/passwd' },
      { kind: 'file', path: 'src/../../other' },
      { kind: 'file', path: 'a\u0000b' },
      { kind: 'file', path: 'x'.repeat(301) },
      { kind: 'file', path: 'a.ts', text: 'const a = 1;' },
    ])
      expect(sourceProblem(source), JSON.stringify(source)).toBe(
        'A source of the message is not valid.',
      );
    expect(sourceProblem({ ...note, text: `Use ${TOKEN}` })).toContain('seems to contain');
    expect(sourceProblem({ kind: 'file', path: `keys/${TOKEN}/a` })).toContain('seems to contain');
  });
});
