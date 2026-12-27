// 0.35 (STEP3 A1 to A6): the whole way of a question between two computers and a server. Ann does UI in
// acme/web, Ben does backend in acme/api, and they share no project. Ben's rules decide; the answer or
// the pass comes back. Then what matters most: that nothing but the answer ever tells Ann, the server or
// a log of what is private, and that a question is answered once, whatever stops in the middle.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentOptions, AgentResult } from '@mypi/research';
import { Feeds, loggedOp, OPS } from '@mypi/remote';
import { threadForAgent, type AgentUse } from '@mypi/shared';
import { TeamError, wantedDrafts, writeAgent } from '@mypi/team';
import {
  Answering,
  DRAFTS_PER_ASKER,
  type AnsweringDeps,
} from '../../apps/mypi/src/daemon/answering.js';
import { todayFeed } from '../../apps/mypi/src/daemon/home.js';
import { noteModel } from '../../apps/mypi/src/model-health.js';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';
import { standInBackend } from '../helpers/backend.js';
import { usedUp } from '../helpers/budget.js';
import { fakeLlm } from '../helpers/fake-llm.js';
import { later } from '../helpers/later.js';
import {
  API,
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
let server: Awaited<ReturnType<typeof standInBackend>>;
let acme: TwoProjects;
let ann: Computer;
let ben: Computer;
let chen: Computer;
const running: Answering[] = [];
beforeEach(async () => {
  dir = await tempDir('mypi-answering-');
  server = await standInBackend('MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
  ({ ann, ben, chen } = acme);
  ben.memory.updateSettings({ chatModel: 'fixture/fixture' } as never);
  await acme.on(ben);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(running.splice(0).map((one) => one.stop()));
  await acme.close();
  await server.close();
  await dir.cleanup();
});

const QUESTION = 'Which port does staging use?';
type Said = { question: string; sources: { n: number; text: string }[] };
/** A model that answers from the source that has the number, and says so when there is none. */
const model = (say?: (said: Said) => string) =>
  fakeLlm([
    (_system, user) => {
      const said = JSON.parse(user) as Said;
      const source = said.sources.find((s) => s.text.includes('4310'));
      return (
        say?.(said) ??
        JSON.stringify(
          source
            ? { covered: true, answer: 'Staging listens on 4310.', cites: [source.n] }
            : { covered: false, answer: '', cites: [] },
        )
      );
    },
  ]);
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
/** A draft's agent: it searches once, and hands in all that it found. */
const drafter =
  (before: (options: AgentOptions) => Promise<void> = async () => {}) =>
  async (options: AgentOptions): Promise<AgentResult> => {
    const use = async (name: string, args: Record<string, unknown>) => {
      const tool = options.tools.find((t) => t.name === name)!;
      const said = await tool.execute('1', args as never, undefined, undefined, {} as never);
      return said.content.map((c) => (c as { text: string }).text).join('');
    };
    await before(options);
    if (options.signal?.aborted) return RESULT;
    const found = await use('note_search', { query: 'staging port 4310' });
    const cites = [...found.matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
    await use('submit_draft', { answer: `From my notes: ${found}`, cites });
    return RESULT;
  };
/** Someone's MyPi at work, with a stand-in model and a stand-in agent. */
function at(who: Computer, deps: Partial<AnsweringDeps> = {}) {
  const llm = model();
  const answering = new Answering({
    threads: who.threads,
    agentDir: join(who.root, 'agent'),
    worktrees: join(who.root, 'worktrees'),
    llm: async () => llm,
    agent: drafter(),
    ...deps,
  });
  running.push(answering);
  answering.start();
  return { answering, llm };
}
const ask = async (who: Computer = ann, question = QUESTION, body: Record<string, unknown> = {}) =>
  (await who.route<{ id: string }>('/threads/ask', { person: 'Ben', question, ...body })).id;
/** The thread as its asker reads it, once it is in this state. */
const comes = (who: Computer, id: string, state: 'answered' | 'passed') =>
  until(async () => {
    const t = await read(who, id);
    return t.state === state && t;
  });
const drafted = (id: string, who: Computer = ben) =>
  until(async () => {
    const { draft } = await page(who, id);
    return draft?.state === 'ready' && draft;
  });
const use = async (value: AgentUse) => {
  await ben.route('/team/agent/use', { project: 'api', use: value });
  await ben.sync.sync();
};
const allow = async (body: Record<string, unknown>) => {
  await ben.route('/team/agent/allow', { person: 'Ann', project: 'api', ...body });
  await ben.sync.sync();
};

/** Every row of every table of someone's memory. */
const everything = ({ memory: { db } }: Computer) =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '*_fts*'")
      .all() as { name: string }[]
  ).map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]);

describe('Ben’s rules decide who gets an answer (A1)', () => {
  const SHARED = [{ kind: 'note', project: 'api', text: 'Staging listens on port 4310.' }];
  const cases: [AgentUse, 'answered' | 'passed', 'answered' | 'passed'][] = [
    // use, someone in the project (Chen), someone else in the team (Ann)
    ['people', 'answered', 'passed'],
    ['team', 'answered', 'answered'],
    ['ask', 'passed', 'passed'],
    ['never', 'passed', 'passed'],
  ];
  for (const [value, inIt, others] of cases)
    it(`${value}: its people are ${inIt}, others ${others}`, async () => {
      await acme.share(ben, 'Staging listens on port 4310.');
      if (value !== 'people') await use(value);
      at(ben);
      for (const [who, state] of [
        [chen, inIt],
        [ann, others],
      ] as const) {
        const t = await comes(who, await ask(who), state);
        if (state === 'answered')
          expect(t.messages.at(-1)).toMatchObject({ by: "Ben's MyPi", sources: SHARED });
        else {
          expect([t.messages.length, t.words]).toEqual([1, "I've passed this to Ben."]);
          // Ben gets a draft, and one from the note unless its project is never used.
          const found = drafted(t.id);
          expect((await found).text.includes('4310')).toBe(value !== 'never');
        }
      }
    });

  it('who gets more: only that person, named “one of his own notes”, and never above “never”', async () => {
    acme.keepBack(ben, 'Staging moves to port 4310 in May.');
    at(ben);
    await comes(ann, await ask(), 'passed');
    await allow({});
    const open = await comes(ann, await ask(), 'answered');
    expect(open.messages.at(-1)!.sources).toEqual([{ kind: 'own' }]);
    await comes(chen, await ask(chen), 'passed');
    await use('never');
    await comes(ann, await ask(), 'passed');
  });

  it('answers off: every question goes to Ben with a draft; work goes to him without one', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    await acme.on(ben, { answers: false });
    // No folder of a project of the team is here, so there is no plan either (requests.test.ts).
    const { llm } = at(ben, { leaveMs: 0 });
    const id = await ask(chen);
    await comes(chen, id, 'passed');
    expect((await drafted(id)).text).toContain('4310');
    const { id: work } = await chen.route<{ id: string }>('/threads/request', {
      person: 'Ben',
      text: 'Move staging to port 4310.',
    });
    await comes(chen, work, 'passed');
    await sleep(50);
    expect([(await page(ben, work)).draft, llm.calls]).toEqual([null, []]);
  });

  it('off, then on: the question waits, and is answered once', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    const { llm } = at(ben);
    await acme.on(ben, { on: false });
    // Asked while the server still had it on, as from a page that was open.
    server.fake.threads.agents.get(`${acme.team} ${ben.id}`)!.on = true;
    const id = await ask(chen);
    await until(() => ben.threads.get(id));
    await sleep(100);
    expect([llm.calls, (await read(chen, id)).state]).toEqual([[], 'waiting']);
    // Nobody is at it, so Ben sees it himself.
    expect(await list(ben, { needs: true })).toMatchObject([{ id, words: 'Waiting for you.' }]);
    await acme.on(ben);
    expect((await comes(chen, id, 'answered')).messages).toHaveLength(2);
    await ben.sync.sync();
    await sleep(50);
    expect([llm.calls.length, (await read(chen, id)).messages.length]).toEqual([1, 2]);
  });
});

