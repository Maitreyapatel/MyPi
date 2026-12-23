// 0.35 (STEP3 A9): Ann, who does UI in acme/web, asks Ben to get something done in acme/api. His MyPi writes
// a plan; he reads it, changes it, and presses Start, or not. Nothing begins without him, the thread says
// where the work is, and what he told his own agents stays with him. What runs, and what never does, is in
// requests-hostile.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ASKED,
  annAndBen,
  CHECK,
  DONE,
  inState,
  planFor,
  refusal,
  request,
  runsOf,
  submit,
  workplace,
  write,
  type Workplace,
} from '../helpers/request-work.js';
import { loggedOp, offeredOps, OPS, refusal as refusedRemotely } from '@mypi/remote';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';
import { bwrapAvailable, runEvidence, TaskStore } from '@mypi/research';
import { sha256, type RequestView } from '@mypi/shared';
import { git } from '../helpers/tmp.js';
import { API, list, page, until, type Computer } from '../helpers/two-projects.js';

let world: Awaited<ReturnType<typeof annAndBen>>;
let ann: Computer;
let ben: Computer;
let repo: string;
let origin: string;
beforeEach(async () => {
  world = await annAndBen('mypi-requests-');
  ({ ann, ben, repo, origin } = world);
});
afterEach(() => world.close());
const runs = () => runsOf(ben);
/** All that is in these folders, as one text. */
const inFolder = (path: string): string =>
  existsSync(path)
    ? readdirSync(path, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
        .join('\n')
    : '';
const everything = ({ memory: { db } }: Computer) =>
  JSON.stringify(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '*_fts*'")
        .all() as { name: string }[]
    ).map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  );

it('a paired browser reads the plan, and does nothing with it; its log does not say that there is one', async () => {
  await world.at({}, { spawn: () => {} });
  const classes = Object.entries(OPS).filter(([op]) => /^threads\/(plan|start$|decline$)/.test(op));
  expect(Object.fromEntries(classes)).toEqual({
    'threads/plan': 'read',
    'threads/plan/make': 'never',
    'threads/plan/save': 'never',
    'threads/start': 'never',
    'threads/decline': 'never',
  });
  for (const [op, cls] of classes) {
    expect([ben.routes.has(`/${op}`), EXPOSED_ROUTES.includes(op)], op).toEqual([true, true]);
    expect(
      refusedRemotely(op, {}, 'full', () => []),
      op,
    ).toBe(cls === 'read' ? null : 'Only the person at this computer can do that.');
  }
  expect(offeredOps('full', true).filter((op) => /plan|start|decline/.test(op))).toEqual([
    'research/plan',
    'threads/plan',
  ]);
  expect(loggedOp('threads/plan')).toBe('threads');
});

