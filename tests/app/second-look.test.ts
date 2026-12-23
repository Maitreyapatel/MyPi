// 0.35 (STEP3 A3b): a second look at an answer that went by itself. A complete answer from shared notes
// can still be wrong in the light of a private one. Ben hears of that as a draft of what he may want to
// add; nobody else hears that there was anything. That last part is held in answering.test.ts, for every
// outcome a look can have. Here: what it reads, what comes of it, and when it goes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { AgentUse, ThreadDetail } from '@mypi/shared';
import { TeamError, wantedDrafts } from '@mypi/team';
import { RemoteLink, type RemoteHost } from '@mypi/remote';
import type { AgentResult } from '@mypi/research';
import { keepAnswer, type UsedSource } from '../../apps/mypi/src/daemon/answer.js';
import {
  Answering,
  DRAFTS_PER_ASKER,
  type AnsweringDeps,
} from '../../apps/mypi/src/daemon/answering.js';
import { todayFeed } from '../../apps/mypi/src/daemon/home.js';
import { composeLook } from '../../apps/mypi/src/daemon/second-look.js';
import { Events } from '../../apps/mypi/src/daemon/server.js';
import { standInBackend } from '../helpers/backend.js';
import { benWith, TOKEN, type Ben } from '../helpers/ben.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import {
  list,
  page,
  read,
  twoProjects,
  until,
  type Computer,
  type TwoProjects,
} from '../helpers/two-projects.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
beforeEach(async () => {
  dir = await tempDir('mypi-look-');
});
afterEach(() => dir.cleanup());
const FOUND = 'The field gets another name in January.';
const look = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ cites: [1], add: true, text: FOUND, ...patch });

// The case of the first real try with two people: half an answer, or a right one that will not stay so.
const STATUS = 'An order status is one of new, paid, shipped or refunded.';
const RENAME =
  'Renaming the order status field to state is planned for January, not announced yet.';
const QUESTION = 'What can the status field of an order be?';
const ANSWER = 'One of new, paid, shipped or refunded.';

