// A team's board (0.36, STEP4) where others come in: a goal that Ben offers, one that Ann is to look at, a run at work,
// what an agent proposed, a goal that MyPi found, and a heads-up. See board.test.ts for the rest of the buttons.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '@mypi/memory';
import { api } from '../helpers/backend.js';
import {
  ann,
  ben,
  byBen,
  chrome,
  env,
  goalIs,
  has,
  isAt,
  j,
  open,
  press,
  project,
  ready,
  repo,
  says,
  server,
  texts,
  type,
  until,
} from '../helpers/board-team.js';
import { service } from '../helpers/two-services.js';

/** Today lists something with this title; its buttons are under it. */
const need = (title: string) =>
  `[...document.querySelectorAll('main li.need')].find((li) => li.innerText.includes(${j(title)}))`;
const pressIn = async (title: string, words: string) => {
  const button = `[...(${need(title)}?.querySelectorAll('button') ?? [])].find((b) => b.innerText.trim() === ${j(words)} && !b.disabled)`;
  await chrome.waitFor(`!!${button}`);
  await chrome.evaluate(`${button}.click()`);
};
const db = <T>(run: (memory: ReturnType<typeof openDb>) => T) => {
  const memory = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
  try {
    return run(memory);
  } finally {
    memory.close();
  }
};

