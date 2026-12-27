// 0.35 (STEP3 A9): what Ben told his own agents stays with him, whatever becomes of a request.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { bwrapAvailable, runEvidence, TaskStore } from '@mypi/research';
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
import { until } from '../helpers/two-projects.js';
import { world, ann, ben, repo, runs, inFolder, everything } from '../helpers/requests.js';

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