describe('what a second look reads', () => {
  let ben: Ben;
  const ID = `tm_${'2'.repeat(16)}`;
  beforeEach(() => {
    ben = benWith(dir.path);
    ben.on();
    ben.use('api', 'team');
  });
  afterEach(() => ben.close());
  const thread = (patch: Partial<ThreadDetail> = {}): ThreadDetail => ({
    id: 'th_0123456789abcdef',
    team: 't_acme',
    asker: 'u_ann',
    owner: 'u_ben',
    askerName: 'Ann',
    ownerName: 'Ben',
    kind: 'ask',
    project: null,
    title: 'A question',
    state: 'answered',
    created: 1,
    updated: 2,
    seq: 2,
    seen: 0,
    messages: [
      {
        id: `tm_${'1'.repeat(16)}`,
        author: 'u_ann',
        via: 'person',
        text: QUESTION,
        sources: [],
        at: 1,
      },
      { id: ID, author: 'u_ben', via: 'mypi', text: ANSWER, sources: [], at: 2 },
    ],
    ...patch,
  });
  /** Look again, with a model that says this. `used`: what the answer was made from. */
  async function lookAgain(
    replies: Parameters<typeof fakeLlm>[0] = [look()],
    o: {
      thread?: Partial<ThreadDetail>;
      reads?: string[];
      used?: UsedSource[];
      left?: boolean;
    } = {},
  ) {
    const llm = fakeLlm(replies);
    let taken = 0;
    keepAnswer(ben.sync, {
      message: ID,
      thread: thread().id,
      asker: 'u_ann',
      kept: { used: o.used ?? [], opened: false },
    });
    const made = await composeLook(
      {
        sync: ben.sync,
        agentDir: join(dir.path, 'agent'),
        llm: async () => llm,
        take: () => (taken++, o.left ?? true),
      },
      { thread: thread(o.thread), reads: o.reads ?? [] },
    );
    const request = llm.calls[0]
      ? (JSON.parse(llm.calls[0].user) as {
          answer: string;
          earlier: unknown[];
          notes: { n: number; text: string }[];
        })
      : null;
    return {
      made,
      calls: llm.calls,
      texts: request?.notes.map((n) => n.text) ?? [],
      request,
      taken,
    };
  }

  it('is the question, the answer that went, and the notes it could not have, and no page', async () => {
    ben.page('I own\n- The orders API');
    ben.shared(STATUS);
    const id = ben.note(RENAME, { place: 'api' });
    const { made, calls } = await lookAgain();
    expect(JSON.parse(calls[0]!.user)).toEqual({
      person: 'Ben',
      asker: 'Ann',
      question: QUESTION,
      earlier: [],
      answer: ANSWER,
      notes: [{ n: 1, project: 'api', learned: '2023-11-14', text: RENAME }],
    });
    expect(made).toEqual({
      draft: {
        text: FOUND,
        used: [{ kind: 'note', id, private: true, cited: true }],
        page: false,
        project: null,
        files: [],
        copied: [],
      },
    });
  });

  it('has notes and summaries of every place a draft may read, and of no other', async () => {
    const n = (what: string) => `The order status field: ${what}.`;
    ben.shared(n('shared, so the answer could have it'));
    ben.note(n('kept to his computers'), { place: 'api' });
    ben.note(n('about him'));
    ben.note(n('in his own workspace'), { place: 'own' });
    ben.note(n('on this computer only'), { place: 'api', privateTo: null });
    ben.note(n('retired'), { place: 'api', status: 'retired' });
    ben.note(n(`with a token ${TOKEN}`), { place: 'api' });
    ben.shared(n('of another team'), 'shop');
    ben.note(n('of a project that syncs nowhere'), { place: 'nowhere', share: 'local' });
    ben.summary('Rename the order status field');
    const { texts } = await lookAgain();
    expect(texts.map((t) => t.replace('The order status field: ', '')).sort()).toEqual([
      expect.stringContaining('Goal: Rename the order status field'),
      'about him.',
      'in his own workspace.',
      'kept to his computers.',
    ]);
    // Set to never, a project is in no second look either.
    ben.use('own', 'never');
    ben.use('api', 'never');
    expect((await lookAgain()).texts).toEqual([n('about him')]);
    ben.on('t_acme', { on: false });
    const off = await lookAgain();
    expect([off.made, off.calls, off.taken]).toEqual([{ none: 'nothing' }, [], 0]);
  });

  it('has a shared note that this asker is not given, and says that the team has it', async () => {
    ben.use('api', 'people');
    ben.shared(STATUS);
    // Ann does not read the project, so the answer came from elsewhere.
    const { made, texts } = await lookAgain();
    expect(texts).toEqual([STATUS]);
    expect(made).toMatchObject({ draft: { used: [{ private: false, cited: true }] } });
    // Chen reads it: the answer could have had it, whether it did or not.
    expect((await lookAgain([look()], { reads: ['p_api'] })).calls).toEqual([]);
  });

  it('is none of what “who gets more” opened for the answer, only of what that still lacks', async () => {
    const opened = ben.note(RENAME, { place: 'api' });
    ben.allow('api', { notes: true, about: false });
    expect((await lookAgain()).calls).toEqual([]);
    ben.note('I want the order status field gone by my review', { place: 'api' });
    expect((await lookAgain()).texts).toEqual(['I want the order status field gone by my review']);
    // The rule was taken back meanwhile. What the answer was made from is still no news to it.
    ben.forget();
    ben.on();
    const used: UsedSource[] = [{ kind: 'note', id: opened, why: 'opened', cited: true }];
    ben.db.exec('DELETE FROM agent_answers');
    expect((await lookAgain([look()], { used })).texts).not.toContain(RENAME);
  });

  it('asks no model when nothing is near the question: one shared word is not enough', async () => {
    ben.note('The order of the menu is by name', { place: 'api' });
    ben.note('We deploy on Tuesdays', { place: 'api' });
    ben.summary('Paint the office');
    const { made, calls, taken } = await lookAgain();
    expect([made, calls, taken]).toEqual([{ none: 'nothing' }, [], 0]);
  });

  it('has at most 12, 3 of them summaries, and the messages before the question', async () => {
    for (let i = 0; i < 20; i++) ben.note(`Order status field rule ${i}`, { place: 'api' });
    for (let i = 0; i < 6; i++) ben.summary(`Rename the order status field ${i}`);
    const [question, answer] = thread().messages;
    const messages = [
      { ...question!, id: `tm_${'3'.repeat(16)}`, text: 'Hello' },
      question!,
      answer!,
    ];
    const { texts, request } = await lookAgain([look()], { thread: { messages } });
    expect(texts).toHaveLength(12);
    expect(texts.filter((t) => t.startsWith('Goal: '))).toHaveLength(3);
    expect(request!.earlier).toEqual([{ from: 'asker', text: 'Hello' }]);
  });

  it('takes one of the day’s drafts, and only when it would ask a model', async () => {
    ben.note(RENAME, { place: 'api' });
    expect((await lookAgain()).taken).toBe(1);
    const none = await lookAgain([look()], { left: false });
    expect([none.made, none.calls]).toEqual([{ none: 'day-limit' }, []]);
  });

  it('is of an answer of his MyPi alone, that is the last word', async () => {
    ben.note(RENAME, { place: 'api' });
    const [question, answer] = thread().messages;
    for (const messages of [
      [question!, { ...answer!, via: 'person' as const }],
      [question!, { ...answer!, author: 'u_ann' }],
      [question!],
      [],
    ]) {
      const { made, calls } = await lookAgain([look()], { thread: { messages } });
      expect([made, calls]).toEqual([{ none: 'off' }, []]);
    }
  });

  it('what the model says: only a plain yes with words is something to add', async () => {
    ben.note(RENAME, { place: 'api' });
    const none = [
      look({ add: false }),
      look({ add: 'true' }),
      look({ add: undefined }),
      look({ text: ' \n\u200b' }),
      look({ text: ['a'] }),
      'No.',
      'null',
    ];
    for (const said of none)
      expect((await lookAgain([said])).made, said).toEqual({ none: 'nothing' });
    const failed = await lookAgain([
      () => {
        throw new Error('broken');
      },
    ]);
    expect(failed.made).toEqual({ none: 'failed' });
    // Nothing that hides, and no secret, is in what he reads.
    const made = async (patch: Record<string, unknown>) => {
      const got = (await lookAgain([look(patch)])).made;
      if (!('draft' in got)) throw new Error(got.none);
      return got.draft;
    };
    expect((await made({ text: `Use\u200b ${TOKEN}` })).text).not.toContain(TOKEN);
    expect((await made({ text: 'x'.repeat(5000) })).text.length).toBeLessThanOrEqual(4000);
  });

  it('names the notes it comes from; when the model names none of them, it may be any', async () => {
    ben.note(RENAME, { place: 'api' });
    ben.note('The order status field is an enum', { place: 'api' });
    const cited = async (cites: unknown) => {
      const { made } = await lookAgain([look({ cites })]);
      return 'draft' in made ? made.draft.used.map((u) => u.cited) : null;
    };
    expect(await cited([2])).toEqual([false, true]);
    expect(await cited([2, 9, 'x'])).toEqual([false, true]);
    for (const none of [[], [7], 'all', undefined]) expect(await cited(none)).toEqual([true, true]);
  });
});