describe.skipIf(!ready)('a board with others on it', () => {
  it('Today says what is offered, what to look at, and what is done; each is done from there', async () => {
    await byBen.add('Say in the mail which order it is', { take: true });
    const offered = await goalIs('Say in the mail which order it is');
    await byBen.act(offered.id, { act: 'offer', to: ann.id });
    const look = await byBen.add('A page for an empty basket', {
      take: true,
      check: { kind: 'look', who: ann.id },
    });
    const mine = await byBen.add('Fewer mails about one order', { offer: ann.id });
    await open('#/', `!!${need('Ben offers you a goal: Say in the mail which order it is')}`);
    await chrome.waitFor(`!!${need('Look at it: A page for an empty basket')}`);
    expect(await texts('main li.need .tag')).toEqual(['Goal', 'Goal', 'Goal']);

    // "Not me" and "Take it" are asked first, and taking says what the computer then tells.
    await pressIn('Fewer mails', 'Not me');
    await chrome.waitFor(says('Pass on it?'));
    await pressIn('Fewer mails', 'Not me');
    await goalIs('Fewer mails about one order', (goal) => goal.offered === null);
    await pressIn('Say in the mail', 'Take it');
    await chrome.waitFor(says('Your computer then tells the board when this check passes'));
    await pressIn('Say in the mail', 'Take it');
    await goalIs('Say in the mail which order it is', (goal) => goal.owner === ann.id);
    await chrome.waitFor(`!${need('Say in the mail')}`);

    // "Not yet": it is asked again only once something happened to it.
    await pressIn('A page for an empty basket', 'Not yet');
    await pressIn('A page for an empty basket', 'Not yet');
    await goalIs('A page for an empty basket', (goal) => !!goal.failed);
    await chrome.waitFor(`!${need('A page for an empty basket')}`);
    await open(`#/board/${look.id}`, says('You are the one who looks at it.'));
    await press('Tell me when it is done');
    await chrome.waitFor(says('You hear when it is done'));
    await press('Looks good');
    await isAt('Checked');
    expect(await goalIs('A page for an empty basket')).toMatchObject({
      passed: { how: 'look', by: ann.id },
    });
    await byBen.act(look.id, { act: 'done' });
    // The page hears of it by itself, and so does Today.
    await isAt('Done');
    await open('#/', `!!${need('Done: A page for an empty basket')}`);
    await pressIn('Done: A page', 'Got it');
    await until('that Ann follows it no longer', () => {
      const goal = server.fake.goals.goals.get(look.id);
      return !!goal && !goal.follows.has(ann.id);
    });
    await chrome.waitFor(`!${need('Done: A page')}`);

    // Someone else's offer can be declined on its page too.
    await byBen.act(mine.id, { act: 'offer', to: ann.id });
    await open(`#/board/${mine.id}`, says('Ben offers you this goal.'));
    await press('Not me');
    await chrome.waitFor(`!(${says('Ben offers you this goal.')})`);
    expect(await goalIs('Fewer mails about one order')).toMatchObject({ offered: null });
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it("a teammate's run shows what it tried and takes a direction; one that has no goal is on the board too", async () => {
    const goal = await byBen.add('Retry failed uploads', { take: true });
    const uid = `${ben.id}:t_uploads`;
    const card = (more: object) => ({
      name: 'uploads',
      state: 'running',
      metric: 'failures',
      direction: 'minimize',
      baseline: 9,
      best: 4,
      experiments: 2,
      steer: true,
      recent: [
        { n: 1, status: 'kept', metric: 4, hypothesis: 'Wait longer between tries' },
        { n: 2, status: 'running', metric: null, hypothesis: 'Send the file in parts' },
      ],
      ...more,
    });
    const live = (run: string, more: object = {}) =>
      api(server.base, ben.token, 'PUT', 'live', { project, uid: run, card: card(more) });
    await live(uid);
    await live(`${ben.id}:t_old`, { name: 'faster deploys' });
    await byBen.told(goal.id, { run: { uid, attempt: 2, of: 10 } });
    await open('#/board', says('attempt 2 of 10'));
    // A run of a computer that knows no goals stands with those at work, once; the other has its card.
    await chrome.waitFor(says('faster deploys'));
    const runs = ['uploads', 'faster deploys', 'Retry failed uploads'];
    expect(
      (await texts('main .board-column.of-work strong')).filter((title) => runs.includes(title)),
    ).toEqual(['Retry failed uploads', 'faster deploys']);
    await open(`#/board/${goal.id}`, says('Send the file in parts'));
    // Reading a goal is news for every page. This one holds it against the board, and does not read it again.
    const asked = (route: string) =>
      `performance.getEntriesByType('resource').filter((r) => r.name.endsWith('/api/${route}')).length`;
    await chrome.waitFor(`${asked('goals/board')} > 0`);
    expect(await chrome.evaluate(asked('goals/get'))).toBe(1);
    expect(
      (await texts('main .board-ideas li')).map((line) => line.replace(/\s*\n\s*/g, ': ')),
    ).toEqual(['Send the file in parts: trying it now', 'Wait longer between tries: kept, 4']);
    await type('main .board-say input[type="text"]', 'Look at the queue first');
    await chrome.evaluate(
      `document.querySelector('main .board-say input[type="checkbox"]').click()`,
    );
    await press('Send');
    const said = await until('the direction', () =>
      [...server.fake.records.values()].find((r) => r.kind === 'comment'),
    );
    expect(said.data).toMatchObject({
      on: `run:${uid}`,
      text: 'Look at the queue first',
      direction: true,
    });
    await chrome.waitFor(`document.querySelector('main .board-say input').value === ''`);
    // The run without a goal takes one where it is listed, with the results of the team.
    await open('#/board/results', has('main .work-rows .board-say'));
    expect(await texts('main .work-rows strong')).toEqual(['faster deploys']);
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('a goal that an agent proposed is nobody’s until Ann puts it on the board, with her words', async () => {
    const here = db((memory) => {
      const row = memory.prepare('SELECT project FROM team_projects WHERE id = ?').get(project);
      const put = memory.prepare(
        'INSERT INTO goal_proposals(id, project, body, agent, at) VALUES (?, ?, ?, ?, ?)',
      );
      const of = String((row as { project: string }).project);
      const check = { kind: 'command', command: 'pnpm test database' };
      for (const [i, text] of ['Close the data base', 'Rename a file', 'Drop a table'].entries())
        put.run(`g_proposal000000000${i}`, of, j({ text, check, from: 'agent' }), 'codex', i + 1);
      return of;
    });
    expect(here).toMatch(/^git:/);
    await open('#/board', `document.querySelectorAll('main .board-proposal').length === 3`);
    expect(await chrome.evaluate(says('Codex proposes a goal for api. Only you see it.'))).toBe(
      true,
    );
    await type('main .board-proposal textarea', 'Close the database when a test ends');
    await press('Put it on the board', 'main .board-proposal');
    expect(await goalIs('Close the database when a test ends')).toMatchObject({
      from: 'agent',
      author: ann.id,
      owner: null,
    });
    await chrome.waitFor(`document.querySelectorAll('main .board-proposal').length === 2`);
    await press('No', 'main .board-proposal');
    await chrome.waitFor(`document.querySelectorAll('main .board-proposal').length === 1`);
    // The last one on Today, where its words can be changed too.
    await open('#/', `!!${need('Codex proposes a goal: Drop a table')}`);
    await pressIn('Drop a table', 'Put it on the board');
    await type('main .need-words', 'Drop the old table');
    await pressIn('Drop a table', 'Put it on the board');
    await goalIs('Drop the old table');
    await chrome.waitFor(`!${need('Drop a table')}`);
    expect(
      [...server.fake.goals.goals.values()].some((goal) => goal.text === 'Rename a file'),
    ).toBe(false);
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('a goal that MyPi found goes on the board, a quarter better, as it was measured', async () => {
    const found = (name: string, kind: 'optimize' | 'build', more: object) => ({
      name,
      kind,
      title: 'Make the tests faster',
      why: 'Your tests take about 4.21 s; faster tests mean faster work.',
      text: '# Goal\nFaster.\n\n# Metric\ncommand: npm test\nname: test seconds\n',
      files: [],
      value: 4.21,
      sd: 0.06,
      seconds: 4.3,
      runs: [4.15, 4.21, 4.27],
      unit: 's',
      direction: 'minimize',
      ...more,
    });
    await chrome.answer({
      'sessions/models': {
        models: [],
        default: null,
        agents: [
          { agent: 'claude-code', label: 'Claude Code', ready: true, models: [], default: null },
        ],
      },
      'research/goals': {
        repo,
        goals: [
          found('test-time', 'optimize', {}),
          found('tests-pass', 'build', {
            title: 'Make the tests pass',
            text: '# Goal\nThey pass.\n\n# Acceptance\ncommand: npm test\nparse: exit-code\n',
          }),
        ],
        dropped: [],
        problems: [],
        line: 'Found 2 goals in 48 s.',
        ms: 48_000,
      },
    });
    const at = (i: number) => `main .goal-card:nth-child(${i})`;
    await open(`#/start?repo=${encodeURIComponent(repo)}`, has(`${at(2)} .goal-board button`));
    await press('Put it on the board', at(1));
    expect(
      await chrome.evaluate<string>(`document.querySelector('${at(1)} .goal-board input').value`),
    ).toBe('3.2');
    await type(`${at(1)} .goal-board input`, '3');
    await press('Put it on the board', at(1));
    const made = await goalIs('Make the tests faster');
    expect(made).toMatchObject({
      from: 'mypi',
      owner: null,
      why: 'Your tests take about 4.21 s; faster tests mean faster work.',
      check: {
        kind: 'number',
        name: 'Time of the tests',
        unit: 's',
        direction: 'lower',
        target: 3,
        now: 4.21,
        noise: 0.06,
        key: 'test-time',
      },
    });
    await chrome.waitFor(has(`${at(1)} a[href="#/board/${made.id}"]`));
    await press('Put it on the board', at(2));
    await chrome.waitFor(has(`${at(2)} form`));
    await press('Put it on the board', at(2));
    expect((await goalIs('Make the tests pass')).check).toEqual({
      kind: 'command',
      command: 'npm test',
    });
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('a computer without a sandbox asks before a teammate’s command runs; the heads-up has a switch', async () => {
    const goal = await byBen.add('Prices with taxes');
    const page = await service<object>(env, '/goals/get', { id: goal.id });
    await chrome.answer({ 'goals/get': { ...page, bare: true }, 'goals/start': page });
    await open(`#/board/${goal.id}`, says('cannot isolate it'));
    const start = `[...document.querySelectorAll('main button')].find((b) => b.innerText === 'Take it and start')`;
    expect(await chrome.evaluate<boolean>(`${start}.disabled`)).toBe(true);
    await chrome.evaluate(`document.querySelector('main .notice .board-tick input').click()`);
    await chrome.waitFor(`!${start}.disabled`);
    await press('Take it and start');
    const begun = () => chrome.asked.find(({ route }) => route === 'goals/start');
    await until('the start', begun);
    expect(begun()!.body).toMatchObject({ id: goal.id, unsandboxed: true });

    // Hers now: she checks it herself, and what it printed stands under the answer.
    const own = { ...page, owner: ann.id, me: ann.id, column: 'work', can: ['done', 'free'] };
    const checked = { passed: false, commit: 'a1b2c3d4', left: true, printed: 'expected 21' };
    await chrome.answer({ 'goals/get': own, 'goals/check': { ...own, checked } });
    await open(`#/board/${goal.id}`, says('in a fresh copy of your last commit'));
    await press('Check it');
    await chrome.waitFor(says('It fails at a1b2c3d'));
    expect(await texts('main details pre')).toEqual(['']);
    await chrome.evaluate(`document.querySelector('main details summary').click()`);
    await chrome.waitFor(says('expected 21'));

    const one = { id: 'p_1', name: 'api', yes: false, others: null };
    await chrome.answer({
      'files/state': { open: true, from: null, here: null, projects: [one] },
      'files/yes': { ok: true },
    });
    await open('#/board', has('main .board-switches input'));
    await chrome.evaluate(`document.querySelector('main .board-switches input').click()`);
    const yes = () => chrome.asked.find(({ route }) => route === 'files/yes');
    await until('the yes', yes);
    expect(yes()!.body).toEqual({ project: 'p_1', on: true });
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('starting a run, the tick of its owner and a question about a file each ask the service for one thing', async () => {
    const goal = await byBen.add('Prices in every currency');
    await chrome.answer({ 'goals/start': { ok: true }, 'team/steer': { steer: true } });
    await open(`#/board/${goal.id}`, says('Let your MyPi try it'));
    await press('Take it and start');
    await until('the start', () => chrome.asked.find(({ route }) => route === 'goals/start'));
    // With the command that was on screen: another one would not run.
    const saw = (goal.check as { command: string }).command;
    expect(chrome.asked).toEqual([{ route: 'goals/start', body: { id: goal.id, saw } }]);

    // Her own run: the tick is hers, and no box to write to herself.
    const uid = `${ann.id}:t_prices`;
    await api(server.base, ann.token, 'PUT', 'live', {
      project,
      uid,
      card: { name: 'prices', state: 'running', metric: null, experiments: 0, steer: false },
    });
    await api(server.base, ann.token, 'POST', `goals/${goal.id}/act`, { act: 'take' });
    await api(server.base, ann.token, 'PUT', `goals/${goal.id}/told`, { run: { uid } });
    await chrome.waitFor(has('main .board-tick input'));
    expect(await chrome.evaluate(has('main .board-say'))).toBe(false);
    await chrome.evaluate(`document.querySelector('main .board-tick input').click()`);
    await until('the tick', () => chrome.asked.find(({ route }) => route === 'team/steer'));
    expect(chrome.asked.at(-1)).toEqual({
      route: 'team/steer',
      body: { task: 't_prices', on: true },
    });

    const up = { project, path: 'src/orders.ts', user: ben.id, name: 'Ben', ago: 1000, goal: null };
    const shown = await chrome.evaluate<object>(
      `fetch('/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        .then((r) => r.json())
        .then(({ csrf }) => fetch('/api/goals/board', { method: 'POST', headers: { 'content-type': 'application/json', 'x-mypi-csrf': csrf }, body: '{}' }))
        .then((r) => r.json())`,
    );
    await chrome.answer({
      'goals/board': { ...shown, headsUp: [up] },
      'threads/ask': { id: 'th_example0000000001', sent: true },
    });
    await open('#/board', says("Heads-up: your agent and Ben's are both changing src/orders.ts."));
    chrome.asked.length = 0;
    await press('Ask Ben');
    await press('Send');
    await chrome.waitFor(`location.hash === '#/threads/th_example0000000001'`);
    expect(chrome.asked.find(({ route }) => route === 'threads/ask')?.body).toMatchObject({
      person: ben.id,
      question: 'Are you done with src/orders.ts?',
      project: 'github.com/acme/api',
    });
  }, 45_000);
});
