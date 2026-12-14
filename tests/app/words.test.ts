// The words people read for run states and attempt results: every row of the mapping.
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExperimentView, HomeRun, SessionView, TaskView } from '@mypi/shared';
import {
  attemptResult,
  RESULT_WORDS,
  runState,
  sessionState,
  STATE_WORDS,
  type Tone,
} from '../../packages/shared/src/words.js';
import { ROOT } from '../helpers/cli.js';

const said = (word: { label: string; tone: Tone }) => `${word.label} (${word.tone})`;

test('a run reads running, needs you, done or stopped', () => {
  for (const state of ['created', 'preparing', 'baseline', 'running', 'finishing'])
    expect(said(runState({ state })), state).toBe('running (warn)');
  expect(said(runState({ state: 'done' }))).toBe('done (good)');
  expect(said(runState({ state: 'paused' }))).toBe('stopped (muted)');
  expect(said(runState({ state: 'stopped' }))).toBe('stopped (muted)');
  // A run that failed is stopped too, in the bad colour.
  expect(said(runState({ state: 'failed' }))).toBe('stopped (bad)');
});

test('a run with a question that waits needs you, in any state', () => {
  for (const state of [
    ...['created', 'preparing', 'baseline', 'running', 'finishing'],
    ...['paused', 'done', 'failed', 'stopped'],
  ])
    expect(said(runState({ state, openQuestions: 2 })), state).toBe('needs you (warn)');
  // No question, said three ways (an older computer may leave the count out).
  expect(said(runState({ state: 'paused', openQuestions: 0 }))).toBe('stopped (muted)');
  expect(said(runState({ state: 'paused', openQuestions: null }))).toBe('stopped (muted)');
  expect(said(runState({ state: 'paused' }))).toBe('stopped (muted)');
});

test('a run that stopped or failed carries its reason', () => {
  expect(
    runState({ state: 'failed', error: 'The metric printed no number.', stopReason: null }),
  ).toEqual({ label: 'stopped', tone: 'bad', reason: 'The metric printed no number.' });
  expect(runState({ state: 'failed', error: null, stopReason: 'keeps crashing' }).reason).toBe(
    'keeps crashing',
  );
  expect(runState({ state: 'stopped', stopReason: 'stopped by you' })).toEqual({
    label: 'stopped',
    tone: 'muted',
    reason: 'stopped by you',
  });
  // A failed run that also asks: it needs you, and still says what failed.
  expect(runState({ state: 'failed', error: 'no model', openQuestions: 1 })).toEqual({
    label: 'needs you',
    tone: 'warn',
    reason: 'no model',
  });
  // Why a finished run ended is not a reason to show beside "done".
  expect(runState({ state: 'done', stopReason: 'the lead finished: goal met' }).reason).toBeNull();
  expect(runState({ state: 'running', error: 'an old error' }).reason).toBeNull();
  expect(runState({ state: 'failed' }).reason).toBeNull();
});

test('a session reads running, needs you, done or stopped', () => {
  for (const state of ['starting', 'thinking', 'tool', 'compacting'])
    expect(said(sessionState({ state })), state).toBe('running (warn)');
  expect(said(sessionState({ state: 'waiting' }))).toBe('needs you (warn)');
  expect(said(sessionState({ state: 'idle' }))).toBe('done (good)');
  expect(said(sessionState({ state: 'ended' }))).toBe('stopped (muted)');
  expect(said(sessionState({ state: 'failed' }))).toBe('stopped (bad)');
  // What it waits for wins over the state it reports.
  expect(
    said(sessionState({ state: 'tool', waiting: { kind: 'approval', title: 'Run npm test?' } })),
  ).toBe('needs you (warn)');
});

test('an attempt reads kept, no real gain, worse or broke', () => {
  expect(said(attemptResult({ status: 'kept' }))).toBe('kept (good)');
  for (const status of ['crashed', 'timeout', 'rejected'])
    expect(said(attemptResult({ status }, 'minimize')), status).toBe('broke (bad)');
  // Three statuses are states, not results.
  expect(said(attemptResult({ status: 'running' }))).toBe('running (warn)');
  for (const status of ['cancelled', 'withdrawn'])
    expect(said(attemptResult({ status }, 'minimize')), status).toBe('stopped (muted)');
});

test('a discarded attempt is told apart by its note', () => {
  const discarded = (note: string, delta: number | null = 5) =>
    said(attemptResult({ status: 'discarded', note, delta }, 'minimize'));
  expect(discarded('broke the check (`pnpm test` exited 1)')).toBe('broke (bad)');
  // Held in Ask mode: a state, since the person decides.
  expect(discarded('held for your review: it edits the test')).toBe('needs you (warn)');
  // These three did nothing here, whatever was measured before (delta 5 is the worse side).
  expect(discarded('no changes', null)).toBe('no real gain (muted)');
  expect(discarded('did not apply on top of #3')).toBe('no real gain (muted)');
  expect(discarded('helped alone (480) but not on top of #3 (510)')).toBe('no real gain (muted)');
  // A note of the keep rule says nothing by itself: the measured change decides.
  expect(discarded('505 vs 500 (3 runs): −5, needed +2.4 (±1, 6 df)')).toBe('worse (bad)');
  expect(discarded('withdrawn (counted: too many withdrawals): no idea left', null)).toBe(
    'no real gain (muted)',
  );
});