/** The port, as a number of its own: a random id or a print has any four digits in it now and then. */
const PORT = /(?<![0-9a-z])4310(?![0-9a-z])/i;

describe('what Ann, the server and the logs can know', () => {
  /** Everything about one question but its ids and times, wherever someone else could read it. */
  const outside = async (id: string, from: { calls: number; annLog: number; benLog: number }) => {
    const plain = (value: unknown) =>
      JSON.parse(
        JSON.stringify(value, (key, v: unknown) =>
          ['id', 'at', 'created', 'updated', 'seq', 'seen', 'stamp', 'rules'].includes(key)
            ? '…'
            : v,
        ).replaceAll(id.slice(3), '…'),
      ) as unknown;
    const thread = [...server.fake.threads.threads.values()].find((t) => t.id === id)!;
    const rows = (who: Computer, table: string, where: string) =>
      who.memory.db.prepare(`SELECT * FROM ${table} WHERE ${where} = ?`).all(id);
    return plain({
      server: server.fake.threads.detail(thread, ann.id),
      // What the server heard after the question arrived.
      calls: server.fake.seen
        .slice(from.calls)
        .filter((c) => c.path.startsWith(`threads/${id}`))
        .map((c) => [c.method, c.path, Object.keys(c.body)]),
      claims: server.fake.threads.asked.filter((c) => c.thread === id).map((c) => c.answer),
      ann: [rows(ann, 'threads', 'id'), rows(ann, 'thread_messages', 'thread')],
      reads: await read(ann, id),
      logs: [ann.logged.slice(from.annLog), ben.logged.slice(from.benLog)],
    });
  };
  const start = () => ({
    calls: server.fake.seen.length,
    annLog: ann.logged.length,
    benLog: ben.logged.length,
  });

  it('is the same whether or not there is a draft, a private note, a page or a model', async () => {
    let llm = model();
    let agent = drafter();
    at(ben, {
      llm: async (ref) => (ref === 'none/none' ? null : llm),
      agent: (options) => agent(options),
    });
    const passes: Record<string, unknown> = {};
    const passed = async (name: string, more: () => Promise<unknown> = async () => {}) => {
      const from = start();
      const id = await ask();
      await comes(ann, id, 'passed');
      // Whatever Ben's computer still does is done now, and nobody hears of it.
      await until(() => !running[0]!.busy && !wantedDrafts(ben.sync).length);
      await more();
      await sleep(30);
      passes[name] = await outside(id, from);
      return id;
    };
    await passed('nothing to go on');
    const secret = 'Staging moves to port 4310 when BRINDLEMOOR is sold.';
    acme.keepBack(ben, secret);
    const withDraft = await passed('a private note, and a draft from it');
    expect((await page(ben, withDraft)).draft).toMatchObject({
      state: 'ready',
      private: true,
      text: expect.stringContaining('BRINDLEMOOR') as string,
    });
    agent = drafter(async () => {
      throw new Error('BRINDLEMOOR cannot be read');
    });
    const failed = await passed('a draft that failed');
    expect((await page(ben, failed)).draft).toBeNull();
    llm = model(() => 'not what was asked for');
    await passed('a model that says nothing useful');
    ben.memory.updateSettings({ chatModel: 'none/none' } as never);
    await passed('no model');
    usedUp(ben.memory.db, { answer: 500 });
    await passed('past the day’s model calls');
    agent = drafter();
    ben.memory.db.exec("DELETE FROM budget WHERE purpose = 'answer'");
    ben.memory.updateSettings({ chatModel: 'fixture/fixture' } as never);
    const passedOn = passed('a draft that Ben drops', async () => {
      const [last] = await list(ben);
      expect(last!.draft).toBe('ready');
      await ben.route('/threads/drop', { id: last!.id });
    });
    await passedOn;

    const [first, ...others] = Object.entries(passes);
    for (const [name, seen] of others) expect(seen, name).toEqual(first![1]);
    expect(first![1]).toMatchObject({
      server: { state: 'passed', messages: [{ text: QUESTION }] },
      calls: [
        ['POST', expect.stringContaining('/claim'), ['stamp', 'rules']],
        ['GET', expect.any(String), []],
        ['POST', expect.stringContaining('/claim'), ['stamp', 'rules']],
        ['POST', expect.stringContaining('/state'), ['from', 'state']],
      ],
      claims: ['held', 'held'],
      reads: { words: "I've passed this to Ben.", state: 'passed' },
      logs: [[], []],
    });
    // No word of the note or of a draft is anywhere outside Ben's computer.
    const everywhere = JSON.stringify([
      Object.values(passes),
      server.fake.seen.filter((c) => !JSON.stringify(c.body).includes('"kind":"note"')),
      [...server.fake.threads.threads.values()],
      ann.emitted,
      ann.logged,
      ben.logged,
    ]);
    for (const word of ['BRINDLEMOOR', 'draft', 'private'])
      expect(everywhere.includes(word), word).toBe(false);
    expect(everywhere).not.toMatch(PORT);
    expect(ann.memory.db.prepare('SELECT * FROM thread_drafts').all()).toEqual([]);
  });

  describe('of a second look at an answer that went by itself (A3b)', () => {
    const PRIVATE = 'Staging leaves port 4310 when BRINDLEMOOR is sold.';
    const FOUND = 'The port changes soon: BRINDLEMOOR is for sale.';
    let looks: Said[];
    /** A model that answers as before, and says this at a second look. */
    const looking = (say: (said: Said) => string | Promise<string>) => {
      const answers = model();
      return {
        ...answers,
        async complete(system: string, user: string) {
          const said = JSON.parse(user) as Said & { answer?: string };
          if (said.answer === undefined) return answers.complete(system, user);
          looks.push(said);
          return { text: await say(said), usage: { input: 0, output: 0, cost: 0 } };
        },
      };
    };
    const found = () => JSON.stringify({ cites: [1], add: true, text: FOUND });
    /** What a paired browser hears of these events: the real feed, up to where the server takes it. */
    const pairedFeed = async (told: { type: string }[]) => {
      const heard: Record<string, unknown>[] = [];
      let tell: (event: never) => void = () => {};
      const feeds = new Feeds(
        {
          on: (listener) => ((tell = listener as never), () => {}),
          run: () => Promise.resolve({ status: 200, value: { events: [] } }),
          log: () => {},
        },
        async (batches) => {
          for (const { events = [] } of batches) heard.push(...(events as typeof heard));
        },
      );
      await feeds.start('s1', { topic: 'events' });
      for (const event of told) tell({ at: 1, ...event } as never);
      await sleep(600);
      feeds.stopAll();
      return heard.map(({ n: _n, ...event }) => event);
    };
    const nothing = () => JSON.stringify({ cites: [], add: false, text: '' });
    beforeEach(async () => {
      looks = [];
      await use('team');
      await acme.share(ben, 'Staging listens on port 4310.');
    });

    it('nothing is different, whether it finds something, finds nothing, or is not taken', async () => {
      let llm = looking(found);
      at(ben, { llm: async () => llm });
      const seen: Record<string, unknown> = {};
      const one = async (
        name: string,
        wanted: { looks: number; draft: boolean },
        more: (id: string) => Promise<unknown> = async () => {},
      ) => {
        looks = [];
        // What came before is through: a note that was kept back is no news of this question.
        for (const who of [ben, ann]) {
          await who.sync.sync();
          await until(() => !who.sync.pending().count);
        }
        await sleep(30);
        const from = { ...start(), ann: ann.emitted.length, ben: ben.emitted.length };
        const id = await ask();
        const answered = await comes(ann, id, 'answered');
        await until(() => !wantedDrafts(ben.sync).length);
        expect([looks.length, (await page(ben, id)).draft !== null], name).toEqual([
          wanted.looks,
          wanted.draft,
        ]);
        await more(id);
        await sleep(30);
        // What the server and Ann have is to the letter what they had when the answer came: no state, time
        // or number of the thread moved.
        const thread = [...server.fake.threads.threads.values()].find((t) => t.id === id)!;
        const last = thread.messages.at(-1)!;
        expect([thread.state, thread.messages.length, last.via], name).toEqual([
          'answered',
          2,
          'mypi',
        ]);
        expect(thread.updated - last.at, name).toBeLessThan(5);
        expect(await read(ann, id), name).toEqual(answered);
        const plain = (value: unknown) =>
          JSON.parse(
            JSON.stringify(value, (key, v: unknown) =>
              ['id', 'at', 'created', 'updated', 'thread'].includes(key) ? '…' : v,
            ),
          ) as unknown;
        seen[name] = {
          outside: await outside(id, from),
          // All that is told on Ann's computer, and on Ben's in the feed of a browser he paired, which
          // passes the server. Each once: two reads of the server's list may become one. The next test
          // counts them.
          alerts: [ann.emitted.slice(from.ann), await pairedFeed(ben.emitted.slice(from.ben))].map(
            (events) => [...new Set(events.map((e) => JSON.stringify(plain(e))))].sort(),
          ),
          // An agent of Ben's own reads the thread, and asks which are open.
          agent: plain([await read(ben, id), threadForAgent(await read(ben, id))]),
          open: (await list(ben, {})).filter((t) => t.id === id),
        };
      };
      // The first one runs into what came before it: his rule and his note are still on their way.
      await one('the first', { looks: 0, draft: false });
      delete seen['the first'];
      await one('not taken: no private note is about it', { looks: 0, draft: false });
      acme.keepBack(ben, PRIVATE);
      await one('finds something', { looks: 1, draft: true });
      await one('finds something, and Ben drops it', { looks: 1, draft: true }, async (id) => {
        await ben.route('/threads/drop', { id });
        expect((await page(ben, id)).draft).toBeNull();
      });
      llm = looking(nothing);
      await one('finds nothing', { looks: 1, draft: false });
      llm = looking(() => 'no JSON, BRINDLEMOOR');
      await one('says nothing useful', { looks: 1, draft: false });
      llm = looking(() => Promise.reject(new Error('BRINDLEMOOR broke')));
      await one('fails', { looks: 1, draft: false });
      llm = looking(() => sleep(200).then(found));
      await one('takes its time', { looks: 1, draft: true });
      usedUp(ben.memory.db, { draft: 30 });
      await one('not taken: past the day’s drafts', { looks: 0, draft: false });

      const [first, ...others] = Object.entries(seen);
      for (const [name, what] of others) expect(what, name).toEqual(first![1]);
      expect(others).toHaveLength(7);
      expect(first![1]).toMatchObject({
        outside: {
          server: { state: 'answered' },
          calls: [
            ['POST', expect.stringContaining('/claim'), ['stamp', 'rules']],
            ['GET', expect.any(String), []],
            ['POST', expect.stringContaining('/messages'), ['id', 'via', 'text', 'sources']],
          ],
          claims: ['held'],
          logs: [[], []],
        },
        open: [],
      });
      // The feed does carry something: that the thread changed, when its answer went.
      expect(JSON.stringify((first![1] as { alerts: unknown }).alerts)).toContain('team.thread');
      const everywhere = JSON.stringify([
        Object.values(seen),
        server.fake.seen.filter((c) => !JSON.stringify(c.body).includes('"kind":"note"')),
        [...server.fake.threads.threads.values()],
        everything(ann),
        ann.emitted,
        ann.logged,
        ben.emitted,
        ben.logged,
      ]);
      // `looked` is the stand-in server's own field: up to where each of the two has read.
      for (const word of [/BRINDLEMOOR/, /The port changes/, /"(ready|wanted)"/, /look(?!ed\b)/])
        expect(everywhere, String(word)).not.toMatch(word);
    });

    it('it begins once the server has the answer, holds nobody up, and calls nothing there', async () => {
      acme.keepBack(ben, PRIVATE);
      let go!: () => void;
      const hold = new Promise<void>((resolve) => (go = resolve));
      let state = '';
      const { answering } = at(ben, {
        llm: async () =>
          looking(async () => {
            state ||= [...server.fake.threads.threads.values()][0]!.state;
            await hold;
            return found();
          }),
      });
      const id = await ask();
      await comes(ann, id, 'answered');
      await until(() => looks.length);
      expect(state).toBe('answered');
      // The next question is answered as fast as ever, by the same calls, while that look goes on.
      const from = Date.now();
      const second = await ask();
      await comes(ann, second, 'answered');
      expect(Date.now() - from).toBeLessThan(2000);
      const calls = (thread: string) =>
        server.fake.seen
          .filter((c) => c.path.startsWith(`threads/${thread}`))
          .map((c) => [c.method, c.path.replace(thread, '…'), Object.keys(c.body)]);
      expect(calls(second)).toEqual(calls(id));
      // It is no work an upgrade waits for: that would bring this computer back to the server later.
      expect(answering.busy).toBe(false);
      // Her computer looks at its projects once, a while after its start. That is no news of the second look.
      const looked = ann.memory.db.prepare(
        "SELECT 1 FROM meta WHERE key = 'projects.reidentified'",
      );
      await until(() => looked.get());
      await sleep(80);
      const now = () =>
        structuredClone([
          server.fake.seen.length,
          [...server.fake.threads.threads.values()].map((t) => ({ ...t, looked: [...t.looked] })),
          everything(ann),
          ann.emitted,
          ann.logged,
          ben.logged,
        ]);
      const before = now();
      const told = ben.emitted.length;
      go();
      await until(async () => (await page(ben, second)).draft);
      await sleep(80);
      expect((await page(ben, id)).draft).toMatchObject({ state: 'ready', text: FOUND });
      expect(now()).toEqual(before);
      // Only the page on this computer hears that there is something. A paired browser hears nothing.
      expect(ben.emitted.slice(told)).toEqual(
        [id, second].map((thread) => ({ type: 'team.thread', thread, here: true })),
      );
      expect(await pairedFeed(ben.emitted.slice(told))).toEqual([]);
    });

    it('it counts as a draft and never as an answer, so no later question is passed on for it', async () => {
      acme.keepBack(ben, PRIVATE);
      const count = (purpose: string) =>
        Number(
          (
            ben.memory.db.prepare('SELECT calls FROM budget WHERE purpose = ?').get(purpose) as
              | { calls: number }
              | undefined
          )?.calls ?? 0,
        );
      at(ben, { llm: async () => looking(nothing) });
      for (let i = 1; i <= 3; i++) {
        await comes(ann, await ask(), 'answered');
        await until(() => !wantedDrafts(ben.sync).length);
        expect([count('answer'), count('draft'), count(`draft:${ann.id}`)]).toEqual([i, i, i]);
      }
    });
  });

  it('moves the thread before the draft is begun, and a slow draft holds nobody up', async () => {
    let go!: () => void;
    const hold = new Promise<void>((resolve) => (go = resolve));
    let state = '';
    let begun = 0;
    at(ben, {
      agent: drafter(async () => {
        if (!begun++) state = [...server.fake.threads.threads.values()][0]!.state;
        await hold;
      }),
    });
    const first = await ask();
    await comes(ann, first, 'passed');
    await until(() => begun);
    expect(state).toBe('passed');
    // While that draft is being written, the next question is passed on as fast as ever.
    const from = Date.now();
    await comes(ann, await ask(ann, 'Which port does production use?'), 'passed');
    expect(Date.now() - from).toBeLessThan(2000);
    expect((await page(ben, first)).draft).toEqual({ state: 'writing' });
    expect((await list(ben)).map((t) => t.draft)).toEqual(['writing', 'writing']);
    go();
    await drafted(first);
  });

  it('a draft that is sent names what she may read already, and never that a private note is there', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    acme.keepBack(ben, 'The staging port 4310 is a secret of the port budget.');
    at(ben);
    await use('ask');
    const id = await ask(chen);
    await comes(chen, id, 'passed');
    const draft = await drafted(id);
    expect(draft.used.map((u) => [u.private, u.text])).toEqual(
      expect.arrayContaining([
        [false, 'Staging listens on port 4310.'],
        [true, 'The staging port 4310 is a secret of the port budget.'],
      ]),
    );
    // "Ask me first" gives her nothing without him, so nothing is named.
    expect(draft.names).toEqual([]);
    await use('people');
    expect((await page(ben, id)).draft).toMatchObject({
      names: [{ kind: 'note', text: 'Staging listens on port 4310.' }],
    });
    // Keeping it for the project needs a plain word: it used a private note.
    await expect(ben.route('/threads/send', { id, keep: true, project: 'api' })).rejects.toThrow(
      'This answer used private notes',
    );
    await ben.route('/threads/send', { id, text: 'It is 4310.' });
    const got = await comes(chen, id, 'answered');
    expect(got.messages.at(-1)).toMatchObject({
      by: 'Ben',
      via: 'person',
      text: 'It is 4310.',
      sources: [{ kind: 'note', project: 'api', text: 'Staging listens on port 4310.' }],
    });
    expect(ben.memory.db.prepare('SELECT * FROM thread_drafts').all()).toEqual([]);
  });

  it('his own words beside a draft take nothing of the draft with them', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    acme.keepBack(ben, 'Port 4310 of staging was my idea.');
    at(ben);
    await use('ask');
    const id = await ask(chen);
    await comes(chen, id, 'passed');
    await drafted(id);
    await use('people');
    expect((await drafted(id)).names).toHaveLength(1);
    expect((await page(ben, id)).keep).toEqual([{ key: API, name: 'api' }]);
    expect((await page(chen, id)).keep).toEqual([]);
    // Nothing private is in his own words, so nothing asks about keeping them.
    const { note } = await ben.route<{ note: { text: string } }>('/threads/send', {
      id,
      text: 'Ask the proxy: it is 4310.',
      own: true,
      keep: true,
      project: API,
    });
    expect(note.text).toBe('Ask the proxy: it is 4310.');
    const got = await comes(chen, id, 'answered');
    expect(got.messages.at(-1)).toMatchObject({ by: 'Ben', via: 'person', sources: [] });
    expect((await page(ben, id)).draft).toBeNull();
  });

  it('a draft goes when Ben answers himself, drops it, or is asked something else', async () => {
    let calls = 0;
    const seen: (AbortSignal | undefined)[] = [];
    at(ben, {
      agent: drafter(async (options) => {
        calls++;
        seen.push(options.signal);
        if (calls === 1)
          await new Promise<void>((r) => options.signal!.addEventListener('abort', () => r()));
      }),
    });
    const id = await ask();
    await comes(ann, id, 'passed');
    await until(() => calls === 1);
    await ann.route('/threads/reply', { id, text: 'On the new machine, I mean.' });
    // The first draft is given up, and the thread gets one for the question as it is now.
    await until(() => calls === 2);
    expect(seen[0]!.aborted).toBe(true);
    await drafted(id);
    await ben.route('/threads/drop', { id });
    expect((await page(ben, id)).draft).toBeNull();
    await expect(ben.route('/threads/send', { id })).rejects.toThrow('There is no draft to send.');
    await ben.route('/threads/reply', { id, text: '4310' });
    await comes(ann, id, 'answered');
    expect((await read(ann, id)).messages).toHaveLength(3);
  });
});