describe('from a request to checked work', () => {
  it('a plan, Start, a run, and the thread says where it is on both computers', async () => {
    const { ready, start, ended, store, plan: read } = await world.at();
    const id = await request(ann, ASKED);
    await inState(ann, id, 'passed');
    const { plan, sandbox } = await ready(id);
    expect(plan).toMatchObject({
      goal: 'The orders route names its field `state` in place of `status`.',
      check: CHECK(id),
      test: { name: 'state.test.js' },
      files: ['src/**', 'test/**'],
      tests: 'npm test',
      condition: '',
      network: false,
      pr: false,
      project: { key: API, name: 'api' },
      base: { branch: 'main', commit: git(origin, 'rev-parse', 'main') },
      trial: { state: sandbox ? 'fails' : 'later' },
      stops: null,
      marks: [],
    });
    expect(await start(id, { unsandboxed: true })).toMatchObject({ started: true });
    expect((await inState(ann, id, 'working', 'checked')).words).toMatch(
      /is working on it|is done/,
    );
    const task = await ended(id);
    expect([task.error, task.state, task.kept]).toEqual([null, 'done', 1]);
    expect((await inState(ann, id, 'checked')).words).toBe(
      'The work is done. Ben looks at it now.',
    );
    expect(await read(id)).toMatchObject({
      run: { id: task.id, line: 'The check passed 3 of 3 times.', ended: true },
    });
    // The result is on a branch of its own, and holds the change alone.
    expect(git(repo, 'diff', '--name-only', task.baseCommit!, task.branch!)).toBe('src/orders.js');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(store.forRequest(id)!.id).toBe(task.id);
    // Under Runs it says for whom it is. Nothing of that is in what a team's card is made from.
    const { tasks } = await ben.route<{ tasks: Record<string, unknown>[] }>('/research/list');
    expect(tasks).toMatchObject([{ id: task.id, request: id, askedBy: 'Ann' }]);
    expect(
      JSON.stringify(
        world.server.fake.seen.filter((c: { path: string }) => c.path.startsWith('push')),
      ),
    ).not.toMatch(/askedBy|"request"|Ann\b/);
  }, 90_000);

  it('nobody knows the folder of its test before: each plan has another', async () => {
    const { ready, plan } = await world.at({}, { spawn: () => {} });
    const folder = (view: RequestView) =>
      /\.mypi\/research\/(request-[0-9a-f]{10})\/state\.test\.js$/.exec(view.plan!.check)?.[1];
    const id = await request(ann, ASKED);
    const first = folder(await ready(id));
    expect(first).toBeTruthy();
    // It says nothing of the thread, whose id the asker chose.
    expect(first).not.toContain(sha256(id).slice(0, 6));
    await ben.route('/threads/plan/make', { id });
    await until(async () => {
      const view = await plan(id);
      return view.state === 'ready' && folder(view) !== first;
    });
    const second = folder(await ready(id));
    expect(second).toBeTruthy();
    // It stays with the plan, also when he changes that.
    const now = (await plan(id)).plan!;
    await ben.route('/threads/plan/save', { id, print: now.print, goal: 'Name it state.' });
    expect(folder(await plan(id))).toBe(second);
  }, 60_000);

  it('starts from the remote’s newest code, whatever is checked out or not pushed here', async () => {
    writeFileSync(join(repo, 'src/orders.js'), "exports.field = () => 'MOONDRIFT';\n");
    git(repo, 'checkout', '-q', '-b', 'mine');
    git(repo, 'commit', '-q', '-am', 'MOONDRIFT, not pushed');
    writeFileSync(join(repo, 'src/orders.js'), 'BROKEN(');
    const { ready, start, ended } = await world.at();
    const id = await request(ann, ASKED);
    const { plan } = await ready(id);
    expect(plan!.base!.commit).toBe(git(origin, 'rev-parse', 'main'));
    // Someone pushes before he presses Start.
    writeFileSync(join(origin, 'NEWER.md'), '');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'newer');
    await start(id, { unsandboxed: true });
    const task = await ended(id);
    expect([task.state, task.baseCommit]).toEqual(['done', git(origin, 'rev-parse', 'main')]);
    expect(git(repo, 'log', '-p', '--format=%B', task.branch!)).not.toContain('MOONDRIFT');
    expect(readFileSync(join(repo, 'src/orders.js'), 'utf8')).toBe('BROKEN(');
    expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('mine');
  }, 90_000);

  it('a remote that does not answer: it says so, and offers the last code it has, by its date', async () => {
    const { ready, start, ended } = await world.at();
    const id = await request(ann, ASKED);
    await ready(id);
    const known = git(repo, 'rev-parse', 'refs/remotes/origin/main');
    git(repo, 'config', '--unset', `url.${origin}.insteadOf`);
    git(repo, 'remote', 'set-url', 'origin', join(world.dir, 'nowhere'));
    git(repo, 'config', `url.${join(world.dir, 'nowhere')}.insteadOf`, `https://${API}.git`);
    git(repo, 'remote', 'set-url', 'origin', `https://${API}.git`);
    const answer = await start(id, { unsandboxed: true });
    expect(answer).toEqual({
      started: false,
      offer: {
        branch: 'main',
        commit: known,
        at: Number(git(repo, 'log', '-1', '--format=%ct', known)) * 1000,
        why: 'The project’s remote could not be reached.',
      },
    });
    expect([runs(), (await page(ben, id)).state]).toEqual([0, 'passed']);
    // Another commit than the one he was offered is offered again, not taken.
    expect(await start(id, { unsandboxed: true, base: 'f'.repeat(40) })).toMatchObject({
      started: false,
    });
    expect(await start(id, { unsandboxed: true, base: known })).toMatchObject({ started: true });
    expect((await ended(id)).baseCommit).toBe(known);
  }, 90_000);
});