test('a discarded attempt with no stored decision is judged by its delta and the direction', () => {
  const discarded = (delta: number | null, direction?: string | null) =>
    said(attemptResult({ status: 'discarded', note: null, delta }, direction));
  // Lower is better: a higher value is worse, a lower one helped too little to keep.
  expect(discarded(400, 'minimize')).toBe('worse (bad)');
  expect(discarded(-3, 'minimize')).toBe('no real gain (muted)');
  // Higher is better: the other way round.
  expect(discarded(-0.2, 'maximize')).toBe('worse (bad)');
  expect(discarded(0.2, 'maximize')).toBe('no real gain (muted)');
  expect(discarded(0, 'minimize')).toBe('no real gain (muted)');
  expect(discarded(0, 'maximize')).toBe('no real gain (muted)');
  // Nothing measured, or no direction to judge by: not called worse.
  expect(discarded(null, 'minimize')).toBe('no real gain (muted)');
  expect(discarded(Number.NaN, 'minimize')).toBe('no real gain (muted)');
  expect(discarded(400, null)).toBe('no real gain (muted)');
  expect(discarded(400)).toBe('no real gain (muted)');
  // A row with only its status, as the oldest computers send it.
  expect(said(attemptResult({ status: 'discarded' }))).toBe('no real gain (muted)');
});

test('a stored decision decides: a negative gain is worse, whatever the delta says', () => {
  const discarded = (gain: number | null | undefined, delta: number | null, direction: string) =>
    said(
      attemptResult(
        { status: 'discarded', note: null, delta, decision: gain === undefined ? {} : { gain } },
        direction,
      ),
    );
  expect(discarded(-12, 12, 'minimize')).toBe('worse (bad)');
  // The delta alone would say worse; the stored gain says it was not.
  expect(discarded(0.5, 12, 'minimize')).toBe('no real gain (muted)');
  expect(discarded(0, 12, 'minimize')).toBe('no real gain (muted)');
  expect(discarded(-0.1, 0.1, 'maximize')).toBe('worse (bad)');
  // A decision without a usable gain falls back to the delta.
  expect(discarded(null, 12, 'minimize')).toBe('worse (bad)');
  expect(discarded(undefined, 12, 'minimize')).toBe('worse (bad)');
  expect(discarded(Number.POSITIVE_INFINITY, -12, 'minimize')).toBe('no real gain (muted)');
  expect(said(attemptResult({ status: 'discarded', delta: 12, decision: null }, 'minimize'))).toBe(
    'worse (bad)',
  );
  // The note still comes first.
  expect(
    said(
      attemptResult(
        { status: 'discarded', note: 'broke the check (`make` exited 2)', decision: { gain: 3 } },
        'minimize',
      ),
    ),
  ).toBe('broke (bad)');
  expect(
    said(attemptResult({ status: 'kept', delta: 12, decision: { gain: -12 } }, 'minimize')),
  ).toBe('kept (good)');
});

test('a state from a newer release keeps its own word, in no colour', () => {
  expect(runState({ state: 'queued' })).toEqual({ label: 'queued', tone: 'muted', reason: null });
  expect(sessionState({ state: 'resting' })).toEqual({ label: 'resting', tone: 'muted' });
  expect(attemptResult({ status: 'superseded' })).toEqual({ label: 'superseded', tone: 'muted' });
});

test('the views of this release fit as they are, and every word is one of the eight', () => {
  // Compiles only while the real views have the fields the words read.
  const task = { state: 'running', openQuestions: 0, error: null, stopReason: null } as TaskView;
  const home = { state: 'done', openQuestions: 0 } as HomeRun;
  const session = { state: 'idle' } as SessionView;
  const attempt = { status: 'discarded', note: null, delta: 2 } as ExperimentView;
  const words = [
    runState(task),
    runState(home),
    sessionState(session),
    attemptResult(attempt, 'maximize' satisfies TaskView['direction']),
  ].map((word) => word.label);
  expect(words).toEqual(['running', 'done', 'done', 'no real gain']);
  expect(STATE_WORDS).toEqual(['running', 'needs you', 'done', 'stopped']);
  expect(RESULT_WORDS).toEqual(['kept', 'no real gain', 'worse', 'broke']);
});

test('the file imports nothing, so a page that copies it needs nothing else', () => {
  const source = readFileSync(join(ROOT, 'packages', 'shared', 'src', 'words.ts'), 'utf8');
  expect(source).not.toMatch(/^\s*import\b|\brequire\(|^\s*export\s.*\bfrom\b/m);
});