it('why the model decided as it did is in no table, no log and nothing that is sent', async () => {
  await acme.share(ben, 'Staging listens on port 4310.');
  const llm = fakeLlm([
    (_system, user) =>
      JSON.stringify({
        why: 'QUILLWORT says so',
        covered: (JSON.parse(user) as Said).question === QUESTION ? true : 'partly',
        answer: 'Staging listens on 4310.',
        cites: [1],
      }),
  ]);
  at(ben, { llm: async () => llm });
  const sent = await comes(chen, await ask(chen), 'answered');
  expect(sent.messages.at(-1)!.text).toBe('Staging listens on 4310.');
  // Half an answer goes to Ben whole: Chen reads no part of it.
  const half = await comes(chen, await ask(chen, 'And next month?'), 'passed');
  expect(half.messages).toHaveLength(1);
  await drafted(half.id);
  const seen = JSON.stringify([
    ...[ben, chen].flatMap((who) => [everything(who), who.logged, who.emitted]),
    server.fake.seen,
    [...server.fake.threads.threads.values()],
  ]);
  expect(seen).toContain('Staging listens on 4310.');
  expect(seen).not.toContain('QUILLWORT');
});

describe('a question is answered once', () => {
  beforeEach(async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
  });
  /** Another computer of Ben's, with a sign-in of its own, that has all he has. */
  const second = async (name = 'ben-desk') => {
    const desk = await acme.computer(name, server.fake.addComputer(ben.id));
    desk.memory.updateSettings({ chatModel: 'fixture/fixture' } as never);
    await desk.sync.sync();
    return desk;
  };

  it('by one of two computers', async () => {
    const desk = await second();
    const models = [at(ben).llm, at(desk).llm];
    for (let i = 0; i < 5; i++) {
      const id = await ask(chen, `${QUESTION} (${i})`);
      expect((await comes(chen, id, 'answered')).messages).toHaveLength(2);
    }
    await Promise.all([ben.sync.sync(), desk.sync.sync()]);
    await sleep(50);
    expect(models[0]!.calls.length + models[1]!.calls.length).toBe(5);
    const kept = [ben, desk].map(
      (who) => who.memory.db.prepare('SELECT message FROM agent_answers').all().length,
    );
    expect(kept[0]! + kept[1]!).toBe(5);
    // Both show all five, and only the one that answered knows from what.
    const did = await Promise.all(
      [ben, desk].map((who) => who.route<{ answers: { used: unknown }[] }>('/threads/answers')),
    );
    expect(did.map(({ answers }) => answers.length)).toEqual([5, 5]);
    expect(did.flatMap(({ answers }) => answers.filter((a) => a.used)).length).toBe(5);
  });

  it('after the server went away: with the claim, with the answer, and after it arrived', async () => {
    const link = ben.sync.api!;
    const real = link.request.bind(link);
    const fail: Record<string, 'before' | 'after'> = {};
    vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
      const what = /\/(claim|messages|state)$/.exec(path)?.[1];
      const when = what ? fail[what] : undefined;
      if (when) delete fail[what!];
      if (when === 'before') throw new TeamError(0, 'gone');
      const answer = await real(method, path, body, timeout);
      if (when === 'after') throw new TeamError(0, 'gone');
      return answer as never;
    });
    const { llm } = at(ben);
    for (const [what, when] of [
      ['claim', 'before'],
      ['claim', 'after'],
      ['messages', 'before'],
      ['messages', 'after'],
    ] as const) {
      fail[what] = when;
      const id = await ask(chen, `${QUESTION} (${what} ${when})`);
      await until(() => !fail[what]);
      await sleep(30);
      await ben.sync.sync();
      const t = await comes(chen, id, 'answered');
      expect(t.messages, `${what} ${when}`).toHaveLength(2);
    }
    await ben.sync.sync();
    expect(llm.calls).toHaveLength(4);
    expect(ben.memory.db.prepare('SELECT * FROM agent_answers').all()).toHaveLength(4);
  });

  it('when MyPi stops in the middle: the next one begins it again, and none is passed on for it', async () => {
    let reached = 0;
    const never = {
      ...model(),
      complete: (_s: string, _u: string, signal?: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          reached++;
          signal!.addEventListener('abort', () => reject(new Error('stopped')));
        }),
    };
    const first = at(ben, { llm: async () => never }).answering;
    const id = await ask(chen);
    await until(() => reached);
    await first.stop();
    expect((await read(chen, id)).state).toBe('waiting');
    at(ben);
    expect((await comes(chen, id, 'answered')).messages).toHaveLength(2);
  });

  it('a draft that was being written when MyPi stopped is written by the next one', async () => {
    await use('ask');
    let begun = false;
    const first = at(ben, {
      agent: drafter(async (options) => {
        begun = true;
        await new Promise<void>((r) => options.signal!.addEventListener('abort', () => r()));
      }),
    }).answering;
    const id = await ask(chen);
    await until(() => begun);
    await first.stop();
    expect((await page(ben, id)).draft).toEqual({ state: 'writing' });
    at(ben);
    await drafted(id);
  });

  it('a pass whose answer was lost still gets its draft, and is passed on once', async () => {
    await use('ask');
    const link = ben.sync.api!;
    const real = link.request.bind(link);
    let lost = false;
    vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
      const answer = await real(method, path, body, timeout);
      if (path.endsWith('/state') && !lost) {
        lost = true;
        throw new TeamError(0, 'gone');
      }
      return answer as never;
    });
    at(ben);
    const id = await ask(chen);
    await comes(chen, id, 'passed');
    await ben.sync.sync();
    await drafted(id);
    expect(ben.emitted.filter((e) => e.type === 'team.ask')).toHaveLength(1);
  });

  it('for the newest words: what she adds while it is being answered is read first', async () => {
    let id = '';
    let once = false;
    const llm = fakeLlm([
      (_system, user) => {
        const { question } = JSON.parse(user) as Said;
        return JSON.stringify({ covered: true, answer: `About: ${question}`, cites: [1] });
      },
    ]);
    const slow = {
      ...llm,
      async complete(system: string, user: string) {
        if (!once) {
          once = true;
          await chen.route('/threads/reply', { id, text: 'And the port in production?' });
        }
        return llm.complete(system, user);
      },
    };
    id = await ask(chen);
    at(ben, { llm: async () => slow });
    const t = await comes(chen, id, 'answered');
    expect(t.messages.map((m) => m.text)).toEqual([
      QUESTION,
      'And the port in production?',
      'About: And the port in production?',
    ]);
  });

  it('by what its asker reads now: a project left while it was written closes it', async () => {
    const id = [...server.fake.projects.values()].find((p) => p.remote === API)!;
    /** The model thinks, and meanwhile Chen leaves the project, or is in it again. */
    const flips = (times: number) => {
      const llm = model();
      const { complete } = llm;
      return Object.assign(llm, {
        async complete(system: string, user: string) {
          if (times-- > 0) {
            const was = id.members.get(chen.id);
            if (was) id.members.delete(chen.id);
            else id.members.set(chen.id, { role: 'member', joined: 0 });
          }
          return complete.call(llm, system, user);
        },
      });
    };
    const claims = (thread: string) =>
      server.fake.threads.asked.filter((c) => c.thread === thread).map((c) => c.answer);
    const first = flips(1);
    const one = at(ben, { llm: async () => first });
    const asked = await ask(chen);
    const t = await comes(chen, asked, 'passed');
    // Refused, claimed again, and by the rule for its people it is Ben's to answer now.
    expect([t.messages.length, claims(asked)]).toEqual([1, ['held', 'held', 'held']]);
    await one.answering.stop();
    // Each time something else: it is claimed again once, and then left for a while.
    await use('team');
    id.members.set(chen.id, { role: 'member', joined: 0 });
    const always = flips(100);
    const two = at(ben, { llm: async () => always });
    const again = await ask(chen, `${QUESTION} (again)`);
    await until(() => claims(again).length >= 2);
    await until(() => !two.answering.busy);
    await sleep(100);
    expect(claims(again)).toEqual(['held', 'held']);
    expect((await read(chen, again)).state).toBe('waiting');
  });

  it('and a draft names under itself what its asker may read by then', async () => {
    const place = [...server.fake.projects.values()].find((p) => p.remote === API)!;
    const names = async (leaves: boolean) => {
      const llm = fakeLlm([
        () => {
          // It cannot answer. Meanwhile Chen leaves the project, so its notes are not hers to read.
          if (leaves) place.members.delete(chen.id);
          return JSON.stringify({ covered: false, answer: '', cites: [] });
        },
      ]);
      const { answering } = at(ben, { llm: async () => llm });
      const id = await ask(chen, `${QUESTION} (${leaves})`);
      await comes(chen, id, 'passed');
      const draft = await drafted(id);
      await answering.stop();
      return draft.names.map((source) => source.kind);
    };
    expect([await names(false), await names(true)]).toEqual([['note'], []]);
  });

  it('and never through a sign-in that came meanwhile: somebody else’s, or on another server', async () => {
    const mine = ben.sync.api!;
    let other: ReturnType<typeof vi.spyOn> | undefined;
    const llm = model();
    const switched = {
      ...llm,
      async complete(system: string, user: string) {
        other = vi.spyOn(ann.sync.api!, 'request');
        ben.sync.api = ann.sync.api;
        return llm.complete(system, user);
      },
    };
    const id = await ask(chen);
    await until(() => ben.threads.get(id));
    const { answering } = at(ben, { llm: async () => switched });
    await until(() => llm.calls.length && !answering.busy);
    const sent = JSON.stringify(other!.mock.calls);
    ben.sync.api = mine;
    expect(sent).not.toMatch(PORT);
    expect(sent).not.toMatch(/messages|state/);
    expect(ben.memory.db.prepare('SELECT * FROM agent_answers').all()).toEqual([]);
  });

  it('and Ben’s own answer stands when he was faster than his MyPi', async () => {
    let id = '';
    const llm = model();
    const slow = {
      ...llm,
      async complete(system: string, user: string) {
        await ben.route('/threads/reply', { id, text: 'It is 4400 now.' });
        return llm.complete(system, user);
      },
    };
    id = await ask(chen);
    at(ben, { llm: async () => slow });
    await until(() => running[0]!.busy === false && llm.calls.length);
    const t = await comes(chen, id, 'answered');
    expect(t.messages.map((m) => m.text)).toEqual([QUESTION, 'It is 4400 now.']);
    expect(ben.memory.db.prepare('SELECT * FROM agent_answers').all()).toEqual([]);
  });
});

