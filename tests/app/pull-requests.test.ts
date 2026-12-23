// 0.35 (STEP3 A9, T22): Ben's MyPi did the work Ann asked for, and it becomes a pull request when he says
// so: he presses the button, or he ticked it in advance for this one request. `git` and `gh` are stand-ins
// that note what they are given, so the test reads what really went out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PullRequest, TaskRecord } from '@mypi/research';
import {
  readCard,
  type PlanView,
  type RequestView,
  type TaskView,
  type TodayFeed,
} from '@mypi/shared';
import { planLines } from '@mypi/team';
import { offeredOps, OPS, refusal as refusedRemotely } from '@mypi/remote';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';
import { homePlugin } from '../../apps/mypi/src/daemon/home.js';
import { messageFor } from '../../apps/mypi/src/daemon/notify.js';
import { fakeHub, type FakeHub } from '../helpers/fake-hub.js';
import {
  annAndBen,
  ASKED,
  DONE,
  inState,
  planFor,
  refusal,
  request,
  submit,
  write,
  type Script,
} from '../helpers/request-work.js';
import { git } from '../helpers/tmp.js';
import { API, page, until, type Computer } from '../helpers/two-projects.js';

let world: Awaited<ReturnType<typeof annAndBen>>;
let ann: Computer;
let ben: Computer;
let repo: string;
let origin: string;
let hub: FakeHub;
let restore: () => void;
beforeEach(async () => {
  world = await annAndBen('mypi-pull-');
  ({ ann, ben, repo, origin } = world);
  hub = fakeHub(world.dir);
  restore = hub.use();
});
afterEach(async () => {
  restore();
  await world.close();
});
/** A change with a test of the project's own, as the agents are told to make. */
const TESTED = write('test/state.test.js', "require('../src/orders.js').field() === 'state';\n");
const WORK: Partial<Script> = {
  work: () => [
    DONE,
    TESTED,
    submit('Name the field state', { summary: 'As @dara said, see #12.' }),
  ],
};
/** A request, with its plan as Ben left it, started and done. */
async function worked(
  script: Partial<Script> = WORK,
  plan: Partial<PlanView> = {},
  options: Parameters<typeof world.at>[1] = {},
) {
  const work = await world.at(script, options);
  const id = await request(ann, ASKED);
  const { plan: read } = await work.ready(id);
  if (Object.keys(plan).length)
    await ben.route('/threads/plan/save', { id, print: read!.print, ...plan });
  expect(await work.start(id, { unsandboxed: true })).toMatchObject({ started: true });
  const task = await work.ended(id);
  expect([task.error, task.state]).toEqual([null, 'done']);
  return { work, id, task };
}
const press = (task: Pick<TaskRecord, 'id'>, more: Record<string, unknown> = {}) =>
  ben.route<PullRequest>('/research/pr', { task: task.id, ...more });
const runOf = async (task: Pick<TaskRecord, 'id'>) =>
  (await ben.route<{ task: TaskView }>('/research/get', { task: task.id })).task;
/** What would open or change something out there. */
/** What a program was asked to do, without what git was told for that call alone. */
const asked = (args: string[]) => (args[0] === '-c' ? args.slice(2) : args);
const wentOut = () => hub.changes().map(({ program, args }) => `${program} ${asked(args)[0]}`);
const URL7 = 'https://github.com/acme/api/pull/7';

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