describe('nothing starts without Ben (T22)', () => {
  let work1: Workplace;
  let id: string;
  beforeEach(async () => {
    work1 = await world.at({}, { spawn: () => {} });
    id = await request(ann, ASKED);
    await work1.ready(id);
  });
  const start = (body: Record<string, unknown>) =>
    ben.route('/threads/start', { id, unsandboxed: true, ...body });
  const print = async () => (await work1.plan(id)).plan!.print;
  const nothing = async () => {
    await sleep(150);
    expect(runs()).toBe(0);
    expect((await inState(ann, id, 'passed', 'waiting', 'declined', 'closed')).state).not.toBe(
      'working',
    );
  };

  it('not by an agent, which may not even read that there is a plan', async () => {
    for (const route of ['plan', 'plan/make', 'plan/save', 'start', 'decline'])
      expect(
        await refusal(
          ben.route(`/threads/${route}`, { id, agent: 'claude-code', print: await print() }),
        ),
        route,
      ).toContain('Only you');
    const read = await ben.route('/threads/read', { id, agent: 'claude-code' });
    expect(JSON.stringify([read, (await list(ben)).map(({ draft: _d, ...t }) => t)])).not.toMatch(
      /plan|names its field/i,
    );
    await nothing();
  });

  it('not without the print of the plan he read, nor with that of one that changed since', async () => {
    for (const body of [{}, { print: '' }, { print: 'x' }, { print: null }])
      expect(await refusal(start(body))).toBe(
        'The plan changed since you read it, so nothing started.',
      );
    const before = await print();
    for (const change of [
      { condition: 'Keep the old name too.' },
      { network: true },
      { pr: true },
      { goal: 'Something else.' },
      { files: ['src/orders.js'] },
      { tests: '' },
    ]) {
      const read = await print();
      await ben.route('/threads/plan/save', { id, print: read, ...change });
      expect(await refusal(start({ print: read })), JSON.stringify(change)).toContain(
        'changed since',
      );
    }
    // Who changes it must have read it as it is.
    expect(
      await refusal(ben.route('/threads/plan/save', { id, print: before, goal: 'x' })),
    ).toContain('changed since');
    // His own standards go with it: with others it is another plan.
    const now = await print();
    await ben.route('/team/agent/page', { text: 'My standards\n- No new package' });
    expect(await refusal(start({ print: now }))).toContain('changed since');
    await nothing();
  });

  it('not when Ann wrote on, took it to an end, or he turned it off', async () => {
    const read = await print();
    await ann.route('/threads/reply', { id, text: 'And the invoices too.' });
    await until(async () => (await page(ben, id)).messages.length === 2);
    expect(await refusal(start({ print: read }))).toMatch(/does not wait|no plan|changed since/);
    await until(async () => (await work1.plan(id)).state === 'ready');
    // Her words are in the print though the plan may read the same.
    expect(await print()).not.toBe(read);
    expect(await refusal(start({ print: read }))).toContain('changed since');
    await ben.route('/team/agent/use', { project: 'api', use: 'never' });
    expect(await work1.plan(id)).toMatchObject({ plan: null, state: 'none' });
    expect(await refusal(start({ print: read }))).toBe('There is no plan to start.');
    await ben.route('/team/agent/use', { project: 'api', use: 'people' });
    await world.acme.on(ben, { work: false });
    expect(await refusal(start({ print: await print().catch(() => 'x') }))).toContain(
      'does not take on work',
    );
    await world.acme.on(ben, { work: true });
    await ann.route('/threads/state', { id, state: 'closed' });
    await until(async () => (await page(ben, id)).state === 'closed');
    expect(await refusal(start({ print: read }))).toContain('does not wait for you');
    expect(ben.memory.db.prepare('SELECT * FROM thread_drafts').all()).toEqual([]);
    await nothing();
  });

  it('not when what he read changes while it is being started', async () => {
    const read = await print();
    // The check takes a moment: meanwhile Ann writes on, on her own computer.
    const starting = refusal(start({ print: read }));
    await until(async () => (await work1.plan(id)).state === 'starting');
    expect(await refusal(start({ print: read }))).toContain('being started already');
    await ann.route('/threads/reply', { id, text: 'Wait, I mean the invoices.' });
    expect(await starting).toMatch(/changed since|moved on/);
    await nothing();
  });

  it('not after MyPi starts again: a Start that was broken off is undone, on both sides', async () => {
    const read = await print();
    // It stopped after the server took the thread, and before there was a run.
    ben.memory.db.prepare("UPDATE thread_drafts SET state = 'starting'").run();
    await ben.threads.moveNow(ben.threads.get(id)!, 'working');
    work1 = await world.again({ spawn: () => {} });
    expect((await inState(ann, id, 'failed')).state).toBe('failed');
    await until(async () => (await work1.plan(id)).state === 'ready');
    expect(runs()).toBe(0);
    // It stopped before the server heard of it: the request waits for him as before.
    const other = await request(ann, ASKED);
    await work1.ready(other);
    ben.memory.db
      .prepare("UPDATE thread_drafts SET state = 'starting' WHERE thread = ?")
      .run(other);
    work1 = await world.again({ spawn: () => {} });
    await until(async () => (await work1.plan(other)).state === 'ready');
    expect([(await page(ben, other)).state, runs()]).toEqual(['passed', 0]);
    // He presses Start again, and it is one run.
    expect((await work1.plan(id)).plan!.print).toBe(read);
    await start({ print: read });
    expect(runs()).toBe(1);
  }, 60_000);

  it('twice at once is once, and no other computer of his starts it as well', async () => {
    const read = await print();
    const both = await Promise.all([
      refusal(start({ print: read })),
      refusal(start({ print: read })),
    ]);
    expect(both.filter((said) => said.startsWith('it was taken'))).toHaveLength(1);
    expect(runs()).toBe(1);
    expect(await refusal(start({ print: read }))).toContain('goes on already');

    const other = await request(ann, ASKED);
    const plan = await work1.ready(other);
    // Another computer of his was faster, and this one has not heard of it yet.
    const thread = [...world.server.fake.threads.threads.values()].find((t) => t.id === other)!;
    const pull = vi
      .spyOn(ben.threads, 'read')
      .mockImplementation(async () => ben.threads.get(other));
    Object.assign(thread, { state: 'working' });
    expect(await refusal(start({ id: other, print: plan.plan!.print }))).toBe(
      'The request moved on meanwhile, so nothing started.',
    );
    pull.mockRestore();
    expect(runs()).toBe(1);
  }, 60_000);

  it('not while the server cannot be asked: another computer of his may be at it', async () => {
    const read = await print();
    const api = ben.sync.api!;
    const post = vi.spyOn(api, 'post').mockRejectedValue(Object.assign(new Error('gone')));
    expect(await refusal(start({ print: read }))).toBe(
      'Your server cannot be reached now, so nothing started.',
    );
    post.mockRestore();
    await until(async () => (await work1.plan(id)).state === 'ready');
    await nothing();
  });

  it('a run for her goes on only from her request, never from a page, a tool or a command of runs', async () => {
    await start({ print: await print() });
    const task = work1.store.forRequest(id)!;
    work1.store.update(task.id, { state: 'failed', error: 'x', ended: Date.now() });
    expect(await refusal(ben.route('/research/resume', { task: task.id }))).toContain(
      'it starts from their request',
    );
    await inState(ann, id, 'failed');
    // From there he may try once more, and reads the plan before.
    expect(await start({ print: await print() })).toMatchObject({ started: true });
    expect(runs()).toBe(2);
  });
});