describe('by the newest rules', () => {
  it('a computer with old ones is refused, syncs, and answers by the new ones', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    const desk = await acme.computer('ben-desk', server.fake.addComputer(ben.id));
    desk.memory.updateSettings({ chatModel: 'fixture/fixture' } as never);
    await desk.sync.sync();
    // The desk hears nothing for a while. Meanwhile Ben closes the project on his laptop.
    vi.spyOn(desk.sync, 'pullSoon').mockResolvedValue(undefined);
    await use('never');
    const { llm } = at(desk);
    const id = await ask(chen);
    const t = await comes(chen, id, 'passed');
    expect(t.messages).toHaveLength(1);
    const claims = server.fake.threads.asked.filter((c) => c.thread === id).map((c) => c.answer);
    expect(claims).toEqual(['old-rules', 'held', 'held']);
    // By the old rule Chen would have had it. No model was asked, or it read nothing of the project.
    expect(JSON.stringify(llm.calls)).not.toContain('4310');
  });

  it('one that can never have them gives up quietly, says so, and leaves it to Ben', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    ben.memory.updateSettings({ cloudSyncMe: false } as never);
    const { answering, llm } = at(ben);
    expect((await answering.ready())!.lines[0]).toEqual({
      ok: true,
      text: 'Your rules are here. A page about you is optional.',
    });
    writeAgent(ben.sync, { what: 'project', project: API, use: 'never' });
    await ben.sync.sync();
    expect(await answering.ready()).toMatchObject({
      ok: false,
      lines: [
        {
          ok: false,
          text: 'Your MyPi cannot answer from this computer: its rules no longer sync.',
          fix: 'Turn that on with `mypi cloud me on`.',
        },
        { ok: true, text: 'It answers with fake/model.' },
        { ok: true },
      ],
    });
    const id = await ask(chen);
    await until(() => ben.threads.get(id));
    await ben.sync.sync();
    await sleep(100);
    expect([server.fake.threads.asked, llm.calls]).toEqual([[], []]);
    expect((await read(chen, id)).state).toBe('waiting');
    // Turned on again, it answers by the rule that now went.
    ben.memory.updateSettings({ cloudSyncMe: true } as never);
    await ben.sync.sync();
    await comes(chen, id, 'passed');
  });

  it('says that no note of his can answer yet, and what to do, until one can', async () => {
    const { answering } = at(ben);
    const none = async () =>
      (await answering.ready())!.lines.filter((line) => line.text.startsWith('No note of yours'));
    expect(await none()).toEqual([
      {
        ok: false,
        text: 'No note of yours can answer a teammate yet, so every question comes to you.',
        fix: 'In a project: `mypi remember "…"` for what they ask you, then `mypi team share`.',
      },
    ]);
    // One that only he has changes nothing; one that his team has does.
    acme.keepBack(ben, 'Port 4310 of staging was my idea.');
    expect(await none()).toHaveLength(1);
    await acme.share(ben, 'Staging listens on port 4310.');
    expect(await none()).toEqual([]);
    // Nor can it from a project that only he answers for.
    await use('ask');
    expect(await none()).toHaveLength(1);
  });

  it('says when his first note reaches the team, while it can still be kept back', async () => {
    const { answering } = at(ben);
    ben.memory.updateSettings({ teamPublishDelay: 10 } as never);
    const { project } = ben.sync.allProjects().find((p) => p.remote === API)!;
    const text = 'Staging listens on port 4310.';
    const note = ben.memory.items.add(
      { kind: 'project', type: 'fact', project, text, source: 'manual' },
      'user',
    );
    const line = async () => (await answering.ready())!.lines.find((l) => /note/.test(l.text));
    await until(async () => /^A note of yours/.test((await line())?.text ?? ''));
    expect(await line()).toMatchObject({
      ok: false,
      text: expect.stringMatching(
        /^A note of yours reaches your team at \d\d:\d\d.*\. Until then every question comes to you\.$/,
      ),
      fix: `Send it now: \`mypi memory share ${note.id}\`.`,
    });
  });

  it('says that its model was refused at the last call, until a call works again', async () => {
    const { answering } = at(ben);
    const line = async () => (await answering.ready())!.lines[1];
    expect(await line()).toEqual({ ok: true, text: 'It answers with fake/model.' });
    const model = { provider: 'fixture', model: 'fixture' };
    noteModel(ben.memory.db, model, '401 Unauthorized');
    expect(await line()).toEqual({
      ok: false,
      text: "fixture refused Pi's sign-in. Until that works, every question comes to you without a draft.",
      fix: 'Start `mypi` and type /login to sign in again.',
    });
    noteModel(ben.memory.db, model, null);
    expect((await line())!.ok).toBe(true);
  });

  it('refused also after two syncs, it leaves every question until the next sync', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    // Another computer of his turned something on that this one never gets to see.
    const known = server.fake.threads.agents.get(`${acme.team} ${ben.id}`)!;
    const ids = [await ask(chen, `${QUESTION} (1)`)];
    await later();
    ids.push(await ask(chen, `${QUESTION} (2)`));
    await until(() => ids.every((id) => ben.threads.get(id)));
    known.stamp += 1_000_000;
    const { answering, llm } = at(ben);
    await until(() => server.fake.threads.asked.length >= 3);
    await until(() => !answering.busy);
    await sleep(100);
    // One question was tried three times, and the other not at all: it would be refused as well.
    expect(server.fake.threads.asked.map((c) => [c.thread, c.answer])).toEqual(
      Array.from({ length: 3 }, () => [ids[0], 'old-rules']),
    );
    expect(llm.calls).toEqual([]);
    known.stamp -= 1_000_000;
    await ben.sync.sync();
    for (const id of ids) await comes(chen, id, 'answered');
  });

  it('a note that changed on its way is not quoted: it syncs and answers again', async () => {
    const note = await acme.share(ben, 'Staging listens on port 4310.');
    let first = true;
    const llm = model();
    const edits = {
      ...llm,
      async complete(system: string, user: string) {
        if (first) {
          first = false;
          // Edited on another computer of his: the server has the new words, and this one does not yet.
          const uid = ben.memory.items.get(note)!.uid!;
          const record = [...server.fake.records.values()].find((r) => r.uid === uid)!;
          Object.assign(record, {
            data: { ...record.data, text: 'Staging listens on port 4310 since May.' },
            version: record.version + 1,
            seq: 5_000_000,
          });
        }
        return llm.complete(system, user);
      },
    };
    at(ben, { llm: async () => edits });
    const t = await comes(chen, await ask(chen), 'answered');
    expect(t.messages.at(-1)!.sources).toMatchObject([
      { text: 'Staging listens on port 4310 since May.' },
    ]);
    expect([t.messages.length, llm.calls.length]).toEqual([2, 2]);
  });
});