describe('the server does not take the address', () => {
  const messages = () =>
    world.server.fake.seen.filter((c) => c.method === 'POST' && c.path.endsWith('/messages'))
      .length;
  /** What Ben reads of it, on the request's page and in the terminal. */
  const why = async (id: string) => {
    const view = await ben.route<RequestView>('/threads/plan', { id });
    const { unheard } = view.run!.pull!;
    const said = unheard ? `${unheard.text} ${unheard.fix}` : null;
    const lines = planLines(view, await page(ben, id));
    expect(lines.some((line) => line.includes('has not heard of it'))).toBe(!!said);
    if (said) expect(lines).toContain(`  ${said}`);
    return said;
  };

  it('since his MyPi is off: Ben reads so, and Ann hears of it once it is on again', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    await ben.route('/team/agent/switch', { on: false });
    const before = messages();
    expect(await press(task)).toEqual({ url: URL7, number: 7 });
    await work.requests.follow();
    // It is not even asked: the server would only say the same.
    expect(messages()).toBe(before);
    expect(await why(id)).toBe(
      'Ann has not heard of it yet: your MyPi is off in Acme. Turn it on again, and MyPi tells them.',
    );
    await ben.route('/team/agent/switch', { on: true });
    work.requests.switched();
    const told = await inState(ann, id, 'proposed');
    expect(told.messages.at(-1)!.text).toBe(`The pull request is open: ${URL7}`);
    expect([await why(id), messages()]).toEqual([null, before + 1]);
  }, 90_000);

  it('turned off on another computer of his: refused once, and it goes when that is over', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    const agent = [...world.server.fake.threads.agents.values()][0]!;
    agent.on = false;
    const before = messages();
    await press(task);
    await until(() => ben.threads.mine().length === 0 && messages() > before);
    for (let i = 0; i < 5; i++) await work.requests.follow();
    // Asked once, not again and again, and nothing says "not sent" of words that were not his.
    expect([messages(), ben.threads.notSent()]).toEqual([before + 1, []]);
    expect((await page(ben, id)).state).toBe('checked');
    expect(await why(id)).toContain('Ann has not heard of it yet: your MyPi is off in Acme.');
    expect((await runOf(task)).pull).toMatchObject({ url: URL7 });
    expect((await runOf(task)).pull!.told).toBeUndefined();
    agent.on = true;
    work.requests.switched();
    await inState(ann, id, 'proposed');
    expect(await why(id)).toBeNull();
  }, 90_000);

  it('its project is not the team’s there: he reads that, and it is tried again later, not at once', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    const project = [...world.server.fake.projects.values()].find((p) => p.remote === API)!;
    project.remote = 'github.com/acme/moved';
    const before = messages();
    await press(task);
    await until(() => ben.threads.mine().length === 0 && messages() > before);
    expect(await why(id)).toBe(
      'Ann has not heard of it yet: your server knows no project of this team at that address. Look at the project under Team. MyPi tries again by itself.',
    );
    project.remote = API;
    work.requests.switched();
    await work.requests.follow();
    expect(messages()).toBe(before + 1);
    const { now } = Date;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 6 * 60_000);
    await work.requests.follow();
    vi.restoreAllMocks();
    await inState(ann, id, 'proposed');
    expect(await why(id)).toBeNull();
  }, 90_000);

  it('Ann closed the thread first: he reads so, and nothing is sent into it', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    // His computer has not heard of it yet.
    vi.spyOn(ben.threads, 'pull').mockResolvedValue(undefined);
    await ann.route('/threads/state', { id, state: 'closed' });
    const before = messages();
    await press(task);
    await until(() => ben.threads.mine().length === 0 && messages() > before);
    expect(await why(id)).toBe(
      'Ann has not heard of it: the thread is closed, or went on meanwhile. Tell them yourself.',
    );
    vi.restoreAllMocks();
    await ben.threads.pull();
    await work.requests.follow();
    expect(messages()).toBe(before + 1);
    expect((await page(ann, id)).messages.map((m) => m.text)).not.toContain(URL7);
  }, 90_000);
});

