// 0.35 (STEP3 A9, T22): Ben's MyPi did the work Ann asked for, and it becomes a pull request when he says
// so: he presses the button, or he ticked it in advance for this one request. `git` and `gh` are stand-ins
// that note what they are given, so the test reads what really went out. The rest of it: pull-requests-*.
import { describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { readCard, type TodayFeed } from '@mypi/shared';
import { homePlugin } from '../../apps/mypi/src/daemon/home.js';
import { messageFor } from '../../apps/mypi/src/daemon/notify.js';
import { ASKED, inState, refusal } from '../helpers/request-work.js';
import { git } from '../helpers/tmp.js';
import { page } from '../helpers/two-projects.js';
import {
  world,
  ann,
  ben,
  origin,
  hub,
  WORK,
  worked,
  press,
  runOf,
  asked,
  wentOut,
  URL7,
} from '../helpers/pull-requests.js';

describe('from checked work to a pull request', () => {
  it('Ben presses the button: his branch goes, a draft opens, and both read where it is', async () => {
    const calls: string[] = [];
    const { work, id, task } = await worked({
      ...WORK,
      other: (system) => (calls.push(system), '{}'),
    });
    await inState(ann, id, 'checked');
    // Nothing goes by itself.
    await sleep(200);
    expect(hub.calls()).toEqual([]);
    const { run } = await work.plan(id);
    expect([run!.passed, run!.pull!.url]).toEqual([true, undefined]);
    expect(await press(task)).toEqual({ url: URL7, number: 7 });
    expect(
      hub.calls().map(({ program, args }) => `${program} ${asked(args).slice(0, 2).join(' ')}`),
    ).toEqual(['gh auth status', 'git push --no-follow-tags', 'gh pr create']);
    // What was checked is on the project's remote, on the run's own branch; the main one did not move.
    expect(git(origin, 'rev-parse', task.branch!)).toBe(task.bestCommit);
    expect(git(origin, 'rev-parse', 'main')).toBe(task.baseCommit);
    // The project's history says what was done, by the title of the plan: nothing of attempts or numbers.
    expect(git(origin, 'log', '--format=%an|%B', `main..${task.branch!}`).trim()).toBe(
      'MyPi research|The orders route names its field `state` in place of `status`\n\nName the field state',
    );
    const [pull] = hub.pulls();
    expect(pull!.title).toBe('The orders route names its field `state` in place of `status`');
    expect(pull!.args).toEqual(
      expect.arrayContaining(['--draft', '--repo', 'github.com/acme/api', '--base', 'main']),
    );
    expect(pull!.body).toMatch(
      /^Asked for by a teammate through MyPi\.\n\n<!-- mypi-evidence v1 -->\n### MyPi evidence: /,
    );
    expect(pull!.body).toContain('<details><summary>Full report</summary>');
    // Its attempt 1 is no issue 1 of the project, and nobody is called by it.
    const report = pull!.body.split('Full report</summary>')[1]!;
    expect(report).not.toMatch(/[@#]\w/);
    // It is of the work. What a run says of measuring is nothing to the project's people.
    expect(report.match(/^## .+$/gm)).toEqual([
      '## What was asked',
      '## What changed',
      '## How it was checked',
      '## What was tried and did not work',
      '## What was not checked',
    ]);
    expect(report).toContain('- Name the field state\n');
    expect(report).toContain('src/orders.js');
    expect(report).not.toMatch(/Checks before|Lessons|Next ideas|metric|baseline|experiment/i);
    // No model was asked to review the setup, or for lessons and ideas.
    expect(calls.filter((system) => /setup of an automated|experiment log/.test(system))).toEqual(
      [],
    );

    // The thread, for both.
    const seen = await inState(ann, id, 'proposed');
    expect(seen.words).toBe("Ben's MyPi opened a pull request for you.");
    expect(seen.messages.at(-1)).toMatchObject({
      by: "Ben's MyPi",
      via: 'mypi',
      text: `The pull request is open: ${URL7}`,
      sources: [],
    });
    expect((await page(ben, id)).words).toBe('The pull request is open.');
    expect(await runOf(task)).toMatchObject({ pull: { url: URL7, number: 7, told: true } });
    // It hears of it once, however often this is asked.
    await press(task);
    await work.requests.follow();
    await sleep(150);
    expect((await page(ann, id)).messages).toHaveLength(2);
    expect(hub.pulls()).toHaveLength(1);
    // Her Today and her alert say it, and lead to the thread.
    const alert = ann.emitted.find((e) => e.type === 'team.answer');
    expect(alert).toMatchObject({
      thread: id,
      message: "Ben's MyPi opened a pull request for you.",
    });
    expect(messageFor(alert as never, {})!.body).toBe("Ben's MyPi opened a pull request for you.");
    homePlugin({ ...work.d, memory: ann.memory, routes: ann.routes } as never);
    const { needs } = await ann.route<TodayFeed>('/today');
    expect(needs).toMatchObject([
      {
        kind: 'answer',
        title: "Ben's MyPi opened a pull request for you.",
        href: `#/threads/${id}`,
      },
    ]);
    // "What it did" lists answers, and this is none.
    expect(await ben.route('/threads/answers')).toEqual({ answers: [] });
  }, 90_000);

  it.each([
    ['cannot answer', { verdict: 'maybe' }, 'complete', 'Confirmed.'],
    [
      'disagrees',
      { verdict: 'fail', reasons: ['It renames nothing.'] },
      'partial',
      'Not confirmed.',
    ],
  ])(
    'the card of work that passed, when a second opinion MyPi chose %s',
    async (_what, answer, status, word) => {
      const { id, task } = await worked(
        {
          ...WORK,
          other: (system) => (/second opinion/.test(system) ? JSON.stringify(answer) : '{}'),
        },
        {},
        { checker: async () => 'pi' },
      );
      await inState(ann, id, 'checked');
      await press(task);
      const { body } = hub.pulls()[0]!;
      expect(body).toContain(`### MyPi evidence: ${status}\n`);
      expect(body).toContain(`**${word}**`);
      const record = readCard(body)!;
      const silent = status === 'complete';
      expect(record.checks[0]!.result).toBe(silent ? 'passed' : 'unknown');
      // What nobody said is named where the card says what was not checked.
      expect(record.gaps.some((gap) => gap.kind === 'no-opinion')).toBe(silent);
      expect(/\*\*Not checked\*\*\n- No second opinion/.test(body)).toBe(silent);
      expect(body.includes('was not confirmed when it was measured again')).toBe(!silent);
    },
    90_000,
  );

  it('a push that fails leaves it checked, says why, and can be tried again', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    hub.set({ push: { code: 128, says: 'fatal: unable to access: Could not resolve host' } });
    expect(await refusal(press(task))).toBe(
      'The remote could not be reached, so nothing was pushed.',
    );
    expect(await work.plan(id)).toMatchObject({
      run: {
        pull: {
          problem: {
            text: 'The remote could not be reached, so nothing was pushed.',
            fix: 'Look at your network, then try again.',
          },
        },
      },
    });
    expect((await page(ann, id)).state).toBe('checked');
    // Nothing tries it again but he.
    await work.requests.follow();
    await sleep(150);
    expect(wentOut()).toEqual(['git push']);
    // Ben's Today has it as his to do next.
    homePlugin(work.d);
    const { needs } = await ben.route<TodayFeed>('/today');
    expect(needs).toMatchObject([
      {
        title: `The work for Ann passed its check: ${ASKED.slice(0, 200)}`,
        detail: 'The remote could not be reached, so nothing was pushed.',
      },
    ]);
    hub.set({});
    expect(await press(task)).toMatchObject({ number: 7 });
    expect((await work.plan(id)).run!.pull).not.toHaveProperty('problem');
    await inState(ann, id, 'proposed');
  }, 90_000);

  it('MyPi’s server away: the pull request opens, and the thread hears of it later, once', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    // It gets nothing; then it gets the message, and its answer is lost on the way.
    world.server.fake.cut = () => 'before';
    await press(task);
    await work.requests.follow();
    await work.requests.follow();
    expect((await page(ben, id)).state).toBe('checked');
    world.server.fake.cut = (method) => (method === 'POST' ? 'after' : 'before');
    ben.memory.db.prepare('UPDATE thread_outbox SET next = 0').run();
    await ben.threads.flush();
    world.server.fake.cut = null;
    ben.memory.db.prepare('UPDATE thread_outbox SET next = 0').run();
    await ben.threads.flush();
    expect((await inState(ann, id, 'proposed')).messages).toHaveLength(2);
  }, 90_000);
});