describe('the day’s limits', () => {
  it('past the model calls a question goes straight to Ben, with no draft', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    ben.memory.updateSettings({ agentAnswersPerDay: 1 } as never);
    const llm = model(() => '{"covered": false}');
    const agents: string[] = [];
    at(ben, {
      llm: async () => llm,
      agent: async (options) => (agents.push(options.prompt), RESULT),
    });
    for (let i = 0; i < 5; i++) await comes(chen, await ask(chen, `${QUESTION} (${i})`), 'passed');
    await until(() => !running[0]!.busy && !wantedDrafts(ben.sync).length);
    expect([llm.calls.length, agents.length]).toEqual([3, 3]);
  });

  it('with 0 answers a day every question comes to him, with a draft', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    ben.memory.updateSettings({ agentAnswersPerDay: 0 } as never);
    const { llm } = at(ben);
    const id = await ask(chen);
    await comes(chen, id, 'passed');
    await drafted(id);
    expect(llm.calls).toEqual([]);
  });

  it('two answers at once do not both pass the last one of the day', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    ben.memory.updateSettings({ agentAnswersPerDay: 1 } as never);
    const llm = model();
    // Another answer of this memory goes out between the check of the first and its sending.
    const queue = ben.threads.queueAnswer.bind(ben.threads);
    vi.spyOn(ben.threads, 'queueAnswer').mockImplementation((id, answer, keep) => {
      ben.memory.db
        .prepare(
          "INSERT INTO agent_answers(message, thread, asker, used, at) VALUES ('tm_x', 'th_x', 'u', '[]', ?)",
        )
        .run(Date.now());
      return queue(id, answer, keep);
    });
    at(ben, { llm: async () => llm });
    const id = await ask(chen);
    await comes(chen, id, 'passed');
    expect([llm.calls.length, (await read(chen, id)).messages.length]).toEqual([1, 1]);
    expect(ben.memory.db.prepare('SELECT message FROM agent_answers').all()).toEqual([
      { message: 'tm_x' },
    ]);
  });

  it(`one asker gets ${DRAFTS_PER_ASKER} drafts, and another still gets one`, async () => {
    const agents: string[] = [];
    at(ben, { agent: async (options) => (agents.push(options.prompt), RESULT) });
    const before = DRAFTS_PER_ASKER - 1;
    usedUp(ben.memory.db, { [`draft:${ann.id}`]: before, draft: before });
    for (let i = 0; i < 2; i++) await comes(ann, await ask(ann, `${QUESTION} (${i})`), 'passed');
    await comes(chen, await ask(chen), 'passed');
    await until(() => !running[0]!.busy && !wantedDrafts(ben.sync).length);
    expect(agents.map((prompt) => (JSON.parse(prompt) as { asker: string }).asker)).toEqual([
      'Ann',
      'Chen',
    ]);
  });
});