describe('what stays with Ben', () => {
  const STANDARD = 'STANDARDMARK: every change to an order has a test';
  const PAGE = `I own\n- The api, PAGEMARK\n\nMy standards\n- ${STANDARD}\n\nBring to me\n- PRICEMARK`;
  const CONDITION = 'Keep the old name working too, because CONDITIONMARK still reads it.';
  const NOTE = 'NOTEMARK: the orders route is sold to a customer in March.';
  const WHY = 'NOTEMARK says the orders route is sold, so do it soon.';
  const his = () =>
    new Set(
      [...world.server.fake.projects.values()].filter((p) => p.remote === 'me:').map((p) => p.id),
    );
  /** Where someone else could read of the work, now or later. */
  const outside = async (task: { id: string; branch: string | null; name: string }) => ({
    commits: git(repo, 'log', '-p', '--format=%an %s%n%b', task.branch!),
    report: (await ben.route<{ text: string }>('/research/report', { task: task.id })).text,
    results: readFileSync(
      join(world.ben.root, 'service/state/research', task.id, 'results.tsv'),
      'utf8',
    ),
    // His page and his private notes go to his own computers, through a project that is his alone.
    server: JSON.stringify([
      world.server.fake.seen.map((call: { body: { ops?: { project: string }[] } }) => ({
        ...call,
        body: { ...call.body, ops: call.body.ops?.filter((op) => !his().has(op.project)) },
      })),
      [...world.server.fake.threads.threads.values()],
      [...world.server.fake.records.values()].filter((r) => !his().has(r.project)),
    ]),
    ann: everything(ann),
    notes: JSON.stringify(
      ben.memory.db
        .prepare("SELECT text FROM items WHERE source LIKE 'research:%' OR share = 'shared'")
        .all(),
    ),
    tried: JSON.stringify(ben.memory.db.prepare('SELECT * FROM tried').all()),
    evidence: JSON.stringify(
      await runEvidence(
        {
          db: ben.memory.db,
          store: new TaskStore(ben.memory.db),
          client: '0.35.0',
          detect: async () => null,
        },
        task.id,
      ),
    ),
    logs: [...ben.logged, ...ann.logged].join('\n'),
  });
  const MARKS = ['CONDITIONMARK', 'STANDARDMARK', 'NOTEMARK', 'PAGEMARK', 'PRICEMARK'];

  it('his condition, his standards and a private note reach nobody, also when an agent says them again', async () => {
    await ben.route('/team/agent/page', { text: PAGE });
    world.acme.keepBack(ben, NOTE);
    const prompts: string[] = [];
    const search = { name: 'note_search', arguments: { query: 'orders route' } };
    let looked = false;
    const { ready, plan, start, ended } = await world.at({
      // The note informs the plan he reads.
      look: () => (looked ? [] : ((looked = true), [search])),
      plan: () => ({ ...planFor(world.last()), why: WHY, unsure: WHY }),
      work: (n, prompt) => {
        prompts.push(prompt);
        const told = /# Owner directions[^\n]*\n([\s\S]*?)\n\n/.exec(prompt)?.[1] ?? '';
        // First it copies them into the code. Then it does the work, and tells of them in all it says.
        return n === 1
          ? [
              write(
                'src/orders.js',
                `// ${told.replace(/\n/g, ' ')}\nexports.field = () => 'state';\n`,
              ),
              submit('Name the field state'),
            ]
          : [
              DONE,
              submit(`Named it state. ${told}`, {
                summary: told,
                cause: 'CONDITIONMARK reads it',
                next_ideas: ['Ask CONDITIONMARK', 'Name the others too'],
              }),
            ];
      },
    });
    const id = await request(ann, ASKED);
    const view = await ready(id);
    expect(view.plan).toMatchObject({ why: WHY, marks: [], stops: null });
    expect(view.plan!.used).toMatchObject([{ private: true, text: NOTE }]);
    expect(view.standards).toEqual([STANDARD]);
    await ben.route('/threads/plan/save', { id, print: view.plan!.print, condition: CONDITION });
    expect((await plan(id)).plan!.condition).toBe(CONDITION);
    await start(id, { unsandboxed: true });
    const task = await ended(id);
    // The agents read what he asked and his standards, and nothing else of his page or his notes.
    for (const prompt of prompts) {
      expect(prompt).toContain(
        `# Owner directions (these override everything below)\n- ${CONDITION}`,
      );
      expect(prompt).toContain(`- ${STANDARD}`);
      for (const word of ['NOTEMARK', 'PAGEMARK', 'PRICEMARK', 'Ann'])
        expect(prompt).not.toContain(word);
    }
    const attempts = new TaskStore(ben.memory.db).experiments(task.id);
    expect(attempts.map((e) => [e.status, e.hypothesis, e.note])).toEqual([
      ['rejected', 'Name the field state', 'the change held text that is not for the project'],
      ['kept', 'A change for the goal.', 'acceptance passes'],
    ]);
    expect([task.state, task.kept]).toEqual(['done', 1]);
    await inState(ann, id, 'checked');
    await ben.sync.sync();
    for (const [where, text] of Object.entries(await outside(task)))
      for (const word of MARKS) expect(text.includes(word), `${word} in ${where}`).toBe(false);
    // They are on his computer alone: with the plan, and with the run for its agents.
    expect(everything(ben)).toContain('CONDITIONMARK');
    expect(inFolder(join(ben.root, 'service/state/research', task.id))).toContain('CONDITIONMARK');
  }, 90_000);

  it('Ann’s own words are in the thread alone: the project’s people read the plan’s words', async () => {
    const { ready, start, ended } = await world.at();
    const id = await request(ann, `${ASKED} ASKERMARK needs it by Friday.`);
    await ready(id);
    await start(id, { unsandboxed: true });
    const task = await ended(id);
    await inState(ann, id, 'checked');
    await ben.sync.sync();
    const { ann: _ann, server: _server, ...told } = await outside(task);
    const records = JSON.stringify([...world.server.fake.records.values()]);
    for (const [where, text] of Object.entries({ ...told, records }))
      expect(text.includes('ASKERMARK'), where).toBe(false);
    for (const text of [task.name, task.branch!, task.goal])
      expect(text).not.toMatch(/Ann|ASKERMARK/);
  }, 90_000);

  it('a part of the plan with the words of a private note is marked, and goes only with his yes', async () => {
    world.acme.keepBack(ben, NOTE);
    let looked = false;
    const { ready, start } = await world.at(
      {
        look: () =>
          looked
            ? []
            : ((looked = true), [{ name: 'note_search', arguments: { query: 'orders route' } }]),
        plan: () => ({
          ...planFor(world.last()),
          goal: 'Name the field state in the orders route before it is sold in March.',
        }),
      },
      { spawn: () => {} },
    );
    const id = await request(ann, ASKED);
    const { plan } = await ready(id);
    // "orders", "route" and "field" are Ann's own, or the project's: only the note has "sold".
    expect(plan!.marks).toMatchObject([{ part: 'goal', source: { text: NOTE, private: true } }]);
    expect(await refusal(start(id, { unsandboxed: true }))).toContain('words of a private note');
    expect(runs()).toBe(0);
    const { print } = plan!;
    const goal = 'Name the field state in the orders route.';
    const changed = await ben.route<{ plan: { marks: unknown[] } }>('/threads/plan/save', {
      id,
      print,
      goal,
    });
    expect(changed.plan.marks).toEqual([]);
    await ben.route('/threads/plan/save', {
      id,
      print: (await world.view(id)).print,
      goal: plan!.goal,
    });
    expect(await start(id, { unsandboxed: true, private: true })).toMatchObject({ started: true });
  });

  it('says when the goal repeats a sentence of the request', async () => {
    const { ready } = await world.at({
      plan: () => ({ ...planFor(world.last()), goal: `Do it: ${ASKED}` }),
    });
    expect((await ready(await request(ann, ASKED))).plan!.repeatsRequest).toBe(true);
    const { plan } = await ready(await request(ann, 'Another name for the field, please: state.'));
    expect(plan!.repeatsRequest).toBe(false);
  });

  it('what the run may recall: the notes the team has and its handbook, never one of his own', async () => {
    const shared = await world.acme.share(ben, 'The orders route answers within 200 ms.');
    world.acme.keepBack(ben, 'The orders route was my mistake. NOTEMARK');
    ben.memory.remember('I like the orders route short. PAGEMARK', { cwd: repo, kind: 'profile' });
    // Within its ten minutes: it may still be kept.
    ben.memory.updateSettings({ teamPublishDelay: 600 } as never);
    ben.memory.remember('The orders route is not shared yet. CONDITIONMARK', {
      cwd: repo,
      kind: 'project',
    });
    const prompts: string[] = [];
    const seen: string[] = [];
    const { ready, start, ended, store } = await world.at({
      work: (_n, prompt) => {
        prompts.push(prompt);
        return [
          { name: 'memory_search', arguments: { query: 'orders route' } },
          DONE,
          submit('Done'),
        ];
      },
      heard: (text) => void seen.push(text),
    });
    const id = await request(ann, ASKED);
    await ready(id);
    await start(id, { unsandboxed: true });
    const task = await ended(id);
    expect(task.state).toBe('done');
    const recalled = `[m:${shared}] fact`;
    expect(prompts[0]).toContain(recalled);
    expect(seen.join('\n')).toContain(recalled);
    for (const text of [...prompts, ...seen])
      for (const word of ['NOTEMARK', 'PAGEMARK', 'CONDITIONMARK'])
        expect(text).not.toContain(word);
    // A private run of his own recalls all of them (run-reads.test.ts).
    store.update(task.id, { state: 'done' });
    ben.memory.db
      .prepare("UPDATE tasks SET request = NULL, private = 1, reads = 'all' WHERE id = ?")
      .run(task.id);
    const { items } = await ben.route<{ items: { text: string }[] }>('/memory/search', {
      query: 'orders route',
      cwd: repo,
      session: `research:${task.id}`,
    });
    expect(items.map((item) => item.text).join()).toMatch(/NOTEMARK/);
    expect(items.map((item) => item.text).join()).toMatch(/PAGEMARK/);
  }, 90_000);
});

