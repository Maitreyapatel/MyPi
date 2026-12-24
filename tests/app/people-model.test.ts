// What the pages of people, threads and Your MyPi say (0.35, apps/web/src/people/model.ts): pure.
import { expect, test } from 'vitest';
import { copiedLines } from '@mypi/research';
import {
  AGENT_USES,
  EVERYONE as EVERYONE_HERE,
  LIMITS,
  THREAD_LIMITS,
  type ThreadLine,
} from '@mypi/shared';
import {
  allowWords,
  EVERYONE,
  lengthWords,
  LIMIT,
  namedUnder,
  askedIn,
  keptText,
  noteFrom,
  opensWords,
  stillCopied,
  takesWords,
  threadHead,
  threadWord,
  USES,
  usesFor,
} from '../../apps/web/src/people/model.js';

const line = (patch: Partial<ThreadLine>): ThreadLine => ({
  id: 'th_1',
  kind: 'ask',
  state: 'waiting',
  title: 'Which port?',
  team: { id: 't', name: 'Acme' },
  project: null,
  mine: true,
  with: { id: 'u_ben', name: 'Ben' },
  created: 0,
  updated: 0,
  words: '',
  needsYou: false,
  unread: false,
  sending: false,
  notSent: null,
  ...patch,
});

test('the sizes and names are those of the protocol', () => {
  expect(LIMIT).toEqual({
    message: THREAD_LIMITS.text,
    page: LIMITS.agentPage,
    note: LIMITS.noteText,
  });
  expect(EVERYONE).toBe(EVERYONE_HERE);
  expect(USES.map((u) => u.use)).toEqual(AGENT_USES);
  // No team has a project of your private workspace, so none can get answers from it.
  expect(usesFor(true).map((u) => u.use)).toEqual(['ask', 'never']);
});

test('what someone’s MyPi does, without a number and without a time', () => {
  const on = { on: true, answers: true, work: true };
  expect(takesWords(on)).toBe('Their MyPi answers and takes on work');
  expect(takesWords({ ...on, work: false })).toBe('Their MyPi answers');
  expect(takesWords({ ...on, answers: false })).toBe(
    'Their MyPi passes questions on, and takes on work',
  );
  expect(takesWords({ on: true, answers: false, work: false })).toBe(
    'Their MyPi passes questions on',
  );
  expect(takesWords({ ...on, on: false })).toBe('Not answering yet');
  expect(takesWords(on, true)).toBe('It answers and takes on work');
  expect(takesWords({ ...on, on: false }, true)).toBe('Off: teammates cannot ask it yet');
});

test('where a thread is: what did not go wins, then what needs you', () => {
  const label = (patch: Partial<ThreadLine>, now = 0) => threadWord(line(patch), now).label;
  expect(label({})).toBe('asking');
  expect(label({}, 61_000)).toBe('waiting');
  expect(label({ mine: false })).toBe('your MyPi is on it');
  expect(label({ mine: false, state: 'passed', needsYou: true })).toBe('needs you');
  expect(label({ state: 'passed' })).toBe('passed on');
  expect(label({ state: 'answered', unread: true })).toBe('new answer');
  expect(label({ state: 'answered' })).toBe('answered');
  expect(label({ state: 'answered', sending: true })).toBe('on its way');
  const notSent = { text: 'x', why: 'y', at: 1, whole: false };
  expect(label({ needsYou: true, sending: true, notSent })).toBe('not sent');
  // A state of a newer release keeps its own word.
  expect(label({ state: 'planned' as never })).toBe('planned');
  expect(threadHead(line({}))).toBe("You asked Ben's MyPi");
  expect(threadHead(line({ mine: false, kind: 'work' }))).toBe('Ben asks you for work');
});

test('copied lines are counted again as the text in the box changes', () => {
  const code = [
    'const waits = [1, 5, 30];',
    'for (const w of waits) {',
    '  await sleep(w);',
    '}',
    'await fail(file);',
  ];
  const text = `We wait longer each time:\n\n${code.join('\n')}\n\nThen it fails.`;
  // As the draft's own check found them.
  const copied = copiedLines(text, new Map([['src/uploads.ts', code.join('\n')]]));
  expect(stillCopied(text, copied)).toEqual([{ path: 'src/uploads.ts', lines: 5 }]);
  // Other spaces and an empty line between them change nothing.
  expect(stillCopied(text.replace('  await sleep', '\n      await   sleep'), copied)).toEqual([
    { path: 'src/uploads.ts', lines: 6 },
  ]);
  expect(stillCopied(text.replace(code[0]!, 'some waits'), copied)).toEqual([
    { path: 'src/uploads.ts', lines: 4 },
  ]);
  // Two lines in a row are not worth a word, nor is what you wrote yourself.
  expect(stillCopied(`${code[0]}\n${code[1]}\nand so on`, copied)).toEqual([]);
  expect(stillCopied('We wait longer each time.', copied)).toEqual([]);
});