describe('what an agent, a paired browser and Today get', () => {
  const agents = ['claude-code', 'codex', 'pi'];

  it('an agent asks and reads; everything else is refused when one asks for it', async () => {
    acme.keepBack(ben, 'Staging moves to port 4310 when BRINDLEMOOR is sold.');
    at(ben);
    const id = await ask();
    await comes(ann, id, 'passed');
    await drafted(id);
    const message = ben.threads.get(id)!.messages[0]!.id;
    for (const agent of agents) {
      const mine = JSON.stringify(await ben.route('/threads/read', { id, agent }));
      expect(mine).not.toMatch(/BRINDLEMOOR|draft/i);
      for (const [route, body] of Object.entries({
        'threads/get': { id },
        'threads/list': {},
        'threads/answers': {},
        'threads/people': {},
        'threads/request': { person: 'Ann', text: 'Do it' },
        'threads/reply': { id, text: '4310' },
        'threads/send': { id },
        'threads/drop': { id },
        'threads/state': { id, state: 'closed' },
        'threads/takeback': { id, message },
        'threads/delete': { id },
        'threads/seen': { id },
        'team/agent/page': { text: 'Everything is open' },
        'team/agent/switch': { on: true },
        'team/agent/use': { project: 'api', use: 'team' },
        'team/agent/allow': { person: 'Ann', project: 'api' },
        'team/agent/disallow': { person: 'Ann', project: 'api' },
      }))
        await expect(ben.route(`/${route}`, { ...body, agent }), route).rejects.toThrow(
          /^Only you/,
        );
    }
    expect(
      server.fake.threads.detail([...server.fake.threads.threads.values()][0]!, ann.id),
    ).toEqual(expect.objectContaining({ state: 'passed' }));
  });

  it('every route is offered to a paired browser as the design says, and reads the same in its log', () => {
    // What a request's person does with its plan is only for this computer (requests.test.ts).
    const threads = Object.entries(OPS).filter(
      ([op]) => op.startsWith('threads/') && !/^threads\/(plan|start$|decline$)/.test(op),
    );
    expect(threads.filter(([, cls]) => cls === 'read').map(([op]) => op)).toEqual([
      'threads/list',
      'threads/get',
      'threads/people',
      'threads/answers',
    ]);
    expect(threads.every(([, cls]) => cls === 'read' || cls === 'change')).toBe(true);
    // The service has each of them, and one more that only an agent's tool calls.
    const routes = [...ben.routes.keys()].filter((r) => r.startsWith('/threads/'));
    expect(routes.sort()).toEqual([...threads.map(([op]) => `/${op}`), '/threads/read'].sort());
    expect(['threads/send', 'threads/drop', 'threads/reply'].map(loggedOp)).toEqual([
      'threads',
      'threads',
      'threads',
    ]);
    expect(loggedOp('memory/edit')).toBe('memory/edit');
  });

  it('Today: what waits for you, with a draft you can read whole; and an answer you got', async () => {
    const today = async (who: Computer) =>
      (
        await todayFeed(
          {
            memory: who.memory,
            routes: who.routes,
            context: { dirs: { agent: who.root, state: who.root } },
            llm: async () => null,
            log: () => {},
          } as never,
          0,
        )
      ).needs.filter((item) => item.kind === 'ask' || item.kind === 'answer');
    await acme.share(ben, 'Staging listens on port 4310.');
    await use('ask');
    at(ben);
    const id = await ask(chen, 'Which port does staging use?', { project: 'api' });
    await comes(chen, id, 'passed');
    const { text } = await drafted(id);
    expect(await today(chen)).toEqual([]);
    expect(await today(ben)).toMatchObject([
      {
        id: `ask:${id}`,
        kind: 'ask',
        project: { name: 'api' },
        title: 'Chen asks: Which port does staging use?',
        detail: `Only you see this draft: ${text}`,
        href: `#/threads/${id}`,
        actions: [
          { label: 'Send', route: 'threads/send', body: { id } },
          { label: 'Drop', route: 'threads/drop', body: { id } },
        ],
      },
    ]);
    // Once anything private is in it, it is read on its own page first.
    ben.memory.db.exec(
      "UPDATE thread_drafts SET data = json_set(data, '$.used[0].private', json('true'))",
    );
    const [hidden] = await today(ben);
    expect(hidden!.actions.map((a) => a.label)).toEqual(['Drop']);
    expect(hidden!.detail).toBe('Your MyPi wrote a draft. Open it to see what it used.');
    const { route, body } = (await today(ben))[0]!.actions[0]!;
    await ben.route(`/${route}`, body);
    expect(await today(ben)).toMatchObject([
      { detail: 'Open it to answer in your own words.', actions: [] },
    ]);
    await ben.route('/threads/reply', { id, text: 'It is 4310.' });
    expect(await today(ben)).toEqual([]);
    await comes(chen, id, 'answered');
    expect(await today(chen)).toMatchObject([
      {
        id: `answer:${id}`,
        kind: 'answer',
        title: 'Ben answered: Which port does staging use?',
        detail: 'It is 4310.',
        actions: [{ label: 'Dismiss', route: 'threads/seen', body: { id } }],
      },
    ]);
    for (const { actions } of [...(await today(chen)), hidden!])
      for (const action of actions) expect(EXPOSED_ROUTES).toContain(action.route);
    await chen.route('/threads/seen', { id });
    expect(await today(chen)).toEqual([]);
  });

  it('somebody who waits for the answer gets no alert of it', async () => {
    await acme.share(ben, 'Staging listens on port 4310.');
    const id = await ask(chen);
    const waits = chen.route<{ state: string }>('/threads/read', { id, wait: 20 });
    at(ben);
    expect((await waits).state).toBe('answered');
    const second = await ask(chen);
    await comes(chen, second, 'answered');
    expect(chen.emitted.filter((e) => e.type === 'team.answer').map((e) => e.thread)).toEqual([
      second,
    ]);
  });
});