describe('no pull request without its person (T22)', () => {
  it('not by an agent, a paired browser, a chat, or a run that is not theirs to propose', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    expect(OPS['research/pr']).toBe('never');
    expect(EXPOSED_ROUTES).toContain('research/pr');
    expect(offeredOps('full', true)).not.toContain('research/pr');
    expect(refusedRemotely('research/pr', {}, 'full', () => [])).toBe(
      'Only the person at this computer can do that.',
    );
    for (const agent of ['claude-code', 'codex', 'pi', ''])
      expect(await refusal(press(task, { agent }))).toBe('Only you open a pull request.');
    // Work that goes on, and work that passed nothing.
    work.store.update(task.id, { state: 'running' });
    expect(await refusal(press(task))).toContain('still works');
    work.store.update(task.id, {
      state: 'done',
      confirmation: { ...task.confirmation, effect: 2 },
    });
    expect(await refusal(press(task))).toContain('did not pass its check');
    work.store.update(task.id, { kept: 0 });
    expect(await refusal(press(task))).toContain('kept no change');
    expect(hub.calls()).toEqual([]);
  }, 90_000);

  it('ticked for one request, it opens by itself once the work passed, and Ben hears of it at once', async () => {
    const { id, task } = await worked(WORK, { pr: true });
    const seen = await inState(ann, id, 'proposed');
    expect(seen.messages.at(-1)!.text).toContain(URL7);
    expect(wentOut()).toEqual(['git push', 'gh pr']);
    expect(await runOf(task)).toMatchObject({ pull: { auto: true, url: URL7 } });
    const told = await until(() => events().find((e) => e.type === 'team.work'));
    expect(told).toMatchObject({
      thread: id,
      message: 'MyPi opened the pull request for Ann’s request, as you said.'.replace('’', "'"),
      detail: URL7,
    });
    expect(messageFor(told as never, {})!.body).toContain('MyPi opened the pull request');
  }, 90_000);

  it('the tick is for that one start: a tick made later opens nothing', async () => {
    const { work, id } = await worked();
    await inState(ann, id, 'checked');
    const { print } = (await work.plan(id)).plan!;
    await ben.route('/threads/plan/save', { id, print, pr: true });
    await work.requests.follow();
    await sleep(200);
    expect(hub.calls()).toEqual([]);
  }, 90_000);

  it.each([
    [
      'a second opinion that disagrees',
      {
        checker: 'pi',
        other: { verdict: 'fail', reasons: ['It renames nothing.'] },
        work: WORK.work,
      },
      'A second opinion says that it misses the goal.',
    ],
    [
      'a second opinion that could not run',
      { checker: 'pi', other: { verdict: 'maybe' }, work: WORK.work },
      'The second opinion could not read it.',
    ],
    [
      'a change with no test of the project’s own',
      { checker: 'off', other: {}, work: () => [DONE, submit('Name the field state')] },
      'The change brings no test of the project’s own.',
    ],
  ])(
    'ticked, and %s stops it',
    async (_what, { checker, other, work: agent }, why) => {
      const { work, id, task } = await worked(
        {
          work: agent!,
          other: (system) => (/second opinion/.test(system) ? JSON.stringify(other) : '{}'),
        },
        { pr: true },
        { checker: async () => checker },
      );
      await inState(ann, id, 'checked');
      const told = await until(() => events().find((e) => e.type === 'team.work'));
      expect(told).toMatchObject({ thread: id, detail: why });
      expect((await work.plan(id)).run!.pull).toMatchObject({
        problem: { text: `MyPi opened no pull request by itself. ${why}` },
      });
      await work.requests.follow();
      await sleep(150);
      expect(hub.calls()).toEqual([]);
      expect(events().filter((e) => e.type === 'team.work')).toHaveLength(1);
      // It is his to press all the same.
      expect(await press(task)).toMatchObject({ url: URL7 });
      await inState(ann, id, 'proposed');
    },
    90_000,
  );

  it('ticked, and Ann wrote more meanwhile: it is his to press', async () => {
    let wrote: Promise<unknown> | null = null;
    const { id } = await worked(
      {
        ...WORK,
        hold: async () => {
          wrote ??= until(async () => (await page(ann, world.last())).state === 'working').then(
            () => ann.route('/threads/reply', { id: world.last(), text: 'Wait, not like this.' }),
          );
          await wrote;
          await until(async () => (await page(ben, world.last())).messages.length > 1);
        },
      },
      { pr: true },
    );
    const told = await until(() => events().find((e) => e.type === 'team.work'));
    expect(told).toMatchObject({ thread: id, detail: 'Ann wrote more since you started it.' });
    expect(hub.calls()).toEqual([]);
  }, 90_000);

  it('ticked, and MyPi stopped before it opened: it does when it starts again, once', async () => {
    const before = await world.at(WORK);
    // It stops as the run ends: nothing follows the thread any more.
    const id = await request(ann, ASKED);
    const { plan } = await before.ready(id);
    await ben.route('/threads/plan/save', { id, print: plan!.print, pr: true });
    hub.set({ push: { code: 1, says: 'fatal: unable to access: timed out' } });
    await before.start(id, { unsandboxed: true });
    const task = await before.ended(id);
    await until(() => events().find((e) => e.type === 'team.work'));
    // As if it had not come to that.
    before.store.patchPull(task.id, { problem: null });
    hub.set({});
    await world.again();
    await inState(ann, id, 'proposed');
    expect(hub.pulls()).toHaveLength(1);
  }, 90_000);
});