describe('the thread follows the run', () => {
  const one = async (patch: Parameters<typeof world.at>[0] = {}) => {
    const parts = await world.at(patch);
    const id = await request(ann, ASKED);
    await parts.ready(id);
    await parts.start(id, { unsandboxed: true });
    return { ...parts, id };
  };

  it('no attempt passes the check: it failed, in one line, with nothing of why for Ann', async () => {
    const { id, ended, plan } = await one({
      work: (n) => [
        write('src/orders.js', `exports.field = () => 'no${n}';\n`),
        submit(`Try ${n}`),
      ],
    });
    const task = await ended(id);
    expect([task.state, task.kept, task.experiments]).toEqual(['done', 0, 3]);
    const thread = await inState(ann, id, 'failed');
    expect(thread.words).toBe('The work did not pass its check.');
    expect(thread.messages).toHaveLength(1);
    expect((await plan(id)).run!.line).toBe('None of 3 attempts passed the check.');
    // He adds what he likes. The plan is still there for another try.
    await ben.route('/threads/reply', { id, text: 'I will look at it myself.' });
    await until(async () => (await page(ann, id)).messages.length === 2);
    expect(await plan(id)).toMatchObject({ state: 'ready', run: { ended: true } });
  }, 90_000);

  it('he stops the run: that is "not now"', async () => {
    let go!: () => void;
    const hold = new Promise<void>((resolve) => (go = resolve));
    const { id, ended, store } = await one({
      hold: () => hold,
    });
    await until(() => store.forRequest(id)!.state === 'running');
    expect(await refusal(ben.route('/threads/decline', { id }))).toContain('goes on already');
    // Nor by the way a paired browser has: Ann would read "not now" while the work goes on.
    const other = ben.route('/threads/state', { id, state: 'declined' });
    expect(await refusal(other)).toContain('goes on already');
    expect((await page(ann, id)).state).toBe('working');
    await ben.route('/research/stop', { task: store.forRequest(id)!.id });
    go();
    expect((await ended(id)).state).toBe('stopped');
    expect((await inState(ann, id, 'declined')).words).toBe('Ben said: not now.');
  }, 90_000);

  it('MyPi starts again while it works, or after it ended unseen: the thread and the run agree', async () => {
    const parts = await world.at({}, { spawn: () => {} });
    const states = [
      [{ state: 'running' }, 'working'],
      [{ state: 'paused' }, 'working'],
      [
        { state: 'done', kept: 1, confirmation: { effect: 3, verdict: 'confirmed', line: 'x' } },
        'checked',
      ],
      [{ state: 'done', kept: 1, confirmation: { effect: 2, line: 'x' } }, 'failed'],
      [{ state: 'done', kept: 1, confirmation: null }, 'failed'],
      [{ state: 'done', kept: 0 }, 'failed'],
      [{ state: 'failed', error: 'No model' }, 'failed'],
      [{ state: 'stopped' }, 'declined'],
    ] as const;
    const ids: string[] = [];
    for (const [patch] of states) {
      const id = await request(ann, ASKED);
      await parts.ready(id);
      await parts.start(id, { unsandboxed: true });
      ids.push(id);
      void patch;
    }
    const { store } = parts;
    await parts.close(true);
    // Its runs went on without it, as they do.
    states.forEach(([patch], i) => store.update(store.forRequest(ids[i]!)!.id, patch));
    await world.again({ spawn: () => {} });
    for (const [i, [patch, state]] of states.entries())
      expect((await inState(ann, ids[i]!, state)).state, JSON.stringify(patch)).toBe(state);
    expect(runs()).toBe(states.length);
  }, 120_000);

  it('the plan says who gives a second opinion, before Start: somebody, or nobody here', async () => {
    let by = 'off';
    const { ready, plan } = await world.at({}, { checker: async () => by });
    const id = await request(ann, ASKED);
    expect((await ready(id)).opinion).toBeNull();
    by = 'codex/default';
    const { now } = Date;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 61_000);
    expect((await plan(id)).opinion).toBe('Codex');
    clock.mockRestore();
  });

  it('a second opinion that disagrees is told to Ben, and the check stays the check', async () => {
    const { id, ended, plan } = await one({});
    const task = await ended(id);
    const store = new TaskStore(ben.memory.db);
    store.addOpinion(task.id, {
      at: 1,
      experiment: 1,
      commit: null,
      verdict: 'fail',
      reasons: ['It leaves the list as it was.'],
      model: null,
    });
    expect((await plan(id)).run!.line).toBe(
      'The check passed 3 of 3 times. A second opinion says it misses the goal: It leaves the list as it was.',
    );
  }, 90_000);
});