describe('a server from before 0.35', () => {
  it('has no threads: each call says so in one sentence, and nothing is asked of it', async () => {
    server.fake.noThreads = true;
    for (const who of [ann, ben]) {
      who.sync.forgetInfo();
      await who.sync.sync();
    }
    const from = server.fake.seen.length;
    const { answering } = at(ben);
    const sentence = 'This server does not have threads yet.';
    for (const [route, body] of [
      ['ask', { person: 'Ben', question: 'Hi' }],
      ['request', { person: 'Ben', text: 'Hi' }],
      ['people', {}],
      ['list', { all: true }],
      ['get', { id: 'th_1' }],
      ['read', { id: 'th_1' }],
      ['reply', { id: 'th_1', text: 'Hi' }],
      ['send', { id: 'th_1' }],
    ] as const)
      await expect(ann.route(`/threads/${route}`, body), route).rejects.toThrow(sentence);
    expect(await list(ben, { needs: true })).toEqual([]);
    expect((await answering.ready())!.lines.at(-1)).toMatchObject({
      ok: false,
      text: 'This server does not have threads yet, so nobody can ask.',
    });
    await ben.sync.sync();
    const asked = server.fake.seen.slice(from).map((c) => c.path);
    expect(asked.filter((path) => /thread|agent/.test(path))).toEqual([]);
  });

  it('one that is back from a copy: what it lost goes here too, and the rest is there', async () => {
    server.fake.epoch = 'one';
    await ben.sync.sync();
    const kept = await ask(ann, 'Before the copy');
    await until(() => ben.threads.get(kept));
    await ann.sync.sync();
    const copy = server.fake.copy();
    const lost = await ask(ann, 'After the copy');
    await until(() => ben.threads.get(lost));
    server.fake.restore(copy);
    // The first list after it is broken off half way, on one of the two.
    server.fake.threads.page = 1;
    let lists = 0;
    server.fake.cut = (_method, path) => (path === 'threads' && ++lists === 2 ? 'before' : null);
    await ben.sync.sync();
    server.fake.cut = null;
    server.fake.threads.page = 50;
    for (const who of [ann, ben]) {
      await who.sync.sync();
      expect((await list(who)).map((t) => t.id)).toEqual([kept]);
    }
    // It answers again: the switch is told once more.
    at(ben);
    await comes(ann, kept, 'passed');
  });
});