describe('what goes out', () => {
  const STANDARD = 'STANDARDMARK: every change to an order has a test';
  const PAGE = `I own\n- The api, PAGEMARK\n\nMy standards\n- ${STANDARD}\n\nBring to me\n- PRICEMARK`;
  const CONDITION = 'Keep the old name working too, because CONDITIONMARK still reads it.';
  const NOTE = 'NOTEMARK: the orders route is sold to a customer in March.';
  const MARKS = ['STANDARDMARK', 'PAGEMARK', 'PRICEMARK', 'CONDITIONMARK', 'NOTEMARK', 'ASKERMARK'];

  it('holds no word of his condition, his page, a private note, Ann’s request, nor her name', async () => {
    await ben.route('/team/agent/page', { text: PAGE });
    world.acme.keepBack(ben, NOTE);
    let looked = false;
    // The agent says again all it was told, wherever it can: MyPi has to take it out.
    const told = (prompt: string) => MARKS.filter((word) => prompt.includes(word)).join(' and ');
    let all = '';
    const work = await world.at({
      look: () =>
        looked ? [] : ((looked = true), [{ name: 'note_search', arguments: { query: 'orders' } }]),
      work: (n, prompt) => {
        all += prompt;
        return [
          { name: 'memory_search', arguments: { query: 'orders route NOTEMARK' } },
          DONE,
          write(
            'test/state.test.js',
            `// Checks the name.\nrequire('../src/orders.js').field();\n`,
          ),
          submit(`Named it state. ${told(prompt)}`, {
            summary: `${CONDITION} ${STANDARD}`,
            cause: told(prompt),
            next_ideas: [`Ask about ${told(prompt)}`],
          }),
        ];
      },
      heard: (text) => void (all += text),
    });
    const id = await request(ann, `${ASKED} ASKERMARK needs it by Friday.`);
    const { plan } = await work.ready(id);
    await ben.route('/threads/plan/save', { id, print: plan!.print, condition: CONDITION });
    await work.start(id, { unsandboxed: true });
    const task = await work.ended(id);
    expect([task.error, task.state, task.kept]).toEqual([null, 'done', 1]);
    // The agent was told of the condition and the standards, so there was something to keep back.
    expect(all).toContain('CONDITIONMARK');
    expect(all).toContain('STANDARDMARK');
    for (const word of ['PAGEMARK', 'PRICEMARK', 'NOTEMARK', 'ASKERMARK'])
      expect(all, word).not.toContain(word);
    await press(task);
    await inState(ann, id, 'proposed');
    const out = {
      calls: JSON.stringify(hub.calls()),
      commits: git(origin, 'log', '-p', '--format=%H%n%an %ae%n%cn%n%B', task.branch!),
      branches: git(origin, 'for-each-ref', '--format=%(refname) %(contents)'),
      message: (await page(ann, id)).messages.at(-1)!.text,
    };
    expect(out.commits).toContain("exports.field = () => 'state'");
    for (const [where, text] of Object.entries(out)) {
      for (const word of MARKS) expect(text.includes(word), `${word} in ${where}`).toBe(false);
      expect(text, where).not.toMatch(/\bAnn\b/);
      // Nor her sentence, nor that there was a condition.
      expect(text, where).not.toContain('Please call the field');
      expect(text, where).not.toMatch(/condition|directions/i);
    }
    // The thread's id could lead someone back to her.
    expect(out.calls).not.toContain(id);
  }, 90_000);

  it('the title is the one he read in the plan: the goal’s first sentence, or his own', async () => {
    const goal =
      'The orders route names its field `state` in place of `status`. Every other field stays as it is, and so does the list of orders.';
    const work = await world.at({ ...WORK, plan: () => ({ ...planFor(world.last()), goal }) });
    const first = await request(ann, ASKED);
    const { plan } = await work.ready(first);
    let view = await work.plan(first);
    expect(plan!.title).toBe('');
    const TITLE = 'Title of the pull request: ';
    expect(planLines(view, await page(ben, first))).toContain(
      `  ${TITLE}The orders route names its field \`state\` in place of \`status\``,
    );
    const save = async (patch: Partial<PlanView>) =>
      (view = await ben.route<RequestView>('/threads/plan/save', {
        ...{ id: first, print: view.plan!.print },
        ...patch,
      }));
    // His own is another plan than the one he read, and is judged as each part of it is.
    const { print } = view.plan!;
    await save({ title: 'Ann wants `state`' });
    expect(view.plan!.print).not.toBe(print);
    expect(view.plan!.stops).toContain('Take Ann’s name out of the plan first.');
    await save({ title: ASKED });
    expect(view.plan!.stops).toContain('Say it in your own words first.');
    // The same as the goal's own is none of his own: it follows the goal.
    await save({ title: 'The orders route names its field `state` in place of `status`.' });
    expect([view.plan!.title, view.plan!.stops, view.plan!.print]).toEqual(['', null, print]);
    await save({ title: `  # Name the field \`state\`\n` });
    expect([view.plan!.title, view.plan!.stops]).toEqual(['Name the field `state`', null]);
    await work.start(first, { unsandboxed: true });
    const task = await work.ended(first);
    await inState(ann, first, 'checked');
    await press(task);
    expect(hub.pulls()[0]!.title).toBe('Name the field `state`');
  }, 90_000);

  it('a plan with Ann’s sentence or her name in it cannot start: others would read it', async () => {
    let goal = `Do it: ${ASKED}`;
    const work = await world.at(
      { plan: () => ({ ...planFor(world.last()), goal }) },
      { spawn: () => {} },
    );
    const ask = async () => {
      const id = await request(ann, ASKED);
      const { plan } = await work.ready(id);
      return { id, plan: plan! };
    };
    const first = await ask();
    expect(first.plan.stops).toMatch(/^Say it in your own words first\. .*Ann’s request/);
    expect(await refusal(work.start(first.id, { unsandboxed: true }))).toBe(first.plan.stops);
    goal = 'Ann gets the field `state` in the orders route.';
    const second = await ask();
    expect(second.plan.stops).toBe(
      'Take Ann’s name out of the plan first. The project’s people will read it.',
    );
    const saved = await ben.route<{ plan: PlanView }>('/threads/plan/save', {
      ...{ id: second.id, print: second.plan.print },
      goal: 'The orders route has the field `state`.',
    });
    expect(saved.plan.stops).toBeNull();
    // A name the project has is a word like any other.
    writeFileSync(join(origin, 'ANN.md'), 'Ann is the name of the test network.\n');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'a network');
    git(repo, 'fetch', '-q', 'origin');
    expect((await ask()).plan.stops).toBeNull();
  }, 60_000);

  it('goes into the project the work was done in, or nowhere', async () => {
    const { id, task } = await worked();
    await inState(ann, id, 'checked');
    git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
    git(repo, 'config', `url.${origin}.insteadOf`, 'https://github.com/acme/other.git');
    expect(await refusal(press(task))).toContain('The folder is no longer the project');
    expect(wentOut()).toEqual([]);
  }, 90_000);

  it('is not pushed where git here would push instead: another address than the project has', async () => {
    const { id, task } = await worked();
    await inState(ann, id, 'checked');
    const elsewhere = join(world.dir, 'elsewhere.git');
    git(world.dir, 'init', '-q', '--bare', elsewhere);
    const said =
      'git is set up here to push to another place than the project, so nothing was pushed. ' +
      'Look at `git remote -v` in the project. Its push address must be the project’s.';
    const why = async () => {
      expect(await refusal(press(task))).toBe(said.split(' Look at ')[0]);
      const { problem } = (await runOf(task)).pull!;
      expect(`${problem!.text} ${problem!.fix}`).toBe(said);
    };
    git(repo, 'config', 'remote.origin.pushurl', elsewhere);
    await why();
    // One right address beside it does not help: git pushes to both.
    git(repo, 'config', '--add', 'remote.origin.pushurl', 'https://github.com/acme/api.git');
    await why();
    git(repo, 'config', '--unset-all', 'remote.origin.pushurl');
    const url = git(repo, 'config', '--get', 'remote.origin.url');
    git(repo, 'config', `url.${elsewhere}.pushInsteadOf`, url);
    await why();
    expect(wentOut()).toEqual([]);
    expect(git(elsewhere, 'for-each-ref')).toBe('');
    git(repo, 'config', '--unset-all', `url.${elsewhere}.pushInsteadOf`);
    // The project by its other address is the project.
    git(repo, 'config', 'remote.origin.pushurl', 'git@github.com:acme/api.git');
    git(repo, 'config', '--add', `url.${origin}.insteadOf`, 'git@github.com:acme/api.git');
    expect(await press(task)).toMatchObject({ number: 7 });
    expect(git(origin, 'rev-parse', task.branch!)).toBe(task.bestCommit);
  }, 90_000);
});

