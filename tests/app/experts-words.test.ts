// The words of experts (0.38) on the page and in a terminal: what one rests on, where a note came from, and the list.
import { expect, test } from 'vitest';
import type { ExpertView } from '@mypi/shared';
import {
  partsOf,
  projectsOf,
  restsOn,
  sinceWords,
  sourceOf,
  startLine,
  whereWords,
} from '../../apps/web/src/agents/model.js';
import { listLines } from '../../apps/mypi/src/commands/experts.js';

const DAY = 86_400_000;
const expert = (over: Partial<ExpertView> = {}): ExpertView => ({
  id: 1,
  scope: 'p1',
  topic: 4,
  name: 'Device files',
  slug: 'device-files',
  summary: 'Device files are latin1.',
  state: 'proposed',
  reason: null,
  notes: 7,
  sessions: 3,
  first: 0,
  last: 15 * DAY,
  fresh: 0,
  changed: { name: false, summary: false },
  lost: false,
  created: 1,
  decided: null,
  projectName: 'node-ini',
  sessionsUsed: 0,
  ...over,
});

test('what an expert rests on: notes, sessions and the time between the first and the last', () => {
  expect(restsOn(expert())).toBe('7 notes from 3 sessions, over 2 weeks');
  expect(restsOn(expert({ notes: 1, sessions: 1, last: 0 }))).toBe(
    '1 note from 1 session, on one day',
  );
  expect(restsOn(expert({ last: 5 * DAY }))).toBe('7 notes from 3 sessions, over 5 days');
  expect(restsOn(expert({ first: null }))).toBe('7 notes from 3 sessions');
});

test('beside it: how often one in use came along, and the notes not seen yet', () => {
  expect(sinceWords(expert())).toEqual([]);
  expect(sinceWords(expert({ state: 'used' }))).toEqual(['has not come along yet']);
  expect(sinceWords(expert({ state: 'used', sessionsUsed: 4, fresh: 1 }))).toEqual([
    'came along in 4 sessions',
    '1 new note since you looked',
  ]);
});

test('where an expert lives: another of your computers, only this one, or all of them (0.39)', () => {
  expect(whereWords(expert())).toBeNull();
  expect(whereWords(expert({ received: true }))).toBe('From another of your computers');
  expect(whereWords(expert({ here: true }))).toBe(
    'Only on this computer: it rests on a note you kept here',
  );
});

test('where a note came from, without the session’s id', () => {
  expect(sourceOf('session:claude:3f2a')).toBe('a Claude Code session');
  expect(sourceOf('session:codex:9b')).toBe('a Codex session');
  expect(sourceOf('session:2026-pi-session')).toBe('a Pi session');
  expect(sourceOf('research:t1')).toBe('a research run');
  expect(sourceOf('user')).toBe('you or an agent, on purpose');
});

test('the page groups by state, for the project chosen; projects are listed once, by name', () => {
  const all = [
    expert({ id: 1, state: 'used' }),
    expert({ id: 2, scope: 'p2', projectName: 'api' }),
    expert({ id: 3, state: 'aside' }),
  ];
  expect(projectsOf(all)).toEqual([
    { scope: 'p2', name: 'api' },
    { scope: 'p1', name: 'node-ini' },
  ]);
  const one = partsOf(all, 'p1');
  expect([one.proposed.length, one.used.length, one.aside.length]).toEqual([0, 1, 1]);
  expect(partsOf(all).proposed.map((e) => e.id)).toEqual([2]);
  expect(startLine(expert())).toBe('@device-files (Device files): Device files are latin1.');
});

test('mypi experts lists each in two lines, and says how a topic becomes one when there is none', () => {
  expect(listLines({ experts: [], waiting: 0 }, false)).toEqual([
    'No experts for this project yet.',
    'MyPi proposes one when a topic of a project has 3 notes from 2 sessions.',
  ]);
  const lines = listLines(
    {
      experts: [
        expert({ state: 'used', sessionsUsed: 2 }),
        expert({ id: 2, slug: 'tests', name: 'Tests' }),
      ],
      waiting: 2,
    },
    false,
  );
  expect(lines[0]).toBe(
    '  @device-files  in use · 7 notes from 3 sessions · came along in 2 sessions',
  );
  expect(lines[1]).toBe('      Device files are latin1.');
  expect(lines).toContain('  2 more proposals after these.');
  // One that waits for a name says so, in use and proposed.
  const waiting = listLines(
    {
      experts: [
        expert({ state: 'used', summary: '', unnamed: true }),
        expert({ id: 2, slug: 'tests', name: 'Tests', summary: '', unnamed: true }),
      ],
      waiting: 0,
    },
    false,
  );
  expect(waiting.filter((l) => l.startsWith('      '))).toEqual([
    '      MyPi names it again from its notes first, usually within 3 hours. It comes along then, or when you rename it.',
    '      After a yes, MyPi names it again from its notes first, unless you rename it. Its @name may change.',
  ]);
});
