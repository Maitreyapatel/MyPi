// The local app in a real browser: watches, what a finished run says, numbers, evidence, and the theme.
import { beforeAll, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { confirm, describeEvent } from '@mypi/research';
import { EVIDENCE_AT_COMPUTER, EVIDENCE_SENT } from '@mypi/shared';
import type {
  HomeRun,
  ProjectHub,
  ResearchSnapshot,
  TaskView,
  TodayFeed,
  TriedFinding,
  WatchView,
} from '@mypi/shared';
import { href, type PageEntry } from '../../apps/web/src/routes.js';
import { HOLD } from '../helpers/chrome.js';
import { codeHere, evidenceAnswer, runRecord, sessionRecord } from '../helpers/evidence-cards.js';
import {
  AGENTS_CLAUDE_ONLY,
  AGENTS_NONE,
  AGENTS_READY,
  CODEX_FAILED,
  CODEX_MODEL_ERROR,
  GOALS,
  LONG_IDEA,
  LONG_REASON,
  MEASURED,
  NOTHING_KEPT,
  NO_GOALS,
  PAINTED,
  PROBLEM,
  RELEASE,
  REVIEW,
  SCHEMES,
  SETTLED,
  SHOTS,
  SIZES,
  STATUS_CLAUDE_ONLY,
  STOPPING_NOTE,
  WATCH_BUILD,
  WATCH_QUIET,
  WATCH_WORSE,
  WITHDRAWN_REASON,
  answerQuestion,
  background,
  both,
  button,
  bySystem,
  chrome,
  controls,
  h1,
  has,
  ids,
  line,
  longNumbers,
  open,
  pages,
  pick,
  post,
  press,
  repo,
  runAt,
  runNow,
  says,
  settled,
  shoot,
  short,
  shown,
  shows,
  site,
  texts,
  visit,
  watchAt,
  type Measured,
} from '../helpers/local-pages.js';

pages(() => {
  // A run with an open question shows that first.
  beforeAll(answerQuestion);

  it("a watch's page: its state, schedule and figures, the chart, the commits; pause, resume and schedule", async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    // Quiet: watching on its branch, every day at 02:00, with its next time.
    await open(watchAt(WATCH_QUIET));
    await settled(WATCH_QUIET);
    const [state, where] = await line();
    expect(state).toBe('watching');
    expect(where).toMatch(/^develop · toy · every day at 02:00 · next \S+/);
    expect(await texts('main .watch-page dl.stat-tiles dt')).toEqual([
      'Good',
      'Last',
      'Quiet within',
      'Measured',
    ]);
    expect(await texts('main .watch-page dl.stat-tiles dd:not(.detail)')).toEqual([
      '512 ms',
      '517 ms',
      '±8.8 ms',
      '12',
    ]);
    expect(await chrome.evaluate<boolean>(has('main .watch-alert'))).toBe(false);
    // The chart: each measurement, the good value, and the band where it stays quiet.
    expect(await texts('main figure.viz .viz-legend > span')).toEqual([
      'measured',
      'good value',
      'good ± 8.8',
    ]);
    // The commits since the good one, newest first, then the good one, marked.
    expect(await texts('main ul.watch-commits > li code')).toEqual([
      short('develop'),
      short('develop~1'),
      short('release~3'),
    ]);
    expect(await texts('main ul.watch-commits > li .badge')).toEqual(['good']);
    expect(await controls()).toEqual(['Measure now', 'Pause', 'Stop watching']);
    await shoot(WATCH_QUIET, 'watch-quiet');
    await shoot(WATCH_WORSE, 'watch-worse');
    // Paused, it says no next time and cannot measure now; resumed, it watches again.
    await press('Pause', 'main .watch-controls');
    await chrome.waitFor(
      `document.querySelector('main .watch-line .badge')?.innerText === 'paused'`,
    );
    expect(await line()).toEqual(['paused', 'develop · toy · every day at 02:00']);
    expect(await controls()).toEqual(['Resume', 'Stop watching']);
    await press('Resume', 'main .watch-controls');
    await chrome.waitFor(
      `document.querySelector('main .watch-line .badge')?.innerText === 'watching'`,
    );
    // Its schedule, from the menu: the computer has it at once.
    const often = "main .watch-controls select[aria-label='How often']";
    expect(await chrome.evaluate<string>(`document.querySelector("${often}").value`)).toBe('at');
    await pick(often, '6h');
    await chrome.waitFor(
      `document.querySelector('main .watch-line').innerText.includes('every 6 hours')`,
    );
    const schedule = async () =>
      ((await post('research/watches', { id: WATCH_QUIET })).body.watches as WatchView[])[0]!;
    expect(await schedule()).toMatchObject({ everyMs: 21_600_000, atMinute: null });
    await pick(often, 'at');
    await chrome.waitFor(
      `document.querySelector('main .watch-line').innerText.includes('every day at 02:00')`,
    );
    expect(await schedule()).toMatchObject({ everyMs: null, atMinute: 120, state: 'watching' });

    // Got worse: what happened, its two answers, and the commit it got worse at, marked.
    await open(watchAt(WATCH_WORSE));
    await shown('watch');
    expect(await texts('main .watch-alert h2')).toEqual([
      `latency_ms got worse: 512 → 640 ms at ${short('release')}`,
    ]);
    expect(await texts('main .watch-alert button')).toEqual(['Investigate it', "It's fine"]);
    expect(await texts('main figure.viz .viz-legend > span')).toEqual([
      'measured',
      'good value',
      `got worse at ${short('release')}`,
      'good ± 8.8',
    ]);
    expect(await texts('main ul.watch-commits > li .watch-subject')).toEqual([
      ...[...RELEASE].reverse(),
      'Watch the loop and the metric script',
    ]);
    expect(await texts('main ul.watch-commits > li .badge')).toEqual(['got worse', 'good']);
    // It's fine asks first; Cancel leaves it as it was.
    await press("It's fine", 'main .watch-alert');
    await chrome.waitFor(
      says(`Make ${short('release')} the good commit? The watch compares with it from now on.`),
    );
    await press('Cancel', 'main .watch-alert');
    await chrome.waitFor(`!!${button("It's fine", 'main .watch-alert')}`);

    // A Build's watch has no chart: the commits it measured, and whether acceptance passed.
    await open(watchAt(WATCH_BUILD));
    await chrome.waitFor(both(h1('smoke'), has('main ul.watch-commits')));
    await chrome.waitFor(SETTLED);
    expect(await line()).toEqual(['paused', 'release · toy · every day at 02:00']);
    expect(await chrome.evaluate<boolean>(has('main figure.viz'))).toBe(false);
    expect(await texts('main .watch-page h2')).toEqual([
      'Measured commits',
      'Commits since the good one',
    ]);
    expect(await texts('main section[aria-labelledby="watch-measured"] .badge')).toEqual([
      'passes',
      'passes',
      'passes',
      'passes',
    ]);
    expect(await controls()).toEqual(['Resume', 'Stop watching']);
    expect(
      await chrome.evaluate<boolean>(says('No new commits on release since the good one.')),
    ).toBe(true);
    if (SHOTS)
      await writeFile(join(SHOTS, 'watch-build-light-1280.png'), await chrome.screenshot(true));

    // A watch that is not here: the page says so, and nothing fails.
    const errors = chrome.errors.length;
    await open(watchAt('w-gone'));
    await chrome.waitFor(
      says('This watch is not here: it was stopped, or it is on another computer.'),
    );
    expect(chrome.errors.slice(errors)).toEqual([]);
  }, 90_000);

  it('the first-run page in each of its states, and What next on a finished run, kept, nothing kept and failed (0.32)', async () => {
    const real = await runNow();
    // The run that kept nothing: the same run, as if its one kept attempt had not beaten the noise.
    const none: ResearchSnapshot = {
      ...real,
      task: { ...real.task, kept: 0, best: real.task.baseline, confirmation: null },
      experiments: real.experiments.map((e) =>
        e.status === 'kept' ? { ...e, status: 'discarded' } : e,
      ),
    };
    // The same, with two attempts its agents withdrew, saying why (0.32).
    const withdrawn: ResearchSnapshot = {
      ...none,
      experiments: [
        ...none.experiments,
        ...[3, 4].map((n) => ({
          ...none.experiments[0]!,
          n,
          status: 'withdrawn' as const,
          metric: null,
          delta: null,
          decision: null,
          note: `withdrawn: ${WITHDRAWN_REASON}. I replaced the code with a no-op and the time stayed the same.`,
        })),
      ],
    };
    // Most of its attempts withdrawn, two of them past the cap (0.32): the number cannot move.
    const stuck: ResearchSnapshot = {
      ...withdrawn,
      experiments: [
        ...withdrawn.experiments,
        ...[5, 6].map((n) => ({
          ...withdrawn.experiments.at(-1)!,
          n,
          status: 'discarded' as const,
          note: `withdrawn (counted: too many withdrawals): ${WITHDRAWN_REASON}.`,
        })),
      ],
    };
    // A long idea and a long withdrawn reason in the Attempts table (0.32).
    const long: ResearchSnapshot = {
      ...withdrawn,
      ideas: [
        {
          id: 99,
          task: real.task.id,
          parent: null,
          kind: 'optimize',
          title: LONG_IDEA,
          brief: '',
          status: 'abandoned',
          priority: 2,
          maxAgents: 1,
          createdBy: 'lead',
          experiments: 1,
          kept: 0,
          bestDelta: null,
          failures: 1,
          summary: null,
          created: 0,
          updated: 0,
        },
      ],
      experiments: withdrawn.experiments.map((e) =>
        e.n === 4 ? { ...e, idea: 99, hypothesis: null, note: LONG_REASON } : e,
      ),
    };
    // A run that failed at once: Codex could not run, and both attempts broke (0.32).
    const failed: ResearchSnapshot = {
      ...none,
      task: {
        ...none.task,
        state: 'failed',
        error: CODEX_FAILED,
        model: 'codex/default',
        focus: { headline: 'Codex could not run', narrative: '', next: [], by: 'auto', at: 0 },
      },
      experiments: real.experiments.slice(0, 2).map((e) => ({
        ...e,
        status: 'crashed',
        metric: null,
        delta: null,
        decision: null,
        hypothesis: null,
        note: CODEX_MODEL_ERROR,
      })),
    };
    const at = (name: string, hash: string): PageEntry => ({
      name,
      page: name.startsWith('run') ? 'run' : name.startsWith('research-new') ? 'new' : 'start',
      hash,
    });
    const states: { entry: PageEntry; answers: Record<string, unknown> }[] = [
      {
        entry: at('start-goals', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': GOALS(repo) },
      },
      {
        entry: at('start-measuring', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': HOLD },
      },
      {
        entry: at('start-no-agent', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_NONE },
      },
      {
        entry: at('start-no-goals', href({ page: 'start', repo: site })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': NO_GOALS(site) },
      },
      {
        entry: at('start-problem', href({ page: 'start', repo })),
        answers: { 'sessions/models': AGENTS_READY, 'research/goals': PROBLEM(repo) },
      },
      { entry: at('run-kept', runAt()), answers: {} },
      {
        entry: at('run-nothing-kept', runAt()),
        answers: {
          'research/snapshot': none,
          'research/report': { text: NOTHING_KEPT, path: null, dir: null },
          'evidence/get': evidenceAnswer(null, { by: 'record' }),
        },
      },
      {
        entry: at('run-nothing-kept-withdrawn', runAt()),
        answers: {
          'research/snapshot': withdrawn,
          'research/report': { text: NOTHING_KEPT, path: null, dir: null },
        },
      },
      {
        entry: at('run-cannot-move', runAt()),
        answers: {
          'research/snapshot': stuck,
          'research/report': { text: NOTHING_KEPT, path: null, dir: null },
        },
      },
      { entry: at('run-agent-failed', runAt()), answers: { 'research/snapshot': failed } },
      {
        entry: at('run-attempts-long', runAt('/attempts')),
        answers: { 'research/snapshot': long },
      },
      {
        entry: at('research-new-no-pi', href({ page: 'new', kind: 'optimize', repo })),
        answers: { 'sessions/models': AGENTS_CLAUDE_ONLY, 'agents/status': STATUS_CLAUDE_ONLY },
      },
    ];
    const problems: string[] = [];
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { entry, answers } of states) {
          // From the page before: a held request goes with it when the next one opens.
          await chrome.answer(answers);
          problems.push(...(await visit(entry, size)));
        }
      }
      expect(problems).toEqual([]);

      // Measuring can be cancelled, and started again.
      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      await chrome.answer({ 'sessions/models': AGENTS_READY, 'research/goals': HOLD });
      await open(href({ page: 'start', repo }));
      await shown('start-measuring');
      await press('Cancel', 'main .start-measuring');
      await chrome.waitFor(says('Measuring stopped.'));
      await press('Measure again', 'main .start-steps');
      await chrome.waitFor(has('main .start-measuring .elapsed'));

      // No agent ready: Check again asks the agents again, not from what was found before.
      await chrome.answer({ 'sessions/models': AGENTS_NONE });
      await open(href({ page: 'start' }));
      await shown('start-no-agent');
      chrome.asked.length = 0;
      await chrome.answer({ 'sessions/models': AGENTS_READY, 'research/goals': GOALS(repo) });
      await press('Check again', 'main .start-steps');
      await chrome.waitFor(has('main .start-steps > li.done .folded'));
      expect(chrome.asked.find((a) => a.route === 'sessions/models')?.body).toEqual({
        fresh: true,
      });

      // Goals measured: pick the second, and Start runs it with the agent chosen, then opens
      // the run's page as a first run.
      await chrome.answer({
        'sessions/models': AGENTS_READY,
        'research/goals': GOALS(repo),
        'research/launch': { task: real.task, resumed: false },
      });
      await open(href({ page: 'start', repo }));
      await shown('start-goals');
      await chrome.evaluate(
        `[...document.querySelectorAll("main .goal-cards [role='radio']")][1].click()`,
      );
      await chrome.waitFor(
        `document.querySelector("main .goal-cards [role='radio'][aria-checked='true']")?.innerText.includes('Make the benchmark faster')`,
      );
      chrome.asked.length = 0;
      await press('Start', 'main .start-go');
      await chrome.waitFor(`location.hash === ${JSON.stringify(runAt('?first=1'))}`);
      const goal = GOALS(repo).goals[1]!;
      expect(chrome.asked.find((a) => a.route === 'research/launch')?.body).toEqual({
        repo,
        name: goal.name,
        text: goal.text,
        files: goal.files,
        mode: 'auto',
        agents: 2,
        agent: 'claude-code',
      });
      await chrome.answer({});
      // The first run's note says what happens, and Hide takes it away for good.
      await shown('run-first');
      await press('Hide', 'main .first-note');
      await chrome.waitFor(`location.hash === ${JSON.stringify(runAt())}`);
      await chrome.waitFor(`!${has('main .first-note')}`);
    } finally {
      // Today, so the next test starts on a page of the app, with every route answered by it.
      await open('#/');
      await chrome.answer({});
    }
  }, 240_000);

  it("a run's numbers read as people read them, and the chart's tips and table too (0.32)", async () => {
    const real = await runNow();
    const people = { people: true, direction: 'minimize' } as const;
    // The newcomer's run: a benchmark in seconds, every digit as the metric gave it. Its check
    // again ran the start and the best in turn.
    const confirmation = confirm(
      [
        [1.21345, 0.291134],
        [1.20987, 0.290871],
        [1.21612, 0.292011],
      ],
      'minimize',
      0,
    );
    const events: [string, Record<string, unknown>][] = [
      ['research.baseline', { value: 1.19682 }],
      ['research.calibrated', { sd: 0.00526308, runs: 5, repeat: 3 }],
      [
        'research.kept',
        { n: 1, previous: 1.19682, value: 0.291134, hypothesis: 'Set iterations to 500' },
      ],
      [
        'research.experiment',
        {
          n: 2,
          lane: 2,
          state: 'discarded',
          metric: 0.302467,
          delta: 0.011333,
          hypothesis: 'Set iterations to 900',
        },
      ],
      ['research.confirmed', { line: confirmation.line }],
      [
        'research.done',
        { state: 'done', baseline: 1.19682, best: 0.291134, kept: 1, experiments: 2 },
      ],
    ];
    const numbers: ResearchSnapshot = {
      ...real,
      task: {
        ...real.task,
        metricName: 'bench seconds',
        baseline: 1.19682,
        best: 0.291134,
        calibration: {
          ...real.task.calibration!,
          runs: [1.19123, 1.20456, 1.19789, 1.18934, 1.20108],
          mean: 1.19682,
          sd: 0.00526308,
          repeat: 3,
          threshold: 0,
          detectable: 0.0114309,
        },
        noise: {
          sd: 0.00935349,
          df: 24,
          runs: 29,
          versions: 5,
          calibrationSd: 0.00526308,
          used: 0.00935349,
          source: 'pooled',
        },
        confirmation,
        focus: {
          headline: 'Done: bench seconds 1.2 → 0.291 (-75.7%)',
          narrative: real.task.focus?.narrative ?? '',
          next: [],
          by: 'auto',
          at: real.task.focus?.at ?? 0,
        },
      },
      experiments: real.experiments.map((e) =>
        e.status === 'kept'
          ? {
              ...e,
              metric: 0.291134,
              runs: [0.291134, 0.290871, 0.292011],
              expected: 0.291387,
              delta: -0.905686,
              decision: {
                step: 'keep',
                gain: 0.905686,
                bar: 0.0187069,
                delta: -0.905686,
                runs: 3,
                baseRuns: 5,
              },
            }
          : {
              ...e,
              metric: 0.302467,
              runs: [0.302467],
              expected: null,
              delta: 0.011333,
              decision: {
                step: 'discard',
                gain: -0.011333,
                bar: 0.0187069,
                delta: 0.011333,
                runs: 1,
                baseRuns: 3,
              },
            },
      ),
      items: [
        {
          name: 'loop',
          baseline: 1.19682,
          best: 0.291134,
          latest: 0.302467,
          min: 0.290871,
          max: 1.20456,
          runs: 9,
          constant: false,
        },
        {
          name: 'startup',
          baseline: 0.0123456,
          best: 0.0123456,
          latest: 0.0123456,
          min: 0.0123456,
          max: 0.0123456,
          runs: 9,
          constant: true,
        },
      ],
      metricNotes: [],
      timeline: events.map(([type, data], i) => ({
        seq: i + 1,
        at: real.task.created + i * 60_000,
        type,
        text: describeEvent(type, data, people)!,
      })),
    };
    const at = (name: string, part = ''): PageEntry => ({ name, page: 'run', hash: runAt(part) });
    try {
      await chrome.answer({ 'research/snapshot': numbers });
      // Each at both widths, light and dark: no number there has more than 4 significant digits.
      const problems: string[] = [];
      for (const size of SIZES) {
        await chrome.resize(size);
        problems.push(...(await visit(at('run-numbers'), size)));
        problems.push(...(await visit(at('run-numbers-attempts', '/attempts/items'), size)));
      }
      expect(problems).toEqual([]);

      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      await open(runAt());
      await shown('run-numbers');
      // The four figures: the start and the best, the noise in 3 significant digits.
      expect((await texts('main dl.stat-tiles dd:not(.detail)')).slice(0, 2)).toEqual([
        '1.2',
        '0.291',
      ]);
      expect((await texts('main dl.stat-tiles dd.detail')).slice(0, 2)).toEqual([
        'bench seconds · noise ±0.00526 over 5 runs',
        '-75.7% · measured 3 times',
      ]);
      // How sure: the check's start and best as people read them (the stored line keeps 4
      // digits), then the noise and the bar to clear.
      const sure = await texts('main .overview .rigor p');
      expect(sure[0]).toMatch(/^Confirmed 1\.21 → 0\.291 \(-76\.0% ± /);
      // The chart's value axis (its ticks sit left of the plot), read as people read numbers.
      const axis = await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main figure.viz svg text.tick[x="58"]')].map((t) => t.textContent)`,
      );
      expect(axis.length).toBeGreaterThan(2);
      for (const tick of axis) expect(tick).toMatch(/^\d(\.\d+)?$/);
      expect(sure).toContain(
        'Noise: ±0.00526 between identical runs (5 baseline runs, mean 1.2). Each change gets 3 runs first, and more when it looks promising. A gain counts when it beats the noise. The run finds a gain of about 0.0114 4 times in 5.',
      );
      expect(sure).toContain(
        'Measured since: ±0.00935 from 29 runs on 5 versions. Changes must clear ±0.00935.',
      );
      // Expected beside measured: 0.291 twice would read the same, so each takes a digit more.
      const rows = () =>
        chrome.evaluate<string[][]>(
          `[...document.querySelectorAll('main .overview table.latest tbody tr')].map((tr) => [...tr.cells].slice(2, 4).map((td) => td.innerText.trim()))`,
        );
      expect(await rows()).toEqual([
        ['', '0.302'],
        ['0.2914', '0.2911'],
      ]);
      // The chart's tip for the kept attempt, and its table: each row's values side by side.
      const chart = `document.querySelector('main figure.viz').scrollIntoView({ block: 'center' })`;
      await chrome.evaluate(chart);
      await chrome.evaluate(
        `document.querySelectorAll('main figure.viz svg circle.hit')[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`,
      );
      await chrome.waitFor(has('main figure.viz .viz-tip'));
      expect(await texts('main figure.viz .viz-tip div')).toEqual([
        'kept: 0.291',
        'experiment 1',
        '#1 agent 1: Set iterations to 500',
      ]);
      if (SHOTS)
        await writeFile(join(SHOTS, 'run-numbers-tip-light-1280.png'), await chrome.screenshot());
      await press('Table', 'main figure.viz');
      await chrome.waitFor(has('main figure.viz .viz-table'));
      await chrome.evaluate(chart);
      expect(
        await chrome.evaluate<string[][]>(
          `[...document.querySelectorAll('main figure.viz .viz-table tr')].map((tr) => [...tr.cells].map((td) => td.innerText.trim()))`,
        ),
      ).toEqual([
        ['experiment', 'best so far', 'kept', 'not kept'],
        ['0', '1.2', '', ''],
        ['1', '0.291', '0.291', ''],
        ['2', '0.291', '', '0.302'],
      ]);
      expect(await chrome.evaluate<string[]>(longNumbers())).toEqual([]);
      if (SHOTS)
        await writeFile(join(SHOTS, 'run-numbers-table-light-1280.png'), await chrome.screenshot());

      // Attempts: measured, expected, the change and what the keep rule needed; then per item.
      await open(runAt('/attempts/items'));
      await shown('run-numbers-attempts');
      expect(
        await chrome.evaluate<string[][]>(
          `[...document.querySelectorAll("main .attempts tr[id^='attempt-']")].map((tr) => [...tr.cells].slice(3, 6).map((td) => td.innerText.trim()))`,
        ),
      ).toEqual([
        ['0.302', '', '+0.0113'],
        ['0.2911', '0.2914', '-0.906'],
      ]);
      expect(await chrome.evaluate<boolean>(says('gain +0.906, needed +0.0187'))).toBe(true);
      // An item's start beside its best and its range: none reads as another it is not.
      expect(
        await chrome.evaluate<string[][]>(
          `[...document.querySelectorAll('main .attempts #run-items tbody tr')].map((tr) => [...tr.cells].slice(0, 4).map((td) => td.innerText.trim()))`,
        ),
      ).toEqual([['loop', '1.197', '0.2911', '0.2909–1.205']]);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 120_000);

  it('a run that waits for its provider reads running, on its page and on Today; review notes that did not stop a run are plain (0.32)', async () => {
    const real = await runNow();
    const resumeAt = Date.now() + 90 * 60_000;
    // Paused for its provider's limit, as escape-html's run was, with its reviewer's notes.
    const waiting: ResearchSnapshot = {
      ...real,
      task: {
        ...real.task,
        state: 'paused',
        resumeAt,
        ended: null,
        confirmation: null,
        review: REVIEW,
        focus: {
          headline: `Paused until ${new Date(resumeAt).toLocaleTimeString()} (provider limit)`,
          narrative: '',
          next: [],
          by: 'auto',
          at: Date.now(),
        },
      },
      pace: { ...real.pace, cooldownUntil: resumeAt },
    };
    // A run that failed, and whose error repeats one of its notes: that note stopped it.
    const blocked: ResearchSnapshot = {
      ...real,
      task: {
        ...real.task,
        state: 'failed',
        kept: 0,
        best: real.task.baseline,
        confirmation: null,
        error: `The check fails on the unchanged code, so no change could be kept. See check.log. Also: ${STOPPING_NOTE}`,
        review: [{ severity: 'high', source: 'lint', text: STOPPING_NOTE }, REVIEW[0]!],
        focus: { headline: 'Checking the setup', narrative: '', next: [], by: 'auto', at: 0 },
      },
      experiments: [],
    };
    // Today with that run under Running now.
    const feed = (await post('today', {})).body as unknown as TodayFeed;
    const today: TodayFeed = {
      ...feed,
      running: [
        {
          id: `run:${ids.run}`,
          kind: 'run',
          title: 'speed',
          project: { name: 'toy', scope: ids.project },
          state: 'paused',
          at: Date.now() - 10 * 60_000,
          href: `#/research/${ids.run}`,
          run: {
            id: ids.run,
            name: 'speed',
            kind: 'optimize',
            state: 'paused',
            metricName: 'score',
            direction: 'minimize',
            baseline: 1000,
            best: 500,
            experiments: 1,
            kept: 1,
            maxExperiments: 2,
            openQuestions: 0,
            verdict: null,
            focus: null,
            spark: [1000, 500],
            resumeAt,
          },
        },
        ...feed.running.filter((r) => r.kind === 'session'),
      ],
    };
    const states: { entry: PageEntry; answers: Record<string, unknown> }[] = [
      {
        entry: { name: 'run-waiting', page: 'run', hash: runAt() },
        answers: { 'research/snapshot': waiting },
      },
      {
        entry: { name: 'run-review-stopped', page: 'run', hash: runAt() },
        answers: { 'research/snapshot': blocked },
      },
      { entry: { name: 'home-waiting', page: 'home', hash: '#/' }, answers: { today } },
    ];
    const problems: string[] = [];
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { entry, answers } of states) {
          await chrome.answer(answers);
          problems.push(...(await visit(entry, size)));
        }
      }
      expect(problems).toEqual([]);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 120_000);

  it("Today, Work, a project's Overview, What was tried and a shared run read a start beside its best (0.32)", async () => {
    // The finished run in seconds, with every digit its metric gave. At 3 significant digits its
    // start and its best both read 1.2, so side by side each takes a fourth.
    const [start, best, worse] = [1.19682, 1.19511, 1.19803];
    const metric = 'bench seconds';
    const run: HomeRun = {
      id: ids.run,
      name: 'speed',
      kind: 'optimize',
      state: 'done',
      metricName: metric,
      direction: 'minimize',
      baseline: start,
      best,
      experiments: 2,
      kept: 1,
      maxExperiments: 2,
      openQuestions: 0,
      verdict: null,
      focus: null,
      spark: [start, best, best],
    };
    // Today: the run at work under Running now, and finished under Since yesterday.
    const feed = (await post('today', {})).body as unknown as TodayFeed;
    const today: TodayFeed = {
      ...feed,
      running: [
        {
          id: `run:${ids.run}`,
          kind: 'run',
          title: 'speed',
          project: { name: 'toy', scope: ids.project },
          state: 'running',
          at: Date.now() - 10 * 60_000,
          href: `#/research/${ids.run}`,
          run: { ...run, state: 'running', experiments: 1 },
        },
        ...feed.running.filter((r) => r.kind === 'session'),
      ],
      since: { ...feed.since, runs: [run] },
    };
    const { tasks } = (await post('research/list')).body as unknown as { tasks: TaskView[] };
    const close = { metricName: metric, baseline: start, best };
    const list = { tasks: tasks.map((t) => (t.id === ids.run ? { ...t, ...close } : t)) };
    // Its watches measure seconds too: good beside last.
    const { watches } = (await post('research/watches', {})).body as unknown as {
      watches: WatchView[];
    };
    const watched = {
      watches: watches.map((w) =>
        w.kind === 'build'
          ? w
          : {
              ...w,
              metric: 'bench_seconds',
              goodValue: start,
              lastValue: w.id === WATCH_WORSE ? best : worse,
            },
      ),
    };
    const hub = (await post('memory/project', { scope: ids.project }))
      .body as unknown as ProjectHub;
    const project: ProjectHub = {
      ...hub,
      research: hub.research.map((r) => (r.id === ids.run ? { ...r, ...close } : r)),
    };
    // What was tried: the kept change, the run's dead end, and Ann's, each against its own base.
    const { findings } = (await post('research/tried', { project: ids.project }))
      .body as unknown as {
      findings: TriedFinding[];
    };
    const tried = {
      findings: findings.map((f) => ({
        ...f,
        rows: f.rows.map((r) => ({
          ...r,
          metric,
          base: start,
          ...(r.result === 'kept'
            ? { expected: 1.19344, measured: best, gain: start - best }
            : r.origin
              ? { expected: 1.19, measured: worse, gain: start - worse }
              : { expected: null, measured: worse, gain: best - worse }),
        })),
      })),
    };
    // A teammate's shared run, measured the same way.
    const shared = {
      run: {
        uid: 'u2:t5',
        by: 'Ann',
        mine: false,
        name: 'faster start',
        goal: 'Start the loop faster.',
        state: 'done',
        metric,
        baseline: start,
        best,
        verdict: 'confirmed',
        branch: 'mypi/faster-start',
        finished: Date.now() - 3_600_000,
      },
      comments: [],
    };
    const at = (name: string, page: PageEntry['page'], hash: string): PageEntry => ({
      name,
      page,
      hash,
    });
    const scope = `#/p/${encodeURIComponent(ids.project)}`;
    const states = [
      at('home-numbers', 'home', '#/'),
      at('work-numbers', 'work', '#/work'),
      at('project-numbers', 'project-page', scope),
      at('project-tried-numbers', 'project-page', `${scope}/knowledge?show=tried`),
      at('team-run-numbers', 'team-run', `#/team/run/${encodeURIComponent('u2:t5')}`),
    ];
    try {
      await chrome.answer({
        today,
        'research/list': list,
        'research/watches': watched,
        'memory/project': project,
        'research/tried': tried,
        'team/run': shared,
      });
      // Each at both widths, light and dark: no number there has more than 4 significant digits.
      const problems: string[] = [];
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const entry of states) problems.push(...(await visit(entry, size)));
      }
      expect(problems).toEqual([]);

      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      // Today: the finished run's start beside its best; the run at work says its best alone.
      await open('#/');
      await shown('home-numbers');
      expect(await texts('main a.run-card .metric-line')).toEqual([
        'bench seconds 1.197 → 1.195 -0.1%',
      ]);
      expect(await chrome.evaluate<boolean>(says('toy · 1 of 2 tries · best 1.2 (-0.1%)'))).toBe(
        true,
      );
      // Work: the run's best alone, and each watch's good beside its last.
      const lines = () => texts('main ul.work-rows a.work-row .work-main > .small');
      await open('#/work');
      await shown('work-numbers');
      expect(await lines()).toEqual(
        expect.arrayContaining([
          '2 of 2 tries · best 1.2 (-0.1%)',
          'release · good 1.197 s · last 1.195 s · every day',
          'develop · good 1.197 s · last 1.198 s · every day at 02:00',
        ]),
      );
      // The project's Overview: its run from the start to the best.
      await open(scope);
      await shown('project-numbers');
      expect(await lines()).toContain('bench seconds 1.197 → 1.195 (-0.1%)');
      // What was tried: what each attempt expected, measured and was measured against.
      await open(`${scope}/knowledge?show=tried`);
      await shown('project-tried-numbers');
      expect(await texts('main .tried-list .tried-what > .small:not(.muted)')).toEqual([
        'bench seconds: measured 1.198, against 1.195',
        'bench seconds: expected 1.19, measured 1.198, against 1.197',
        'bench seconds: expected 1.19, measured 1.195, against 1.197',
      ]);
      // A teammate's shared run.
      await open(`#/team/run/${encodeURIComponent('u2:t5')}`);
      await shown('team-run-numbers');
      expect(await texts('main .team-run p.card strong')).toEqual(['bench seconds: 1.197 → 1.195']);
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 180_000);

  it("a run's and a session's evidence, Today's evidence lines, and the answers in Settings (0.33)", async () => {
    const pull = 'https://github.com/acme/api/pull/482';
    const hour = 3_600_000;
    const choice = (patch: Record<string, unknown>) => ({
      project: ids.project,
      name: 'api',
      choice: 'ask',
      default: 'ask',
      open: false,
      connected: true,
      offered: true,
      may: 'ask',
      off: null,
      ...patch,
    });
    const posted = (patch: Record<string, unknown>) => ({
      state: 'posted',
      status: 'complete',
      pr: 482,
      url: pull,
      marked: false,
      at: Date.now() - hour,
      ...patch,
    });
    const record = runRecord();
    const complete = {
      ...evidenceAnswer(record, codeHere(record)),
      posted: posted({}),
      choice: choice({ choice: 'always', may: 'yes' }),
      ready: false,
    };
    const partial = {
      ...evidenceAnswer(record, codeHere(record, true)),
      posted: posted({ marked: true }),
      choice: choice({}),
      ready: true,
    };
    const checked = sessionRecord();
    const session = {
      ...evidenceAnswer(checked, codeHere(checked)),
      posted: null,
      choice: choice({ choice: null, open: true }),
      ready: true,
    };
    // Today with a line of each kind, above what is there already.
    const feed = (await post('today', {})).body as unknown as TodayFeed;
    const where = { name: 'toy', scope: ids.project };
    const line = (kind: string, at: number, more: Record<string, unknown>) =>
      ({
        id: `${kind}:${ids.project}:${at}`,
        kind,
        project: where,
        at: Date.now() - at,
        href: `${runAt()}/overview/evidence`,
        actions: [],
        ...more,
      }) as unknown as TodayFeed['needs'][number];
    const today: TodayFeed = {
      ...feed,
      needs: [
        line('evidence-question', 60_000, {
          title: 'Post evidence on pull requests for toy?',
          detail: EVIDENCE_SENT,
          actions: ['always', 'ask', 'never'].map((post) => ({
            label: post === 'ask' ? 'Ask each time' : post[0]!.toUpperCase() + post.slice(1),
            route: 'evidence/choose',
            body: { project: ids.project, post },
            confirm: 'Sure?',
          })),
          atComputer: EVIDENCE_AT_COMPUTER,
        }),
        line('evidence-partial', 2 * 60_000, {
          title: 'The evidence on pull request 482 turned partial',
          detail:
            'New commits came after the checked one on mypi/speed. Run the checks on them, then send the card again:',
          command: { line: 'mypi evidence --run speed', where: 'in a terminal' },
        }),
        line('evidence-ready', 3 * 60_000, {
          title: 'The evidence of ann/retry is ready to post',
          detail:
            "It reads complete. Post sends it to MyPi's server, which puts it on the pull request once one opens.",
          actions: [
            { label: 'Post', route: 'evidence/post', body: { run: ids.run }, done: 'Sent.' },
          ],
        }),
        line('evidence-refused', 4 * 60_000, {
          title: "MyPi's server did not post the evidence of ann/docs",
          detail: 'The App is not installed on acme/api.',
        }),
        ...feed.needs,
      ],
    };
    const choices = {
      default: 'ask',
      projects: [
        choice({ choice: 'always', may: 'yes' }),
        choice({ project: 'git:b1', name: 'web', choice: 'never', may: 'no', off: 'never' }),
        choice({ project: 'git:c2', name: 'docs', connected: false, may: 'no', off: 'no-server' }),
      ],
    };
    const at = (name: string, page: PageEntry['page'], hash: string): PageEntry => ({
      name,
      page,
      hash,
    });
    const states: { entry: PageEntry; answers: Record<string, unknown> }[] = [
      {
        entry: at('run-evidence-complete', 'run', runAt('/overview/evidence')),
        answers: { 'evidence/get': complete },
      },
      {
        entry: at('run-evidence-partial', 'run', runAt('/overview/evidence')),
        answers: { 'evidence/get': partial },
      },
      {
        entry: at('session-evidence', 'session', `#/sessions/${encodeURIComponent(ids.session)}`),
        answers: { 'evidence/get': session },
      },
      { entry: at('home-evidence', 'home', '#/'), answers: { today } },
      {
        entry: at('settings-evidence', 'settings', '#/settings'),
        answers: { 'evidence/choices': choices },
      },
    ];
    try {
      const problems: string[] = [];
      for (const size of SIZES) {
        await chrome.resize(size);
        for (const { entry, answers } of states) {
          await chrome.answer(answers);
          problems.push(...(await visit(entry, size)));
        }
        // The card opened, as GitHub shows it: its tables scroll in their box, never the page.
        await chrome.answer({ 'evidence/get': complete });
        await open(runAt('/overview/evidence'));
        await shown('run-evidence-complete');
        await press('Show the card', 'main #run-evidence');
        await chrome.waitFor(has('main #run-evidence .evidence-card table'));
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          const seen = await chrome.evaluate<Measured>(MEASURED);
          if (seen.scrollWidth > seen.clientWidth)
            problems.push(`the card at ${size.width}, ${scheme}: scrolls sideways`);
          if (SHOTS) {
            await chrome.evaluate(`scrollTo(0, 0), ${PAINTED}`);
            await writeFile(
              join(SHOTS, `run-evidence-card-${scheme}-${size.width}.png`),
              await chrome.screenshot(true),
            );
          }
        }
        // The session's section opened: the question, its answers, and the checks.
        await chrome.answer({ 'evidence/get': session });
        await open(`#/sessions/${encodeURIComponent(ids.session)}`);
        await shown('session-evidence');
        await chrome.evaluate(`document.querySelector('main #session-evidence summary').click()`);
        await chrome.waitFor(
          `[...document.querySelectorAll('main #session-evidence .evidence-question button')].map((b) => b.innerText).join('|') === 'Always|Ask each time|Never'`,
        );
        expect(
          await chrome.evaluate<string>(
            `document.querySelector('main #session-evidence .evidence-question strong').innerText`,
          ),
        ).toBe('Post evidence on pull requests for api?');
        expect(await texts('main #session-evidence .evidence-checks > li')).toEqual([
          'pnpm test passed',
          'pnpm typecheck passed',
          'pnpm lint unknown the shell hid its exit code',
        ]);
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          const seen = await chrome.evaluate<Measured>(MEASURED);
          if (seen.scrollWidth > seen.clientWidth)
            problems.push(`the session's evidence at ${size.width}, ${scheme}: scrolls sideways`);
          if (SHOTS) {
            await chrome.evaluate(
              `document.querySelector('main #session-evidence').scrollIntoView({ block: 'start' }), ${PAINTED}`,
            );
            await writeFile(
              join(SHOTS, `session-evidence-open-${scheme}-${size.width}.png`),
              await chrome.screenshot(false),
            );
          }
        }
      }
      expect(problems).toEqual([]);

      await chrome.resize(SIZES[0]!);
      await chrome.setScheme('light');
      await chrome.answer({ 'evidence/get': complete });
      await open(runAt('/overview/evidence'));
      await shown('run-evidence-complete');
      await press('Show the card', 'main #run-evidence');
      await chrome.waitFor(has('main #run-evidence .evidence-card table'));
      // The card's text: the record is not shown, the hidden marker neither, and a zero-width
      // space still keeps a name from being a mention. No element the card did not ask for.
      const card = await chrome.evaluate<{ text: string; tags: string[] }>(`(() => {
        const box = document.querySelector('main #run-evidence .evidence-card');
        return { text: box.innerText, tags: [...new Set([...box.querySelectorAll('*')].map((e) => e.localName))].sort() };
      })()`);
      expect(card.text).toContain('MyPi evidence: complete');
      expect(card.text).not.toContain('mypi-evidence');
      expect(card.text).toContain('Dara, 21 Oct 2026');
      expect(card.tags).toEqual(
        expect.not.arrayContaining(['script', 'img', 'iframe', 'a', 'style']),
      );
      expect(card.tags).toEqual(expect.arrayContaining(['details', 'summary', 'table', 'sub']));

      // Post, after "ask each time": what became of it, in one line, from the computer's answer.
      await chrome.answer({
        'evidence/get': partial,
        'evidence/post': { state: 'posted', status: 'partial', pr: 482, url: pull, same: false },
      });
      await open(runAt('/overview/evidence'));
      await shown('run-evidence-partial');
      chrome.asked.length = 0;
      await press('Post evidence', 'main #run-evidence');
      // Asked first, as Today asks it.
      await chrome.waitFor(
        says('Post this card? Anyone who can see the pull request can read it.'),
      );
      expect(chrome.asked.some((a) => a.route === 'evidence/post')).toBe(false);
      await press('Post', 'main #run-evidence');
      await chrome.waitFor(
        `document.querySelector('main #run-evidence .evidence-said')?.innerText === 'Posted on pull request 482: partial.'`,
      );
      expect(chrome.asked.find((a) => a.route === 'evidence/post')?.body).toEqual({ run: ids.run });

      // At this computer the question is answered on the page, asked first; the line that says
      // where it is answered instead shows only where the page may not answer it.
      await chrome.answer({ today, 'evidence/choose': choice({ choice: 'ask' }) });
      await open('#/');
      await shown('home-evidence');
      expect(await chrome.evaluate<boolean>(has('main ul.needs .need-elsewhere'))).toBe(false);
      await chrome.answer({
        'evidence/get': session,
        'evidence/choose': choice({ choice: 'ask' }),
      });
      await open(`#/sessions/${encodeURIComponent(ids.session)}`);
      await shown('session-evidence');
      chrome.asked.length = 0;
      await chrome.evaluate(`document.querySelector('main #session-evidence summary').click()`);
      await press('Ask each time', 'main #session-evidence');
      await chrome.waitFor(says('Post the evidence of api only when you say so?'));
      await press('Ask each time', 'main #session-evidence');
      for (let t = 0; t < 50 && !chrome.asked.some((a) => a.route === 'evidence/choose'); t++)
        await sleep(100);
      expect(chrome.asked.find((a) => a.route === 'evidence/choose')?.body).toEqual({
        project: ids.project,
        post: 'ask',
      });
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 240_000);

  it('Watch this: on a finished run and on a spec of the form, which opens the new watch; Stop watching asks first', async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    const at = 'main .watch-this';
    const chooser = 'main .watch-chooser';
    const often = `${chooser} select[aria-label='How often']`;
    // A finished Improve run whose spec is still in the repository, and not watched.
    await open(runAt());
    await shown('run');
    await chrome.waitFor(`!!${button('Watch this', at)}`);
    await press('Watch this', at);
    await chrome.waitFor(has(often));
    // Every day at 02:00 unless another is chosen, with what it does and costs.
    expect(await chrome.evaluate<string>(`document.querySelector("${often}").value`)).toBe('at');
    expect(
      await chrome.evaluate<string>(
        `document.querySelector("${chooser} input[aria-label='Time of day']").value`,
      ),
    ).toBe('02:00');
    expect(
      await chrome.evaluate<boolean>(says('It measures on this computer, with no model.')),
    ).toBe(true);
    if (SHOTS)
      await writeFile(join(SHOTS, 'run-watch-this-light-1280.png'), await chrome.screenshot());
    await press('Cancel', chooser);
    await chrome.waitFor(`!!${button('Watch this', at)}`);

    // The form's spec list: the spec picked can be watched as it is.
    await open('#/research/new');
    await shown('research-new');
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await chrome.evaluate(
      `document.querySelector(${JSON.stringify(`main ol.steps button[title="${repo}"]`)}).click()`,
    );
    await chrome.waitFor(`!!${button('Watch this', at)}`);
    await press('Watch this', at);
    await chrome.waitFor(has(often));
    await chrome.evaluate(
      `document.querySelector("${chooser}").scrollIntoView({ block: 'center' })`,
    );
    if (SHOTS)
      await writeFile(join(SHOTS, 'new-watch-this-light-1280.png'), await chrome.screenshot());
    await pick(often, '6h');
    await chrome.waitFor(`!document.querySelector("${chooser} input[aria-label='Time of day']")`);
    await press('Watch', chooser);
    // The new watch's page opens, on the repository's branch.
    await chrome.waitFor(`location.hash.startsWith('#/watch/') && ${h1('speed')}`);
    const id = decodeURIComponent((await chrome.evaluate<string>('location.hash')).slice(8));
    await chrome.waitFor(
      `document.querySelector('main .watch-line')?.innerText.includes('main · toy · every 6 hours')`,
    );
    const listed = async () =>
      ((await post('research/watches', {})).body.watches as WatchView[]).filter(
        (w) => w.name === 'speed',
      );
    expect(await listed()).toEqual([
      expect.objectContaining({ id, branch: 'main', everyMs: 21_600_000 }),
    ]);
    // The run's page reads Watched now, and leads to it. Another goal shares its row (0.32).
    await open(runAt());
    await shown('run');
    await chrome.waitFor(`!!document.querySelector("${at} a[href^='#/watch/']")`);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('${at} a')].map((a) => a.innerText + ' ' + a.getAttribute('href').split('?')[0])`,
      ),
    ).toEqual([`Watched #/watch/${encodeURIComponent(id)}`, 'Find another goal #/start']);
    expect(await texts(`${at} .muted`)).toEqual(['on main · every 6 hours']);
    // Stop watching asks first, then Work opens and the watch is gone with its measurements.
    await open(watchAt(id));
    await chrome.waitFor(h1('speed'));
    await press('Stop watching', 'main .watch-controls');
    await chrome.waitFor(says('Stop watching and forget its measurements?'));
    await press('Stop watching', 'main .watch-ask');
    await chrome.waitFor(`location.hash === '#/work'`);
    await shown('work');
    expect(await listed()).toEqual([]);
  }, 90_000);

  it('keeps a stored choice of theme over the system scheme after a reload', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/');
    await shown('home');
    const system = await bySystem();
    // Each choice against the other scheme: a stored "dark" under a light system, and the reverse.
    for (const [choice, scheme] of [
      ['dark', 'light'],
      ['light', 'dark'],
    ] as const) {
      await chrome.evaluate(
        `localStorage.setItem('mypi.theme', ${JSON.stringify(choice)}); window.stale = true;`,
      );
      await chrome.setScheme(scheme);
      await chrome.reload();
      await chrome.waitFor(`!window.stale && ${shows('home')}`);
      expect(await background(), `${choice} chosen, the system is ${scheme}`).toBe(system[choice]);
    }
  }, 60_000);

  it('changes the theme from Settings at once, and Auto follows the system again', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/settings');
    await shown('settings');
    const system = await bySystem();
    await chrome.setScheme('light');
    const choice = (label: string) =>
      `[...document.querySelectorAll("main [role='radiogroup'][aria-label='Theme'] [role='radio']")].find((b) => b.innerText === ${JSON.stringify(label)})`;
    const state = () =>
      chrome.evaluate<{ stored: string | null; checked: string[]; bars: string[] }>(`({
        stored: localStorage.getItem('mypi.theme'),
        checked: [...document.querySelectorAll("main [aria-label='Theme'] [aria-checked='true']")].map((b) => b.innerText),
        bars: [...document.querySelectorAll("meta[name='theme-color']")].map((m) => m.content),
      })`);
    const auto = await state();
    expect(auto).toMatchObject({ stored: null, checked: ['Auto'] });
    await chrome.evaluate(`${choice('Dark')}.click()`);
    await chrome.evaluate(PAINTED);
    expect(await background()).toBe(system.dark);
    // The browser's own bars take the page's colour, whichever scheme the system has.
    expect(await state()).toEqual({
      stored: 'dark',
      checked: ['Dark'],
      bars: [system.dark, system.dark],
    });
    await chrome.evaluate(`${choice('Auto')}.click()`);
    await chrome.evaluate(PAINTED);
    expect(await background()).toBe(system.light);
    expect(await state()).toEqual(auto);
  }, 60_000);
});