describe('when there is no plan', () => {
  it('no folder of the project here: he hears of the request, and why; another computer may take it', async () => {
    // His second computer has the folder. The first leaves the request to it for a moment.
    const token = world.server.fake.addComputer(ben.id);
    const desk = await world.acme.computer('desk', token);
    await desk.sync.sync();
    await world.at({}, { folder: null, leaveMs: 1500 });
    const second = await workplace(desk, repo, world.script(), { leaveMs: 1500 });
    try {
      const id = await request(ann, ASKED, { project: API }).catch(() => request(ann, ASKED));
      const view = await second.ready(id);
      expect(view.plan!.project.key).toBe(API);
      await until(async () => (await page(ben, id)).state === 'passed');
      expect(await world.current().plan(id)).toMatchObject({
        state: 'none',
        why: 'There is no plan for this on this computer.',
        projects: [],
      });
    } finally {
      await second.close();
    }
    // Nobody else takes the next one: it reaches him all the same.
    const id = await request(ann, ASKED);
    await inState(ann, id, 'passed');
    const why = await until(async () => {
      const view = await world.current().plan(id);
      return view.state === 'none' && view.why?.startsWith('No folder') && view.why;
    });
    expect(why).toContain('No folder of the project it is about is on this computer.');
    expect((await list(ben, { needs: true })).map((t) => t.id)).toContain(id);
  }, 60_000);

  it('he may not look in his code, no model, past the day: why is said, and he can write one himself', async () => {
    const { plan } = await world.at({}, { spawn: () => {} });
    const why = async (id: string) =>
      until(async () => {
        const view = await plan(id).catch(() => null);
        const said = view?.state === 'none' && view.why;
        return said && !said.includes('has not looked at it yet') && said;
      });
    await world.acme.on(ben, { code: false });
    expect(await why(await request(ann, ASKED))).toContain('may not look in your code');
    await world.acme.on(ben, { code: true });
    ben.memory.db.exec(
      "INSERT OR REPLACE INTO budget(day, purpose, calls) VALUES (date('now'), 'draft', 30)",
    );
    const id = await request(ann, ASKED);
    expect(await why(id)).toContain('wrote its drafts for today');
    const { goal, files } = planFor(id);
    const saved = await ben.route<Awaited<ReturnType<typeof plan>>>('/threads/plan/save', {
      id,
      project: API,
      goal,
      files,
      check: `node -e "if (require('./src/orders.js').field() !== 'state') process.exit(1)"`,
    });
    expect(saved).toMatchObject({ state: 'ready', plan: { stops: null, marks: [], why: '' } });
    ben.memory.db.exec("DELETE FROM budget WHERE purpose LIKE 'draft%'");
    // Or he has one made after all.
    await ben.route('/threads/plan/make', { id });
    await until(async () => (await plan(id)).plan?.why === 'The field is set in one place.');
  }, 60_000);
});