test('what the teammate sees follows the words in the box: a file only when they name it', () => {
  const note = { kind: 'note' as const, uid: 'n_1', project: 'api', text: 'Five tries', at: 1 };
  const draft = {
    names: [note, { kind: 'file' as const, path: 'src/a.ts' }],
    files: ['src/a.ts', 'src/b.ts'],
  };
  expect(namedUnder(draft, 'See src/b.ts.')).toEqual([note, { kind: 'file', path: 'src/b.ts' }]);
  expect(namedUnder(draft, 'Five.')).toEqual([note]);
});

test('the question an answer is to: their last one, and none where they asked none', () => {
  const thread = (...said: [mine: boolean, text: string][]) => ({
    kind: 'ask',
    messages: said.map(([mine, text]) => ({ mine, text })),
  });
  const first: [boolean, string] = [false, 'Which port does staging use? '];
  expect(askedIn(thread(first))).toBe('Which port does staging use?');
  expect(askedIn(thread([false, 'the port of staging']))).toBe('the port of staging?');
  // Another question later is what the answer is to. A few more words about the first are no question.
  expect(askedIn(thread(first, [true, '4310.'], [false, 'And production?']))).toBe(
    'And production?',
  );
  expect(askedIn(thread(first, [false, 'I mean the new one.']))).toBe('');
  expect(askedIn({ ...thread([false, 'Add a retry button']), kind: 'work' })).toBe('');
});

test('what is kept of an answer begins with its question, when both fit in a note', () => {
  const asked = 'When do\n  releases go out?';
  expect(keptText(asked, ' On  Tuesdays. ')).toBe('When do releases go out? On Tuesdays.');
  // Too long together, or a question that is a page of its own: the answer alone, its beginning at most.
  const long = `${'It is tried again. '.repeat(40)}`;
  expect(keptText(asked, long)).toBe(noteFrom(long));
  expect(keptText('Why? '.repeat(60), 'On Tuesdays.')).toBe('On Tuesdays.');
  expect(keptText('', 'On Tuesdays.')).toBe('On Tuesdays.');
  // No answer yet: the question by itself is no note.
  expect(keptText(asked, '  ')).toBe('');
});

test('a short note from a long answer: whole sentences that fit', () => {
  expect(noteFrom('  Five\n tries. ')).toBe('Five tries.');
  const long = `${'It is tried again. '.repeat(40)}`;
  const note = noteFrom(long);
  expect(note.length).toBeLessThanOrEqual(600);
  expect(note.endsWith('It is tried again.')).toBe(true);
  expect(noteFrom('word '.repeat(200)).endsWith('word')).toBe(true);
  expect(noteFrom('x'.repeat(700))).toHaveLength(600);
  expect(lengthWords(1204, 4000)).toBe('1,204 of 4,000 characters');
  expect(lengthWords(4120, 4000)).toBe('120 characters too many');
  expect(lengthWords(4001, 4000)).toBe('1 character too many');
});

test('what a rule opens, counted, and what it gives', () => {
  const note = { id: 1, type: 'fact' as const, text: 'x', created: 1 };
  const summary = {
    id: 1,
    at: 1,
    goal: null,
    summary: 'x',
    decisions: [],
    openThreads: [],
    nextStep: null,
  };
  const nothing = { notes: [], summaries: [], about: [], personal: 3, shared: 4 };
  expect(opensWords(nothing)).toBe('');
  expect(opensWords({ ...nothing, notes: [note], summaries: [summary, summary] })).toBe(
    '1 private note and 2 session summaries',
  );
  expect(opensWords({ ...nothing, notes: [note, note], about: [note] })).toBe(
    '2 private notes and 1 note about you',
  );
  expect(allowWords({ notes: true, about: true })).toBe(
    'your private notes and session summaries, and notes about you',
  );
});