describe('a Build run of his own', () => {
  const SPEC = `# Goal
The orders route names its field \`state\`.

# Acceptance
command: node -e "process.exit(require('./src/orders.js').field() === 'state' ? 0 : 1)"

# Scope
editable: src/**, test/**

# Budget
experiments: 1
`;
  const own = async (more: Record<string, unknown> = {}) => {
    const work = await world.at(WORK);
    const { task } = await ben.route<{ task: TaskView }>('/research/launch', {
      ...{ repo, name: 'state', text: SPEC, ...more },
    });
    const ended = await until(() => {
      const now = work.store.get(task.id)!;
      return ['done', 'failed'].includes(now.state) && now.pid === null && now;
    }, 60_000);
    expect([ended.error, ended.state, ended.kept]).toEqual([null, 'done', 1]);
    return ended;
  };

  it('is proposed by the same button, as `mypi research pr` does it, and says nothing of a teammate', async () => {
    const task = await own();
    expect(await press(task)).toEqual({ url: URL7, number: 7 });
    const [pull] = hub.pulls();
    expect(pull!.title).toBe('research: state');
    expect(pull!.body).toMatch(/^<!-- mypi-evidence v1 -->\n### MyPi evidence: /);
    expect(pull!.body).not.toContain('teammate');
    expect(git(origin, 'rev-parse', task.branch!)).toBe(task.bestCommit);
    expect(await runOf(task)).toMatchObject({ recall: 'team', pull: { url: URL7 } });
    // It is no request: no thread hears of it.
    expect(ben.threads.all()).toEqual([]);
  }, 60_000);

  it('a private one read all his notes, so its report goes only with a yes of its own', async () => {
    const task = await own({ private: true });
    expect((await runOf(task)).recall).toBe('private');
    expect(await refusal(press(task))).toBe(
      'This run may have read all your notes, and its report goes into the pull request.',
    );
    expect(hub.calls()).toEqual([]);
    expect(await press(task, { private: true })).toMatchObject({ number: 7 });
  }, 60_000);
});

describe('a request that is gone while its run works', () => {
  it('the run goes on, says so, and its pull request is still his to open; nobody else is told', async () => {
    let gone: Promise<unknown> | null = null;
    /** Ann deletes it as soon as she reads that the work goes on. */
    const removed = async () => {
      const thread = world.last();
      await until(async () => (await page(ann, thread)).state === 'working');
      await ann.route('/threads/delete', { id: thread });
      await until(() => !ben.threads.get(thread));
    };
    const { work, id, task } = await worked(
      { ...WORK, hold: async () => void (await (gone ??= removed())) },
      { pr: true },
    );
    expect(ben.threads.get(id)).toBeNull();
    const run = await runOf(task);
    expect(run).toMatchObject({ state: 'done', requestGone: true, request: id });
    await work.requests.follow();
    await sleep(200);
    // The tick was for the request, and there is none now.
    expect(hub.calls()).toEqual([]);
    const before = world.server.fake.seen.length;
    expect(await press(task)).toMatchObject({ url: URL7 });
    expect(hub.pulls()[0]!.body).toMatch(/^Asked for by a teammate through MyPi\./);
    await work.requests.follow();
    await sleep(200);
    const sent = world.server.fake.seen
      .slice(before)
      .filter(
        (call: { method: string; path: string }) =>
          call.path.startsWith('threads') && call.method !== 'GET',
      );
    expect(sent).toEqual([]);
  }, 90_000);
});
/** What Ben's service told, as his alerts hear it. */
const events = () => world.current().told;
