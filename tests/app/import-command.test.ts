// What `mypi import` prints (0.40): the counts, where learning is, and what keeping would bring.
import { expect, test } from 'vitest';
import type { ImportInfo } from '@mypi/shared';
import { previewLines, statusLines } from '../../apps/mypi/src/commands/import.js';

const T = Date.UTC(2026, 2, 3, 12);
const info = (over: Partial<ImportInfo> = {}): ImportInfo => ({
  id: 'r1',
  created: T,
  folders: [],
  state: 'ready',
  found: {
    sessions: 528,
    byAgent: {
      'claude-code': { sessions: 412, projects: 38, since: T },
      chatgpt: { sessions: 116, projects: 0, since: T },
    },
    known: 140,
    empty: 3,
    subagents: 7,
    unreadable: 0,
    projects: 38,
    since: T,
  },
  calls: 1100,
  learned: { sessions: 0, calls: 0, notes: 0, ms: 0 },
  ...over,
});

test('before Start: what was found, the calls, and that nothing joins the memory yet', () => {
  expect(statusLines(null)[0]).toBe('No import is open.');
  expect(statusLines(info())).toEqual([
    'Found 528 sessions new to your memory, and 140 sessions it has already.',
    '  Claude Code  412 sessions, 38 projects, since Mar 3, 2026',
    '  ChatGPT      116 sessions, since Mar 3, 2026',
    '  Left out: 3 sessions where nobody said anything, 7 sub-agent runs.',
    'About 1,100 learning calls, all in one go. Nothing joins your memory before you keep it.',
    'Start: mypi import start',
  ]);
});

test('while learning: how far, how long, and why it waits', () => {
  const lines = statusLines(
    info({
      state: 'learning',
      learned: { sessions: 180, calls: 100, notes: 41, ms: 100 * 30_000 },
      waitUntil: T + 3_600_000,
      why: 'Rate limit reached.',
    }),
  );
  expect(lines.slice(4)).toEqual([
    'Learning: 180 of 528 sessions, 100 calls, 41 notes in the draft. About 8 h left.',
    expect.stringMatching(/^Waiting until \d+:\d\d [AP]M: Rate limit reached\.$/),
    'See the notes: mypi import show. Keep them: mypi import keep.',
  ]);
});

test('what keeping would bring, by project', () => {
  const note = { v: 'x', type: 'fact', session: 's', agent: 'codex' as const, at: T };
  expect(
    previewLines({
      groups: [
        {
          project: 'p1',
          name: 'acme/api',
          isNew: true,
          team: true,
          sessions: 64,
          v: 'g',
          notes: [{ ...note, id: 1, text: 'The release needs the Mac build before the tag.' }],
          topics: [{ name: 'Releases', notes: 1 }],
          experts: ['Releases'],
        },
      ],
      about: [{ ...note, id: 2, text: 'Prefers short answers.', agent: 'chatgpt', at: null }],
      kept: 0,
    }),
  ).toEqual([
    'acme/api · new project · 64 sessions · 1 note · 1 topic · 1 expert · kept on this computer until you share',
    '    The release needs the Mac build before the tag.  (Codex, Mar 3, 2026)',
    'About you · 1 note',
    '    Prefers short answers.  (ChatGPT)',
  ]);
});

test('who a session came from, by its id, in words', async () => {
  const { sourceLabel, sourceOf } = await import('@mypi/shared');
  const { viaAgent } = await import('../../apps/web/src/util.js');
  expect(sourceOf('session:opencode:ses_a')).toBe('opencode');
  expect(sourceOf('chatgpt:c1')).toBe('chatgpt');
  expect(sourceOf('session:claudeai:u1')).toBe('claudeai');
  expect(sourceOf('session:claude:abc')).toBe('claude-code');
  expect(sourceOf('session:pi-1')).toBe('pi');
  expect(sourceOf(null)).toBeNull();
  expect(['opencode', 'chatgpt', 'claudeai', 'codex', 'pi'].map(sourceLabel)).toEqual([
    'OpenCode',
    'ChatGPT',
    'Claude.ai',
    'Codex',
    'Pi',
  ]);
  expect(viaAgent('session:chatgpt:c1')).toBe('ChatGPT');
  expect(viaAgent('session:codex:x')).toBe('Codex');
  expect(viaAgent('session:pi-1')).toBeNull();
});

test('what Keep and Forget did, in the words the page and the command share', async () => {
  const { forgetWords, keptWords } = await import('@mypi/shared');
  expect(keptWords({ notes: 5, sessions: 6, batch: 'b' })).toBe(
    'Kept 5 notes and 6 sessions for search in past sessions.',
  );
  expect(keptWords({ notes: 1, sessions: 1, batch: 'b', had: 1 })).toBe(
    'Kept 1 note and 1 session for search in past sessions. 1 note you had already.',
  );
  expect(forgetWords({ notes: 3, notesStayed: 0, sessions: 2, stayed: 0, batch: 'b' })).toBe(
    'Took back 3 notes and 2 sessions.',
  );
  expect(forgetWords({ notes: 2, notesStayed: 1, sessions: 2, stayed: 1, batch: 'b' })).toBe(
    'Took back 2 notes and 2 sessions. 1 note and 1 session you changed or went on with since stay.',
  );
});