describe('what comes of it', () => {
  let server: Awaited<ReturnType<typeof standInBackend>>;
  let acme: TwoProjects;
  let ann: Computer;
  let ben: Computer;
  const running: Answering[] = [];
  beforeEach(async () => {
    server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
    acme = await twoProjects(dir.path, server);
    ({ ann, ben } = acme);
    ben.memory.updateSettings({ chatModel: 'fixture/fixture' } as never);
    await acme.on(ben);
    await use('team');
    await acme.share(ben, STATUS);
    acme.keepBack(ben, RENAME);
  });
  afterEach(async () => {
    await Promise.all(running.splice(0).map((one) => one.stop()));
    await acme.close();
    await server.close();
  });
  const use = async (value: AgentUse) => {
    await ben.route('/team/agent/use', { project: 'api', use: value });
    await ben.sync.sync();
  };
  type Said = { question: string; answer?: string; sources?: { n: number; text: string }[] };
  /** A model that settles what the shared note settles, and finds the private one at a second look. */
  const model = (again: () => string | Promise<string> = () => look()) => {
    const looks: Said[] = [];
    return {
      looks,
      llm: {
        label: 'fake/model',
        async complete(_system: string, user: string) {
          const said = JSON.parse(user) as Said;
          if (said.answer !== undefined) looks.push(said);
          const text =
            said.answer !== undefined
              ? await again()
              : JSON.stringify(
                  // The shared note names the values, and says nothing of what will come.
                  /stay|will/.test(said.question)
                    ? {
                        why: 'nothing on what will come',
                        covered: 'partly',
                        answer: ANSWER,
                        cites: [1],
                      }
                    : { why: '1 names them', covered: true, answer: ANSWER, cites: [1] },
                );
          return { text, usage: { input: 0, output: 0, cost: 0 } };
        },
      },
    };
  };
  const RESULT: AgentResult = {
    usage: { input: 0, output: 0, cost: 0 },
    log: [],
    error: null,
    timedOut: false,
    rateLimited: false,
    limit: null,
    softLimits: 0,
    stuck: false,
    toolCalls: 0,
    sessionFile: null,
  };
  /** A draft's agent: it hands in what it found. */
  const drafter: AnsweringDeps['agent'] = async (options) => {
    const run = async (name: string, args: object) => {
      const tool = options.tools.find((t) => t.name === name)!;
      const said = await tool.execute('1', args as never, undefined, undefined, {} as never);
      return said.content.map((c) => (c as { text: string }).text).join('');
    };
    const found = await run('note_search', { query: 'order status field' });
    const cites = [...found.matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
    await run('submit_draft', { answer: `From my notes: ${found}`, cites });
    return RESULT;
  };
  function at(who: Computer, llm: ReturnType<typeof model>['llm']) {
    const answering = new Answering({
      threads: who.threads,
      agentDir: join(who.root, 'agent'),
      worktrees: join(who.root, 'worktrees'),
      llm: async () => llm,
      agent: drafter,
    });
    running.push(answering);
    answering.start();
    return answering;
  }
  const ask = async (question = QUESTION) =>
    (await ann.route<{ id: string }>('/threads/ask', { person: 'Ben', question })).id;
  const comes = (id: string, state: ThreadDetail['state']) =>
    until(async () => {
      const t = await read(ann, id);
      return t.state === state && t;
    });
  const ready = (id: string) =>
    until(async () => {
      const draft = ben.threads.get(id) ? (await page(ben, id)).draft : null;
      return draft?.state === 'ready' && draft;
    });
  const rows = () => ben.memory.db.prepare('SELECT thread, kind, state FROM thread_drafts').all();
  const today = async () =>
    (
      await todayFeed(
        {
          memory: ben.memory,
          routes: ben.routes,
          context: { dirs: { agent: ben.root, state: ben.root } },
          llm: async () => null,
          log: () => {},
        } as never,
        0,
      )
    ).needs.filter((item) => item.kind === 'ask');

  it('the case of the first real try: half an answer never goes, and a whole one is looked at again', async () => {
    const { llm } = model();
    at(ben, llm);
    // The shared note says how things are, and she asks how they will be.
    const will = await ask('Will the order status field stay as it is? I will hard-code it.');
    expect(await comes(will, 'passed')).toMatchObject({
      words: "I've passed this to Ben.",
      messages: [{ by: 'You' }],
    });
    expect((await ready(will)).text).toContain(RENAME);
    // What the shared note settles goes at once. Only Ben reads that it will not stay so.
    const what = await ask();
    const got = await comes(what, 'answered');
    expect(got.messages.at(-1)).toMatchObject({
      by: "Ben's MyPi",
      text: ANSWER,
      sources: [{ kind: 'note', text: STATUS }],
    });
    expect(await ready(what)).toMatchObject({
      text: FOUND,
      private: true,
      page: false,
      files: [],
      names: [],
      used: [{ text: RENAME, private: true, cited: true }],
    });
    // Nothing of the private note is on Ann's computer, on the server or in a log.
    const outside = JSON.stringify([
      await Promise.all([will, what].map((id) => read(ann, id))),
      ann.memory.db.prepare('SELECT * FROM thread_messages').all(),
      ann.emitted,
      ann.logged,
      ben.logged,
      [...server.fake.threads.threads.values()],
      server.fake.seen.filter((c) => c.path.startsWith('threads') || c.path.startsWith('teams')),
    ]);
    expect(outside).toContain(STATUS);
    for (const word of ['January', 'Renaming', 'another name', 'announced'])
      expect(outside.includes(word), word).toBe(false);
  });

  it('Today says that there is something to add, and none of it', async () => {
    at(ben, model().llm);
    const id = await ask();
    await ready(id);
    expect(await today()).toEqual([
      {
        id: `look:${id}`,
        kind: 'ask',
        at: expect.any(Number) as number,
        href: `#/threads/${id}`,
        title: 'Your MyPi answered Ann. You may want to add something.',
        detail: `Ann asked: ${QUESTION}`,
        actions: [
          {
            label: 'Drop',
            route: 'threads/drop',
            body: { id },
            confirm: 'Drop this? The answer stays as it is.',
            done: 'Dropped.',
          },
        ],
      },
    ]);
    // His own list says which thread it is.
    expect(await list(ben)).toMatchObject([{ id, draft: 'ready', needsYou: false }]);
    await ben.route('/threads/drop', { id });
    expect([await today(), rows()]).toEqual([[], []]);
    expect((await read(ann, id)).messages).toHaveLength(2);
  });

  it('a browser he paired reads it when it asks, and may drop it; one that may only look, may not', async () => {
    at(ben, model().llm);
    const id = await ask();
    await ready(id);
    // Her computer hears of the answer in its own time.
    await comes(id, 'answered');
    ben.routes.set('/today', async () => ({ needs: await today() }));
    // The real link, from a signed call that was checked, on: what it lets through and what it answers.
    const link = new RemoteLink({
      state: ben.root,
      routes: ben.routes,
      run: async (path: string, body: Record<string, unknown>) => ({
        status: 200,
        value: await ben.route(path, body),
      }),
      forBrowser: (_path: string, value: unknown) => value,
      knownRoots: () => [],
      addAlive: () => {},
      addBusy: () => {},
      onStop: () => {},
      lead: () => {},
      on: () => () => {},
      emit: () => {},
      log: () => {},
    } as unknown as RemoteHost) as unknown as {
      trust: object;
      execute(
        envelope: object,
        browser: object,
      ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
    };
    const browser = { id: 'b_1', label: 'Chrome on Android' };
    const call = (op: string, args: object = {}) =>
      link.execute({ op, args, id: op, at: Date.now() }, browser);
    link.trust = { mode: 'view', browsers: [browser] };
    expect(await call('today')).toMatchObject({
      ok: true,
      value: { needs: [{ id: `look:${id}` }] },
    });
    expect(await call('threads/list', { all: true })).toMatchObject({
      value: { threads: [{ id, draft: 'ready' }] },
    });
    expect(await call('threads/get', { id })).toMatchObject({
      value: { draft: { state: 'ready', text: FOUND, private: true } },
    });
    for (const op of ['threads/send', 'threads/drop'])
      expect(await call(op, { id })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    await ready(id);
    link.trust = { mode: 'full', browsers: [browser] };
    const told = ben.emitted.length;
    expect(await call('threads/drop', { id })).toMatchObject({ ok: true });
    expect([rows(), (await read(ann, id)).messages.length]).toEqual([[], 2]);
    // Nor does an event tell of that: only the page on this computer hears it.
    expect(ben.emitted.slice(told)).toEqual([{ type: 'team.thread', thread: id, here: true }]);
    const second = await ask();
    await ready(second);
    expect(await call('threads/send', { id: second })).toMatchObject({ ok: true });
    await until(async () => (await read(ann, second)).messages.at(-1)!.text === FOUND);
  });

  it('sent, it is an ordinary message of Ben’s, and what he changed goes instead', async () => {
    at(ben, model().llm);
    const first = await ask();
    await ready(first);
    await ben.route('/threads/send', { id: first });
    const got = await until(async () => {
      const t = await read(ann, first);
      return t.messages.length === 3 && t;
    });
    expect(got).toMatchObject({ state: 'answered', unread: true });
    expect(got.messages.at(-1)).toMatchObject({
      by: 'Ben',
      via: 'person',
      text: FOUND,
      sources: [],
    });
    expect([rows(), await today()]).toEqual([[], []]);
    expect(ann.emitted.filter((e) => e.type === 'team.answer')).toHaveLength(2);
    const second = await ask();
    const { keepIn } = await ready(second);
    expect(keepIn).toBeNull();
    // It comes from a private note: keeping it for the team needs a plain word, as with any draft.
    await expect(
      ben.route('/threads/send', { id: second, keep: true, project: 'api' }),
    ).rejects.toThrow('This answer used private notes');
    await ben.route('/threads/send', { id: second, text: 'Ask me again in January.' });
    await until(async () => (await read(ann, second)).messages.length === 3);
    expect((await read(ann, second)).messages.at(-1)!.text).toBe('Ask me again in January.');
  });

  describe('it goes', () => {
    let id: string;
    let looks: Said[];
    beforeEach(async () => {
      const m = model();
      looks = m.looks;
      at(ben, m.llm);
      id = await ask();
      await ready(id);
    });
    const gone = () => until(async () => (await page(ben, id)).draft === null && !rows().length);

    it('when Ben writes in the thread himself', async () => {
      await ben.route('/threads/reply', { id, text: 'More on this tomorrow.' });
      await gone();
      expect(await today()).toEqual([]);
    });

    it('when he takes the answer back', async () => {
      const answer = (await page(ben, id)).messages.at(-1)!;
      await ben.route('/threads/takeback', { id, message: answer.id });
      await gone();
      // The question waits for him now, as it does after any answer he takes back.
      expect(await page(ben, id)).toMatchObject({ state: 'passed', needsYou: true });
    });

    it('when Ann writes again: that gets its own answer, and its own look', async () => {
      const [old] = looks;
      await ann.route('/threads/reply', {
        id,
        text: 'And can the status field of an order be empty?',
      });
      await until(() => looks.length === 2);
      const next = await ready(id);
      expect([old!.question, looks[1]!.question]).toEqual([
        QUESTION,
        'And can the status field of an order be empty?',
      ]);
      expect((await page(ben, id)).messages).toHaveLength(4);
      expect(next.text).toBe(FOUND);
      expect(rows()).toHaveLength(1);
    });

    it('when either ends the thread, or deletes it', async () => {
      await comes(id, 'answered');
      await ann.route('/threads/state', { id, state: 'closed' });
      await gone();
      const second = await ask();
      await comes(second, 'answered');
      await ready(second);
      await ann.route('/threads/delete', { id: second });
      await until(() => !rows().length);
    });

    it('while his MyPi is off, and while the project it came from is set to never', async () => {
      await acme.on(ben, { on: false });
      expect([(await page(ben, id)).draft, await today()]).toEqual([null, []]);
      await expect(ben.route('/threads/send', { id })).rejects.toThrow('no draft to send');
      await acme.on(ben);
      expect((await page(ben, id)).draft).not.toBeNull();
      await use('never');
      expect([(await page(ben, id)).draft, await today()]).toEqual([null, []]);
    });
  });

  it('a draft of an answer goes the same way: with the switch, and with “never”', async () => {
    at(ben, model().llm);
    const id = await ask('Will the order status field stay?');
    await ready(id);
    await use('never');
    expect(await page(ben, id)).toMatchObject({ draft: null, needsYou: true });
    // He is still asked, and reads nothing of it on Today.
    expect(await today()).toMatchObject([
      { id: `ask:${id}`, detail: 'Open it to answer in your own words.', actions: [] },
    ]);
    await use('team');
    await ready(id);
    await acme.on(ben, { on: false });
    expect((await page(ben, id)).draft).toBeNull();
  });

  it('is given up when Ben writes while it goes on, and nothing of it is kept', async () => {
    let go!: (said: string) => void;
    const { llm, looks } = model(() => new Promise<string>((resolve) => (go = resolve)));
    at(ben, llm);
    const id = await ask();
    await until(() => looks.length);
    await ben.route('/threads/reply', { id, text: 'It gets another name soon.' });
    await until(() => !rows().length);
    go(look());
    await ben.sync.sync();
    expect([(await page(ben, id)).draft, rows()]).toEqual([null, []]);
  });

  it('waits for an answer that is on its way, and is not taken when the server refuses it', async () => {
    const link = ben.sync.api!;
    const real = link.request.bind(link);
    let fails: TeamError | null = new TeamError(0, 'gone');
    link.request = (async (method: string, path: string, body?: unknown, timeout?: number) => {
      if (fails && path.endsWith('/messages')) throw fails;
      return real(method, path, body, timeout);
    }) as typeof link.request;
    const { llm, looks } = model();
    at(ben, llm);
    const id = await ask();
    await until(() => ben.threads.mine().some((row) => row.attempts > 0));
    expect([looks.length, rows()]).toEqual([0, [{ thread: id, kind: 'look', state: 'wanted' }]]);
    expect((await page(ben, id)).draft).toBeNull();
    fails = null;
    await ben.sync.sync();
    await comes(id, 'answered');
    await ready(id);
    // Refused for good: the question goes to Ben, with a draft in the place of a second look.
    fails = new TeamError(400, 'No.');
    const second = await ask();
    await comes(second, 'passed');
    await ready(second);
    expect(looks).toHaveLength(1);
    expect(rows()).toEqual(
      expect.arrayContaining([{ thread: second, kind: 'ask', state: 'ready' }]),
    );
  });

  it('is taken by the next MyPi when this one stops in the middle', async () => {
    const never = model(() => new Promise<string>(() => {}));
    const first = at(ben, {
      ...never.llm,
      complete: (system: string, user: string, signal?: AbortSignal) =>
        Promise.race([
          never.llm.complete(system, user),
          new Promise<never>((_, reject) =>
            signal!.addEventListener('abort', () => reject(new Error('stopped'))),
          ),
        ]),
    } as typeof never.llm);
    const id = await ask();
    await until(() => never.looks.length);
    await first.stop();
    expect(rows()).toEqual([{ thread: id, kind: 'look', state: 'wanted' }]);
    // Nobody is told that one goes on.
    expect((await page(ben, id)).draft).toBeNull();
    at(ben, model().llm);
    await ready(id);
  });

  it('past the drafts of one asker an answer still goes, with no second look', async () => {
    const { llm, looks } = model();
    at(ben, llm);
    ben.memory.db
      .prepare("INSERT INTO budget(day, purpose, calls) VALUES (date('now'), ?, ?)")
      .run(`draft:${ann.id}`, DRAFTS_PER_ASKER);
    const id = await ask();
    await comes(id, 'answered');
    await until(() => !wantedDrafts(ben.sync).length);
    expect([looks, rows()]).toEqual([[], []]);
  });
});

it('the event that something was found is not on the stream every Pi process reads', () => {
  const events = new Events();
  const written: string[] = [];
  const heard: string[] = [];
  events.attach({
    writeHead: () => {},
    write: (line: string) => written.push(line),
    on: () => {},
  } as never);
  events.on((event) => heard.push(event.type));
  const before = written.length;
  events.emit('team.thread', { thread: 'th_1', here: true });
  expect([written.length - before, heard]).toEqual([0, ['team.thread']]);
  events.emit('team.thread', { thread: 'th_1' });
  expect([written.length - before, heard.length]).toEqual([1, 2]);
});