it('"Not now", with why: Ann reads both, and the plan can still be started', async () => {
  const { ready, start } = await world.at({}, { spawn: () => {} });
  const id = await request(ann, ASKED);
  await ready(id);
  await ben.route('/threads/decline', { id, why: 'After the release, please.' });
  const thread = await inState(ann, id, 'declined');
  await until(async () => (await page(ann, id)).messages.length === 2);
  expect(thread.words).toBe('Ben said: not now.');
  expect((await page(ann, id)).messages[1]).toMatchObject({
    by: 'Ben',
    text: 'After the release, please.',
  });
  expect((await page(ann, id)).state).toBe('declined');
  expect(await start(id, { unsandboxed: true })).toMatchObject({ started: true });
  await inState(ann, id, 'working');
}, 60_000);

it('his words in place of work answer it, and the plan goes', async () => {
  const { ready, plan } = await world.at({}, { spawn: () => {} });
  const id = await request(ann, ASKED);
  await ready(id);
  await ben.route('/threads/send', { id, text: 'It is called state since yesterday.' });
  await inState(ann, id, 'answered');
  expect(await plan(id)).toMatchObject({ state: 'none', plan: null });
  expect(ben.memory.db.prepare('SELECT * FROM thread_drafts').all()).toEqual([]);
  expect(await refusal(ben.route('/threads/start', { id }))).toContain('does not wait for you');
});

