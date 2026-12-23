// The words people read for run states and attempt results: every row of the mapping.
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DaemonEvent,
  ExperimentView,
  HomeRun,
  SessionView,
  TaskView,
  WatchState,
} from '@mypi/shared';
import {
  confirmedResult,
  describeEvent,
  noiseLine,
  reportMarkdown,
  type TaskRecord,
} from '@mypi/research';
import { experimentRow, taskLine, watchLine } from '../../apps/mypi/src/commands/research.js';
import { attemptLine, gainLine } from '../../apps/mypi/src/commands/try.js';
import { messageFor } from '../../apps/mypi/src/daemon/notify.js';
import {
  agentsSaid,
  agentsSaidLine,
  attemptResult,
  axisNumbers,
  confirmedLine,
  mostlyWithdrawn,
  movedWords,
  noteWords,
  pullRequestUrl,
  readableNumber,
  readableNumbers,
  askedForBy,
  cutTitle,
  recallLine,
  RESULT_WORDS,
  resultCounts,
  runState,
  sessionState,
  startToBest,
  STATE_WORDS,
  TITLE_MAX,
  toneOf,
  WATCH_WORDS,
  watchState,
  waitsForProvider,
  workTitle,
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

test('a run that waits for its provider reads running, and says until when (0.32)', () => {
  const at = new Date(2026, 11, 18, 8, 51).getTime();
  const waiting = runState({ state: 'paused', resumeAt: at });
  expect(said(waiting)).toBe('running (warn)');
  // The time in the person's clock: "8:51 AM" in English.
  expect(waiting.reason).toMatch(
    /^Waiting for the provider until 8:51\sAM; it goes on by itself\.$/,
  );
  expect(waitsForProvider({ state: 'paused', resumeAt: at })).toBe(true);
  // Paused by the person: no time to go on, so stopped.
  expect(said(runState({ state: 'paused', resumeAt: null }))).toBe('stopped (muted)');
  expect(waitsForProvider({ state: 'paused', resumeAt: null })).toBe(false);
  expect(waitsForProvider({ state: 'running', resumeAt: at })).toBe(false);
  // A question still wins, and the reason still says until when.
  expect(runState({ state: 'paused', resumeAt: at, openQuestions: 1 })).toMatchObject({
    label: 'needs you',
    reason: waiting.reason,
  });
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

// 0.32: escape-html's and mime-types' first runs kept nothing; their agents withdrew, saying why.
test('what the agents said when they withdrew: the reason most like the others, short', () => {
  const withdrawn = (reason: string, counted = false) => ({
    status: counted ? 'discarded' : 'withdrawn',
    note: `withdrawn${counted ? ' (counted: too many withdrawals)' : ''}: ${reason}`,
  });
  const escape = [
    { status: 'discarded', note: null },
    withdrawn(
      'The metric cannot respond to faster code. I temporarily replaced escapeHtml with a no-op and the time stayed at 32.6 s.',
    ),
    withdrawn('The metric cannot be moved by making escapeHtml faster, so I made no change.'),
    withdrawn('The metric cannot be moved by legitimate speedups of the code in scope.', true),
  ];
  // The one most like the others, its first sentence only, without its full stop.
  expect(agentsSaid(escape)).toBe(
    'The metric cannot be moved by legitimate speedups of the code in scope',
  );
  const mime = [
    withdrawn('Measured the ceiling for this idea and it is below the success threshold.'),
    withdrawn('No in-scope change can reach the ~0.03s noise threshold. Measured here: 0.41 s.'),
    withdrawn('No change within scope can reach the noise threshold.', true),
    withdrawn('No new in-scope change can beat the noise threshold.', true),
  ];
  expect(agentsSaid(mime)).toBe('No in-scope change can reach the ~0.03s noise threshold');
  // Said the same way, the most common wins; on a tie, the first.
  expect(
    agentsSaid([
      withdrawn('Covered by #2.'),
      withdrawn('Tests are read-only.'),
      withdrawn('Covered by #2.'),
    ]),
  ).toBe('Covered by #2');
  expect(agentsSaid([withdrawn('Covered.'), withdrawn('Out of scope.')])).toBe('Covered');
  // A long reason is cut at a word.
  const long = agentsSaid([
    withdrawn(`Nothing helps ${'because the benchmark is fixed '.repeat(6)}`),
  ]);
  expect(long!.length).toBeLessThanOrEqual(100);
  expect(long).toBe(
    'Nothing helps because the benchmark is fixed because the benchmark is fixed because the benchmark…',
  );
  // No withdrawal, or none with a reason: nothing to say.
  expect(agentsSaid([])).toBeNull();
  expect(agentsSaid([{ status: 'discarded', note: 'no changes' }, withdrawn(' ')])).toBeNull();
  expect(agentsSaidLine('Covered by #2')).toBe('Agents said: Covered by #2.');
  expect(agentsSaidLine('Nothing helps because…')).toBe('Agents said: Nothing helps because…');
});

test('the agents said the number cannot move when they withdrew most of the attempts (0.32)', () => {
  const withdrawn = (counted = false) => ({
    status: counted ? 'discarded' : 'withdrawn',
    note: `withdrawn${counted ? ' (counted: too many withdrawals)' : ''}: No src change can move it.`,
  });
  const measured = { status: 'discarded', note: null };
  // Cookie's second run: 6 of its 8 attempts withdrawn, 4 of them past the cap.
  const cookie = [
    withdrawn(),
    withdrawn(),
    withdrawn(true),
    withdrawn(true),
    withdrawn(true),
    measured,
    { status: 'discarded', note: 'no changes' },
    withdrawn(true),
  ];
  expect(mostlyWithdrawn(cookie)).toBe(true);
  // Half is not most; attempts still running or cancelled do not count either way.
  expect(mostlyWithdrawn([withdrawn(), measured])).toBe(false);
  expect(
    mostlyWithdrawn([
      withdrawn(),
      measured,
      { status: 'running', note: null },
      { status: 'cancelled', note: 'provider limit: 429' },
    ]),
  ).toBe(false);
  expect(mostlyWithdrawn([withdrawn(), withdrawn(true), measured])).toBe(true);
  expect(mostlyWithdrawn([])).toBe(false);
});

test('a watch reads watching, got worse, could not measure or paused: words of its own', () => {
  const states: WatchState[] = ['watching', 'tripped', 'failing', 'paused'];
  expect(states.map((state) => said(watchState({ state })))).toEqual([
    'watching (muted)',
    'got worse (bad)',
    'could not measure (warn)',
    'paused (muted)',
  ]);
  expect(states.map((state) => watchState({ state }).label)).toEqual(WATCH_WORDS);
  // None is a run's state: the Work list's state filter never offers them.
  expect(WATCH_WORDS.filter((word) => (STATE_WORDS as string[]).includes(word))).toEqual([]);
  expect(watchState({ state: 'resting' })).toEqual({ label: 'resting', tone: 'muted' });
  // The terminal says them the same way.
  const line = watchLine({
    name: 'latency',
    branch: 'main',
    state: 'failing',
    kind: 'optimize',
    metric: 'latency_ms',
    everyMs: 86_400_000,
    atMinute: null,
    goodCommit: null,
    goodValue: null,
    lastCommit: null,
    lastValue: null,
    measuring: false,
    nextAt: 0,
  } as Parameters<typeof watchLine>[0]);
  expect(line).toContain('could not measure');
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
  // A word alone has its colour too (the dot beside a project in the shell).
  expect(STATE_WORDS.map(toneOf)).toEqual(['warn', 'warn', 'good', 'muted']);
  expect(RESULT_WORDS.map(toneOf)).toEqual(['good', 'muted', 'bad', 'bad']);
});

test('the file imports nothing, so a page that copies it needs nothing else', () => {
  const source = readFileSync(join(ROOT, 'packages', 'shared', 'src', 'words.ts'), 'utf8');
  expect(source).not.toMatch(/^\s*import\b|\brequire\(|^\s*export\s.*\bfrom\b/m);
});

test('the terminal says a run and its attempts in the same words', () => {
  const task = {
    name: 'speed',
    kind: 'optimize',
    state: 'done',
    direction: 'minimize',
    metricName: 'score',
    baseline: 1000,
    best: 500,
    experiments: 2,
    maxExperiments: 15,
    kept: 1,
    agentsBusy: 0,
    openQuestions: 0,
    error: null,
    stopReason: null,
    created: Date.now(),
  } as TaskView;
  const rest = '2 of 15 attempts done, 1 kept · score 1,000 → 500 (-50.0%)';
  expect(taskLine(task)).toBe(`${'speed'.padEnd(20)} done      ${rest} · just now`);
  expect(taskLine({ ...task, state: 'baseline' })).toContain(' running   2 of 15');
  expect(taskLine({ ...task, state: 'paused' })).toContain(' stopped   2 of 15');
  // Waiting for its provider (0.32): running, and the list says until when.
  const at = new Date(2026, 11, 18, 8, 51).getTime();
  const waiting = { ...task, state: 'paused', resumeAt: at } as const;
  expect(taskLine(waiting)).toContain(' running   2 of 15');
  expect(taskLine(waiting, true)).toMatch(/ · waiting for the provider until 8:51\sAM$/);
  // A kept attempt measured again is kept before it is done: it counts as done (0.32).
  expect(taskLine({ ...task, state: 'running', experiments: 0, kept: 1 })).toContain(
    ' 1 of 15 attempts done, 1 kept ',
  );
  expect(taskLine({ ...task, maxExperiments: null, experiments: 1 })).toContain(
    ' 1 attempt done, 1 kept ',
  );
  expect(taskLine({ ...task, state: 'paused', openQuestions: 1 })).toBe(
    `${'speed'.padEnd(20)} needs you ${rest} · 1 question · just now`,
  );
  // A run that failed reads "stopped" too; the list tells it apart by its error, on one line.
  const failed = { ...task, state: 'failed', error: 'The metric\n  printed no number.' } as const;
  expect(taskLine(failed)).toBe(`${'speed'.padEnd(20)} stopped   ${rest} · just now`);
  expect(taskLine(failed, true)).toBe(`${taskLine(failed)} · error: The metric printed no number.`);
  expect(taskLine({ ...task, state: 'stopped', stopReason: 'stopped by you' }, true)).toBe(
    `${'speed'.padEnd(20)} stopped   ${rest} · just now`,
  );

  const row = (attempt: Partial<ExperimentView>, direction: TaskView['direction'] = 'minimize') =>
    experimentRow(
      {
        n: 2,
        lane: 1,
        metric: 900,
        delta: 400,
        hypothesis: 'Try 900',
        ...attempt,
      } as ExperimentView,
      direction,
    );
  expect(row({ status: 'discarded', note: null })).toMatch(
    /^ {2}👎 #2 {3}a1 worse {8}900 \(\+400\) {11}Try 900$/,
  );
  // The same row in a run where higher is better helped, but too little to keep.
  expect(row({ status: 'discarded', note: null }, 'maximize')).toMatch(/ a1 no real gain 900 /);
  expect(row({ status: 'kept', metric: 500, delta: -500 })).toMatch(
    /^ {2}✅ #2 {3}a1 kept {9}500 /,
  );
  for (const status of ['crashed', 'timeout', 'rejected'])
    expect(row({ status, metric: null, delta: null } as Partial<ExperimentView>)).toMatch(
      /^ {2}💥 #2 {3}a1 broke {28} Try 900$/,
    );
  expect(row({ status: 'discarded', note: 'held for your review: edits the test' })).toMatch(
    / a1 needs you {4}900 /,
  );
  expect(row({ status: 'cancelled', metric: null, delta: null })).toMatch(/ a1 stopped {6}/);
  expect(row({ status: 'running', metric: null, delta: null })).toMatch(
    /^ {2}… {2}#2 {3}a1 running /,
  );
  // No raw status reaches a person.
  for (const status of ['discarded', 'crashed', 'timeout', 'rejected', 'cancelled', 'withdrawn'])
    expect(row({ status, note: null } as Partial<ExperimentView>)).not.toContain(status);
});

test('alerts say the same words in their titles', () => {
  const alert = (event: { type: string; [key: string]: unknown }) =>
    messageFor({ at: 1, name: 'speed', ...event } satisfies DaemonEvent, {});
  expect(alert({ type: 'research.question', notify: true, text: 'Use the cache?' })).toEqual({
    title: 'MyPi · speed needs you',
    body: 'speed: a question is waiting for you.',
    detail: 'Use the cache?',
    priority: 'high',
  });
  const done = { type: 'research.done', baseline: 1000, best: 500, kept: 1, experiments: 2 };
  expect(alert({ ...done, state: 'done' })).toMatchObject({
    title: 'MyPi · speed done',
    body: 'speed: 1,000 → 500, 1 kept of 2.',
  });
  // A close start and best stay apart, as on the run page.
  expect(alert({ ...done, state: 'done', baseline: 1.19682, best: 1.19511 })?.body).toBe(
    'speed: 1.197 → 1.195, 1 kept of 2.',
  );
  expect(alert({ ...done, state: 'stopped' })?.title).toBe('MyPi · speed stopped');
  // An older run's event names no state.
  expect(alert(done)?.title).toBe('MyPi · speed done');
  expect(alert({ type: 'research.failed', error: 'no model' })).toEqual({
    title: 'MyPi · speed stopped',
    body: 'speed stopped with an error.',
    detail: 'no model',
    priority: 'high',
  });
  // The run pauses and asks what to do, so it needs you.
  expect(alert({ type: 'research.supervisor', kind: 'environment', notes: '#3 crashed' })).toEqual({
    title: 'MyPi · speed needs you',
    body: 'speed: the environment looks broken, so the run paused.',
    detail: '#3 crashed',
    priority: 'high',
  });
});

test('people read 3 significant digits, which way a number moved, and no raw result word (0.32)', () => {
  // The newcomer's numbers: "±0.207271", "8.5082", "±1436.08", "baseline 62906.6".
  expect(
    [0.207271, 0.38986, 8.5082, 1436.08, 62906.6, -500, 0, 0.0000123456].map(readableNumber),
  ).toEqual(['0.207', '0.39', '8.51', '1,436', '62,907', '-500', '0', '0.0000123']);
  // A whole number from 1,000 up keeps its digits, so two close values never read the same.
  expect(readableNumber(62906.6)).not.toBe(readableNumber(62941.2));
  expect(movedWords(10237.1, 'minimize')).toBe('10,237 lower');
  expect(movedWords(-120, 'minimize')).toBe('120 higher');
  expect(movedWords(3.2, 'maximize')).toBe('3.2 higher');
  expect(movedWords(0, 'minimize')).toBe('no change');

  const counted = 'withdrawn (counted: too many withdrawals): The metric cannot move.';
  expect(noteWords(counted)).toBe('The agent gave up: The metric cannot move.');
  expect(noteWords('withdrawn: Out of ideas.')).toBe('The agent gave up: Out of ideas.');
  expect(noteWords('no changes')).toBe('no changes');
  expect(
    resultCounts(
      [
        { status: 'crashed' },
        { status: 'withdrawn', note: 'withdrawn: Out of ideas.' },
        { status: 'discarded', delta: 5 },
        { status: 'kept' },
        { status: 'discarded', delta: -5 },
      ],
      'minimize',
    ),
  ).toBe('1 kept, 1 no real gain, 1 worse, 1 broke, 1 stopped');

  // `mypi try` and `mypi research status --follow`, and the page's timeline, read people's lines;
  // the lead and Ask MyPi read the raw ones.
  const people = { people: true, direction: 'minimize' } as const;
  const calibrated = { sd: 1436.08, runs: 5, repeat: 5 };
  expect(describeEvent('research.calibrated', calibrated, people)).toBe(
    'calibrated: noise ±1,436 over 5 runs; each change measured 5×',
  );
  expect(describeEvent('research.calibrated', calibrated)).toBe(
    'calibrated: noise ±1436.08 over 5 runs; each change measured 5×',
  );
  expect(describeEvent('research.baseline', { value: 62906.6 }, people)).toBe('baseline 62,907');
  const withdrew = { n: 3, lane: 1, state: 'discarded', metric: null, note: counted };
  expect(describeEvent('research.experiment', withdrew, people)).toBe(
    '#3 no real gain (The agent gave up: The metric cannot move.)',
  );
  expect(describeEvent('research.experiment', withdrew)).toBe(`#3 discarded (${counted})`);
  const broke = { n: 4, lane: 1, state: 'crashed', metric: null, note: 'model error' };
  expect(describeEvent('research.experiment', broke, people)).toBe('#4 broke (model error)');
  const worse = { n: 5, state: 'discarded', metric: 63100.4, delta: 193.8, hypothesis: 'Inline' };
  expect(describeEvent('research.experiment', worse, people)).toBe('#5 worse 63,100: Inline');
  const done = { state: 'done', baseline: 62906.6, best: 52820.1, kept: 1, experiments: 7 };
  expect(describeEvent('research.done', done, people)).toBe('done: 62,907 → 52,820, 1 kept of 7');
  // A check again's stored line keeps 4 digits; people read its numbers as elsewhere.
  const checked = { verdict: 'confirmed', line: '14040000 → 17100000 (+21.8% ± 2.5%): confirmed' };
  expect(describeEvent('research.confirmed', checked, people)).toBe(
    'checked again: 14,040,000 → 17,100,000 (+21.8% ± 2.5%): confirmed',
  );
  expect(describeEvent('research.confirmed', checked)).toBe(`checked again: ${checked.line}`);
  const build = {
    verdict: 'confirmed',
    line: 'The acceptance command passed 3 of 3 times: confirmed.',
  };
  expect(describeEvent('research.confirmed', build, people)).toBe(`checked again: ${build.line}`);
  expect(describeEvent('research.done', done)).toBe('done: 62906.6 → 52820.1, 1 kept of 7');
  // Not "provider limit: 1 agents allowed", for people and agents alike.
  for (const reader of [people, {}])
    expect(describeEvent('research.limit', { limit: 1, cooldownUntil: 0 }, reader)).toBe(
      'The provider asked MyPi to slow down: 1 agent at a time for now.',
    );
  expect(describeEvent('research.limit', { limit: 2 })).toBe(
    'The provider asked MyPi to slow down: 2 agents at a time for now.',
  );

  // `mypi try`'s line and `mypi research status`'s row.
  const attempt = (e: Partial<ExperimentView>) =>
    ({ n: 3, lane: 1, metric: null, delta: null, hypothesis: null, ...e }) as ExperimentView;
  expect(attemptLine(attempt({ status: 'discarded', note: counted }), 'minimize')).toBe(
    'attempt 3: no real gain · The agent gave up: The metric cannot move.',
  );
  expect(
    attemptLine(
      attempt({ status: 'discarded', metric: 1436.08, hypothesis: 'Try 900' }),
      'minimize',
    ),
  ).toBe('attempt 3: no real gain 1,436 · Try 900');
  expect(
    experimentRow(attempt({ status: 'withdrawn', note: 'withdrawn: Out of ideas.' }), 'minimize'),
  ).toMatch(/ a1 stopped {6}.* The agent gave up: Out of ideas\.$/);
  expect(
    experimentRow(attempt({ status: 'discarded', metric: 62906.6, delta: 1436.08 }), 'minimize'),
  ).toContain(' worse        62,907 (+1,436) ');

  // The report's result: which way the number moved, not "improved by +10237.1" (cookie's third run).
  const confirmed = (direction: string, c: Partial<TaskRecord['confirmation'] & object>) =>
    confirmedResult({
      spec: { kind: 'optimize' },
      metricName: 'test ops',
      direction,
      confirmation: { pairs: Array(8).fill([1, 1]), note: null, line: '', ...c },
    } as unknown as TaskRecord);
  expect(
    confirmed('minimize', {
      effect: 10237.1,
      relative: 16.27,
      ci: [9605.15, 10869],
      verdict: 'confirmed',
    }),
  ).toBe(
    'test ops 10,237 lower (better, 16.3%; 95% interval 9,605 to 10,869 lower; 8 paired runs): confirmed.',
  );
  expect(
    confirmed('maximize', { effect: 3.2, relative: 4, ci: [3.2, 3.2], verdict: 'confirmed' }),
  ).toBe('test ops 3.2 higher (better, 4%; 95% interval 3.2 higher; 8 paired runs): confirmed.');
  expect(
    confirmed('minimize', { effect: -120, relative: -2.13, ci: [-200, -40], verdict: 'worse' }),
  ).toBe('test ops 120 higher (worse, 2.13%; 95% interval 40 to 200 higher; 8 paired runs).');
  expect(
    confirmed('minimize', { effect: 12, relative: 0.5, ci: [-30, 54], verdict: 'not confirmed' }),
  ).toBe(
    'no confirmed gain. Measured side by side, it was 12 lower (95% interval 30 higher to 54 lower; 8 paired runs): within noise.',
  );
});

test('numbers read side by side never read the same when they differ (0.32)', () => {
  // The run page's How sure: the noise and the bar to clear differ at 3 digits already.
  expect(readableNumbers([0.00526308, 0.00935349, 0.0114309])).toEqual([
    '0.00526',
    '0.00935',
    '0.0114',
  ]);
  // A best close to its start takes the digits that tell them apart, and only those.
  expect(readableNumbers([1.1968, 1.1971])).toEqual(['1.1968', '1.1971']);
  expect(readableNumbers([1.1968, 1.1971, 0.2911])).toEqual(['1.1968', '1.1971', '0.291']);
  expect(readableNumbers([1.2, 1.20001])).toEqual(['1.2', '1.20001']);
  // From 1,000 up the whole number first, then tenths where they differ only in those.
  expect(readableNumbers([1436.08, 1436.4, 62906.6])).toEqual(['1,436.1', '1,436.4', '62,907']);
  // The same value reads the same; a missing one stays null and counts for nothing.
  expect(readableNumbers([0.00935349, 0.00935349, null, undefined])).toEqual([
    '0.00935',
    '0.00935',
    null,
    null,
  ]);
  expect(readableNumbers([Number.NaN, 1.1968])).toEqual(['NaN', '1.2']);
  // Each alone reads as readableNumber says it.
  for (const value of [0.207271, 8.5082, 1436.08, -500, 0, 0.0000123456])
    expect(readableNumbers([value])).toEqual([readableNumber(value)]);
});

test("How sure's line and a chart's value axis read as people read numbers (0.32)", () => {
  // The stored line keeps 4 digits and no separators; the page says the pairs' means.
  const pairs: [number, number][] = [
    [14_040_100, 17_098_900],
    [14_039_900, 17_101_100],
  ];
  const line = '1.404e+7 → 1.71e+7 (+21.8% ± 2.5%, 95% CI, 2 pairs): confirmed';
  expect(confirmedLine({ line, pairs }, true)).toBe(
    '14,040,000 → 17,100,000 (+21.8% ± 2.5%, 95% CI, 2 pairs)',
  );
  expect(confirmedLine({ line: '14040000 → 17100000: not confirmed (within noise)', pairs })).toBe(
    '14,040,000 → 17,100,000: not confirmed (within noise)',
  );
  // An incomplete check says why, after its numbers; with no pairs, the line as stored.
  expect(
    confirmedLine(
      { line: '1.213 → 0.2913: incomplete, the tests failed', pairs: [[1.2126, 0.2913]] },
      true,
    ),
  ).toBe('1.21 → 0.291: the tests failed');
  expect(confirmedLine({ line: '1.213 → 0.2913: confirmed', pairs: [] }, true)).toBe(
    '1.213 → 0.2913',
  );
  // A Build run's check has no pairs.
  expect(
    confirmedLine({ line: 'The acceptance command passed 3 of 3 times: confirmed.' }, true),
  ).toBe('The acceptance command passed 3 of 3 times');
  // Large values say millions, as the axis is narrow; small ones as readableNumbers says them.
  expect(axisNumbers([14_000_000, 15_000_000, 17_500_000])).toEqual(['14M', '15M', '17.5M']);
  expect(axisNumbers([62_000, 63_000])).toEqual(['62,000', '63,000']);
  expect(axisNumbers([0.29, 0.3, 1.2])).toEqual(['0.29', '0.3', '1.2']);
  // Close ticks that would read the same keep their digits.
  expect(axisNumbers([14_000_000, 14_000_500])).toEqual(['14,000,000', '14,000,500']);
});

test('a start beside its best, and good beside last, never read the same in the terminal (0.32)', () => {
  expect(startToBest(1.1968, 1.1966)).toBe('1.1968 → 1.1966');
  expect(startToBest(1.19682, 0.291134)).toBe('1.2 → 0.291');
  expect(startToBest(null, 1.1966)).toBe('— → 1.2');
  // `mypi research status` and `mypi research list`: one line per run.
  const task = {
    name: 'bench',
    kind: 'optimize',
    state: 'done',
    direction: 'minimize',
    metricName: 'bench seconds',
    baseline: 1.1968,
    best: 1.1966,
    experiments: 7,
    maxExperiments: 10,
    kept: 1,
    agentsBusy: 0,
    openQuestions: 0,
    error: null,
    stopReason: null,
    created: Date.now(),
  } as TaskView;
  expect(taskLine(task)).toContain(' kept · bench seconds 1.1968 → 1.1966 (-0.0%) · just now');
  expect(taskLine({ ...task, baseline: 1.19682, best: 0.291134 })).toContain(
    ' kept · bench seconds 1.2 → 0.291 (-75.7%) · just now',
  );
  // `mypi try`, once a change is kept.
  expect(gainLine(task)).toBe('bench seconds 1.1968 → 1.1966 (-0.0%)');
  expect(gainLine({ ...task, baseline: 62906.6, best: 52820.1 })).toBe(
    'bench seconds 62,907 → 52,820 (-16.0%)',
  );
  // `mypi research watches`: good beside last; good alone in 3 significant digits.
  const watch = {
    name: 'bench',
    branch: 'main',
    state: 'watching',
    kind: 'optimize',
    metric: 'bench_seconds',
    everyMs: 86_400_000,
    atMinute: null,
    goodCommit: 'a'.repeat(40),
    goodValue: 1.1968,
    lastCommit: 'b'.repeat(40),
    lastValue: 1.1971,
    measuring: true,
    nextAt: 0,
  } as Parameters<typeof watchLine>[0];
  expect(watchLine(watch)).toMatch(
    / good 1\.1968 s \(aaaaaaa\) · last 1\.1971 s \(bbbbbbb\) · next now$/,
  );
  expect(watchLine({ ...watch, lastCommit: watch.goodCommit })).toMatch(
    / good 1\.2 s \(aaaaaaa\) · next now$/,
  );
});

test("the timeline, the run's headline and the report read a start beside its best (0.32)", () => {
  const people = { people: true, direction: 'minimize' } as const;
  const done = { state: 'done', baseline: 1.1968, best: 1.1966, kept: 1, experiments: 7 };
  expect(describeEvent('research.done', done, people)).toBe('done: 1.1968 → 1.1966, 1 kept of 7');
  expect(describeEvent('research.kept', { n: 3, previous: 1.1968, value: 1.1951 }, people)).toBe(
    '#3 kept: 1.197 → 1.195',
  );
  expect(
    describeEvent('research.firmed', { n: 3, again: 0.291134, selected: 0.291178 }, people),
  ).toBe('#3 kept; measured again, the new best is 0.2911 (it was chosen at 0.2912)');
  expect(
    describeEvent('research.recheck', { n: 4, first: 0.302467, second: 0.29911, keep: 0 }, people),
  ).toBe('#4 measured again: 0.302 then 0.299, not better after all');
  const noisier = { before: 0.00526308, after: 0.00935349, runs: 29, versions: 5 };
  expect(describeEvent('research.noise', noisier, people)).toBe(
    'noise is higher than calibrated: ±0.00526 → ±0.00935 (29 runs on 5 versions)',
  );
  // The lead reads every digit, as before.
  expect(describeEvent('research.kept', { n: 3, previous: 1.1968, value: 1.1951 })).toBe(
    '#3 kept: 1.1968 → 1.1951',
  );

  // The report: its result, its noise, and its per-item table.
  const calibration = {
    runs: [1.19, 1.2, 1.2, 1.19, 1.2],
    mean: 1.1968,
    sd: 0.00526308,
    repeat: 3,
    threshold: 0,
    detectable: 0.0114309,
  };
  const task = {
    name: 'bench',
    kind: 'optimize',
    spec: { kind: 'optimize', goal: 'Faster', budget: { maxRuns: 3 }, metric: { repeat: 3 } },
    metricName: 'bench seconds',
    direction: 'minimize',
    state: 'done',
    stopReason: 'budget',
    branch: 'mypi/bench-1',
    baseline: 1.1968,
    best: 1.1966,
    tokensIn: 0,
    tokensOut: 0,
    cost: 0,
    confirmation: null,
    calibration,
    noise: { sd: 0.00935349, df: 24, runs: 29, versions: 5, used: 0.00935349 },
    review: [],
  } as unknown as TaskRecord;
  expect(noiseLine(task)).toBe(
    'Noise: ±0.00526 between identical runs (5 baseline runs). Each change got 3 runs up front; a gain counted when it beat the noise. The run finds a true gain of about 0.0114 4 times in 5; smaller gains are often missed.',
  );
  const kept = { n: 1, lane: 1, status: 'kept', metric: 1.1966, delta: -0.0002 } as ExperimentView;
  const items = [
    { name: 'loop', baseline: 1.1968, best: 1.1966, latest: 1.1966, min: 1.19, max: 1.2 },
  ];
  const report = reportMarkdown(task, [kept], {
    diffStat: '',
    lessons: [],
    nextIdeas: [],
    items: items.map((i) => ({ ...i, runs: 9, constant: false })),
  });
  expect(report).toContain('**Result:** bench seconds 1.1968 → 1.1966 (-0.0%) after 1 experiments');
  expect(report).toContain(
    'Measured during the run: ±0.00935 from 29 runs on 5 versions; the keep rule used ±0.00935.',
  );
  expect(report).toContain('| loop | 1.1968 | 1.1966 | 1.19–1.2 | 9 |');
});

test('what a run in a team’s project reads of your notes, and how it could read more (0.35)', () => {
  const line = (recall?: 'team' | 'private' | 'before', request?: string) =>
    recallLine({ ...(recall && { recall }), request: request ?? null }, 'Start it with --private.');
  expect(line('team')).toBe(
    'It reads only the notes your team has, since the team gets its result. Start it with --private.',
  );
  // Work for a teammate never reads more.
  expect(line('team', 'th_1')).toBe('It reads only the notes your team has.');
  expect(line('private')).toContain('your team gets nothing of it');
  expect(line('before')).toContain('the team gets nothing of it');
  // No team has a part in it: nothing is said.
  expect(line()).toBeNull();
});

test('the address of a pull request in what a MyPi wrote about work: one, whole, and nothing else is a link (0.35)', () => {
  const url = 'https://github.com/acme/api/pull/7';
  const found = { url, number: 7, place: 'github.com/acme/api' };
  for (const text of [url, `The pull request is open: ${url}`, `It is open (${url}).`])
    expect(pullRequestUrl(text), text).toEqual(found);
  expect(pullRequestUrl('https://git.acme.dev:8443/a/b/c/-/merge_requests/12')).toEqual({
    url: 'https://git.acme.dev:8443/a/b/c/-/merge_requests/12',
    number: 12,
    place: 'git.acme.dev:8443/a/b/c',
  });
  for (const text of [
    'http://github.com/acme/api/pull/7',
    'javascript:alert(1)//github.com/acme/api/pull/7',
    'https://ben:x@github.com/acme/api/pull/7',
    'https://github.com/acme/api/pull/7?next=https://evil.example',
    'https://github.com/acme/../evil/pull/7',
    'https://github.com/acme/api/pull/7/files',
    'https://github.com/acme/api/issues/7',
    'https://github.com/pull/7',
    `${url} and https://evil.example/a/b/pull/1`,
    'https://github.com/acme/аpi/pull/7',
    'no address',
  ])
    expect(pullRequestUrl(text), text).toBeNull();
});

test('a run for a teammate says so, and that its request is gone (0.35)', () => {
  expect(askedForBy({})).toBeNull();
  expect(askedForBy({ request: 'th_1', askedBy: 'Ann' })).toBe('Asked for by Ann');
  expect(askedForBy({ request: 'th_1', requestGone: true })).toBe('The request was deleted.');
});

test('the title of work: what its goal says first, whole when it fits, else cut at a word (0.35)', () => {
  // The first real one was cut in the middle of a word, in its second sentence.
  const real =
    'Add an exported function `average` to sum.js, next to `sum`. It takes an array of numbers and returns their arithmetic mean. For an empty array it returns 0.';
  expect(workTitle(real)).toBe('Add an exported function `average` to sum.js, next to `sum`');
  for (const [goal, title] of [
    ['The route answers 409.  Nothing else changes.', 'The route answers 409'],
    ['Retry e.g. The Upload and then stop. More.', 'Retry e.g. The Upload and then stop'],
    ['`sum` takes a list. `average` is new.', '`sum` takes a list'],
    ['Say v1.2 in app.js', 'Say v1.2 in app.js'],
    ['Does it work? It should.', 'Does it work?'],
    ['', ''],
  ] as const)
    expect(workTitle(goal), goal).toBe(title);
  const long = `The orders route names its field ${'and the next one '.repeat(8)}as \`state\``;
  const cut = workTitle(long);
  expect(cut.length).toBeLessThanOrEqual(TITLE_MAX);
  expect(long.startsWith(`${cut.slice(0, -1)} `)).toBe(true);
  // No code is left open, and a word that is all there is, is cut where it must be.
  const code = `${'a word '.repeat(12)}then \`one two three four\` and more`;
  expect(cutTitle(code)).toBe(`${'a word '.repeat(12)}then…`);
  expect(cutTitle('x'.repeat(300))).toBe(`${'x'.repeat(TITLE_MAX - 1)}…`);
});
