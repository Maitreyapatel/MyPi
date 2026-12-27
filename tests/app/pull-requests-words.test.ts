// 0.35 (STEP3 A9): what a pull request says of a request, and what it never says.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlanView, RequestView } from '@mypi/shared';
import { planLines } from '@mypi/team';
import {
  ASKED,
  DONE,
  inState,
  planFor,
  refusal,
  request,
  submit,
  write,
} from '../helpers/request-work.js';
import { git } from '../helpers/tmp.js';
import { page } from '../helpers/two-projects.js';
import {
  world,
  ann,
  ben,
  repo,
  origin,
  hub,
  WORK,
  worked,
  press,
  runOf,
  wentOut,
} from '../helpers/pull-requests.js';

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