// A Mac has no sandbox, so nothing is tried there before his yes: her side stays the same with both.
const SEEN =
  'Ann, the server and the logs see the same, whether there is a plan, none, or one that failed';
it.skipIf(!bwrapAvailable())(`${SEEN}, in a sandbox`, () => sameOutside(true), 60_000);
it(`${SEEN}, without a sandbox`, () => sameOutside(false), 60_000);
async function sameOutside(sandboxed: boolean) {
  /** Everything about one request but its ids and times, wherever someone else could read it. */
  const outside = async (id: string, from: { calls: number; logs: number[] }) => {
    const plain = (value: unknown) =>
      JSON.parse(
        JSON.stringify(value, (key, v: unknown) =>
          ['id', 'at', 'created', 'updated', 'seq', 'seen', 'stamp', 'rules'].includes(key)
            ? '…'
            : v,
        ).replaceAll(id.slice(3), '…'),
      ) as unknown;
    const thread = [...world.server.fake.threads.threads.values()].find((t) => t.id === id)!;
    return plain({
      server: world.server.fake.threads.detail(thread, ann.id),
      calls: world.server.fake.seen
        .slice(from.calls)
        .filter((c: { path: string }) => c.path.startsWith(`threads/${id}`))
        .map((c: { method: string; path: string; body: object }) => [
          c.method,
          c.path,
          Object.keys(c.body),
        ]),
      reads: await ann.route('/threads/read', { id }),
      agent: await ben.route('/threads/read', { id, agent: 'codex' }),
      logs: [ann.logged.slice(from.logs[0]), ben.logged.slice(from.logs[1])],
    });
  };
  let given: () => ReturnType<typeof planFor> | null = () => planFor(world.last());
  const { plan } = await world.at({ plan: () => given() }, { spawn: () => {}, sandboxed });
  const seen: Record<string, unknown> = {};
  const one = async (name: string, state: 'ready' | 'none') => {
    const from = {
      calls: world.server.fake.seen.length,
      logs: [ann.logged.length, ben.logged.length],
    };
    const id = await request(ann, ASKED);
    await inState(ann, id, 'passed');
    const view = await until(async () => {
      const now = await plan(id).catch(() => null);
      return now?.state === state && now.why !== 'Your MyPi has not looked at it yet.' && now;
    });
    await sleep(80);
    seen[name] = await outside(id, from);
    return view;
  };
  await one('a plan', 'ready');
  given = () => ({ ...planFor(world.last()), check: { command: 'npm test' } });
  expect((await one('a check that passes already', 'ready')).plan!).toMatchObject(
    sandboxed
      ? {
          trial: { state: 'passes' },
          stops:
            'Change the check first. It passes already, so it cannot say when the work is done.',
        }
      : { trial: { state: 'later', text: 'It is tried when you press Start.' }, stops: null },
  );
  given = () => ({ ...planFor(world.last()), goal: '' });
  expect((await one('no work in it', 'none')).why).toBe(
    'Your MyPi found no work for this project in it.',
  );
  given = () => null;
  await one('a model that hands in nothing', 'none');
  await ben.route('/team/agent/use', { project: 'api', use: 'never' });
  // The server has the changed rule first: else his computer asks for the thread twice.
  await ben.sync.sync();
  expect((await one('a project set to never', 'none')).why).toContain(
    'You set the project to “Never”',
  );
  const [first, ...others] = Object.entries(seen);
  for (const [name, what] of others) expect(what, name).toEqual(first![1]);
  expect(others).toHaveLength(4);
  expect(first![1]).toMatchObject({ server: { state: 'passed' }, logs: [[], []] });
}

it('without a sandbox, a check that passes already is found at Start, and nothing starts', async () => {
  const { ready, plan, start } = await world.at(
    { plan: () => ({ ...planFor(world.last()), check: { command: 'npm test' } }) },
    { spawn: () => {}, sandboxed: false },
  );
  const id = await request(ann, ASKED);
  await ready(id);
  expect((await plan(id)).plan).toMatchObject({ trial: { state: 'later' }, stops: null });
  expect(await refusal(start(id, { unsandboxed: true }))).toBe(
    'Nothing started. It passes already, so it cannot say when the work is done.',
  );
  expect(runs()).toBe(0);
  expect((await plan(id)).plan).toMatchObject({
    trial: { state: 'passes' },
    stops: 'Change the check first. It passes already, so it cannot say when the work is done.',
  });
}, 60_000);