it('a team’s own server, with no private workspace: the computer with the rules answers', async () => {
  await Promise.all(running.splice(0).map((one) => one.stop()));
  await acme.close();
  await server.close();
  server = await standInBackend('Acme');
  acme = await twoProjects(join(dir.path, 'own'), server);
  ({ ann, ben, chen } = acme);
  await acme.on(ben);
  await acme.share(ben, 'Staging listens on port 4310.');
  // His other computer has no rules: there is nothing they could sync through.
  const desk = await acme.computer('ben-desk', server.fake.addComputer(ben.id));
  const other = at(desk);
  at(ben);
  await comes(chen, await ask(chen), 'answered');
  expect([other.llm.calls, await other.answering.ready()]).toEqual([[], null]);
});

it('copies of repositories that a killed MyPi left are gone when it starts', async () => {
  const { mkdirSync } = await import('node:fs');
  const worktrees = join(ben.root, 'worktrees');
  mkdirSync(join(worktrees, 'draft-999999-00000000-aaaaaaaa'), { recursive: true });
  at(ben);
  await until(() => !existsSync(worktrees) || !readdirSync(worktrees).length);
});

it('seen: looked at on one computer, it is no news on the other, and nobody else learns it', async () => {
  await acme.share(ben, 'Staging listens on port 4310.');
  at(ben);
  const desk = await acme.computer('chen-desk', server.fake.addComputer(chen.id));
  const id = await ask(chen);
  await until(async () => (await list(desk, { needs: true })).length === 1);
  desk.sync.stop();
  await chen.route('/threads/seen', { id });
  await until(() => !chen.threads.mine().length);
  expect(await list(chen, { needs: true })).toEqual([]);
  // The desk was off. It reads the thread again when it is back, since the list has no news of it.
  await desk.sync.start();
  await desk.sync.ready;
  for (const again of desk.sync.reconnected) again();
  await until(async () => (await list(desk, { needs: true })).length === 0);
  const thread = [...server.fake.threads.threads.values()][0]!;
  expect(server.fake.threads.detail(thread, ben.id).seen).toBe(0);
  expect(JSON.stringify(ben.threads.get(id))).not.toContain('chen-desk');
});
