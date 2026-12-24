// 0.35 (STEP3 A5, A6): threads on two people's computers, through a server. This file runs against the
// stand-in server here and against the real one in its own repository. Who answers, and with what, is
// in tests/app/answering.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamError, type TeamApi } from '@mypi/team';
import type { ThreadPeople } from '@mypi/shared';
import { startBackend, type Backend } from '../helpers/backend.js';
import {
  API,
  list,
  page,
  read,
  refusal,
  twoProjects,
  until,
  WEB,
  type Computer,
  type TwoProjects,
} from '../helpers/two-projects.js';
import { tempDir } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Backend;
let acme: TwoProjects;
let ann: Computer;
let ben: Computer;
beforeEach(async () => {
  dir = await tempDir('mypi-threads-');
  server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
  acme = await twoProjects(dir.path, server);
  ({ ann, ben } = acme);
  await acme.on(ben);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await acme.close();
  await server.close();
  await dir.cleanup();
});
const ask = (question = 'Which port does staging use?', body: Record<string, unknown> = {}) =>
  ann.route<{ id: string; sent: boolean }>('/threads/ask', { person: 'Ben', question, ...body });
/** Ben's MyPi answers, as the loop of the background service does it. */
async function answers(id: string, text = 'It listens on 4310.') {
  await ben.threads.claim(id);
  const row = ben.threads.queueAnswer(id, { text, sources: [{ kind: 'page' }] }, () => true)!;
  return ben.threads.send(row);
}
/** The server is gone for one computer: calls fail `before` they reach it, or `after`. */
function cut(who: Computer, when: 'before' | 'after', only: RegExp = /./) {
  const link = who.sync.api as TeamApi;
  const real = link.request.bind(link);
  const calls: string[] = [];
  const spy = vi.spyOn(link, 'request').mockImplementation(async (method, path, body, timeout) => {
    if (!only.test(`${method} ${path}`)) return real(method, path, body, timeout) as never;
    calls.push(`${method} ${path}`);
    if (when === 'after') await real(method, path, body, timeout);
    throw new TeamError(0, "Can't reach the team server.");
  });
  return { calls, back: () => spy.mockRestore() };
}
const waiting = (who: Computer) => who.threads.mine().map((row) => row.op);
const alerts = (who: Computer) =>
  who.emitted.filter((e) => ['team.ask', 'team.answer', 'team.unsent'].includes(e.type));

describe('a question', () => {
  it('reaches the teammate’s computer at once, and nobody else’s', async () => {
    const { id, sent } = await ask('Which port does staging use?\nI need it today.');
    expect(sent).toBe(true);
    expect(id).toMatch(/^th_[\w-]{24}$/);
    const there = await until(async () => (await list(ben)).find((t) => t.id === id));
    expect(there).toMatchObject({
      kind: 'ask',
      state: 'waiting',
      title: 'Which port does staging use?',
      mine: false,
      with: { id: ann.id, name: 'Ann' },
      team: { id: acme.team, name: 'Acme' },
      project: null,
      words: 'Your MyPi is looking at it.',
      sending: false,
      notSent: null,
      draft: null,
    });
    expect(await page(ann, id)).toMatchObject({
      mine: true,
      with: { id: ben.id, name: 'Ben' },
      words: "Asking Ben's MyPi.",
      messages: [
        {
          by: 'You',
          text: 'Which port does staging use?\nI need it today.',
          sending: false,
          canTakeBack: false,
        },
      ],
      quotes: [],
      draft: null,
    });
    for (const other of [acme.chen, acme.dara]) {
      await other.sync.sync();
      expect(await list(other)).toEqual([]);
      expect(await refusal(page(other, id))).toContain('No such thread');
    }
  });

  it('comes back answered, with its sources, and both hear of it', async () => {
    await ben.route('/team/agent/page', { text: 'I own\n- The API and its staging port' });
    await ben.sync.sync();
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    expect(await answers(id)).toBe('sent');
    const got = await until(async () => {
      const t = await page(ann, id);
      return t.state === 'answered' && t;
    });
    expect(got).toMatchObject({ words: 'Answered.', unread: true, needsYou: false });
    expect(got.messages.at(-1)).toMatchObject({
      by: "Ben's MyPi",
      mine: false,
      text: 'It listens on 4310.',
      sources: [{ kind: 'page' }],
    });
    expect((await page(ben, id)).messages.at(-1)).toMatchObject({ by: 'Your MyPi', mine: true });
    expect(alerts(ann)).toMatchObject([
      { type: 'team.answer', thread: id, message: 'Ben answered.' },
    ]);
    expect(alerts(ben)).toEqual([]);
  });

  it('goes on: she writes again, Ben answers himself, takes it back, and either ends it', async () => {
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    await ben.threads.claim(id);
    await ben.threads.pass(id);
    expect(alerts(ben)).toMatchObject([
      { type: 'team.ask', message: 'Ann asks your MyPi a question it passed to you.' },
    ]);
    const passed = await until(async () => {
      const t = await page(ann, id);
      return t.state === 'passed' && t;
    });
    expect(passed.words).toBe("I've passed this to Ben.");
    await ann.route('/threads/reply', { id, text: 'In production, I mean.' });
    await until(() => ben.threads.get(id)?.state === 'waiting');
    await ben.route('/threads/reply', { id, text: 'Then it is 80.' });
    const answered = await until(async () => {
      const t = await page(ann, id);
      return t.state === 'answered' && t;
    });
    const mine = answered.messages.at(-1)!;
    expect(mine).toMatchObject({ by: 'Ben', via: 'person', text: 'Then it is 80.', sources: [] });
    // He takes it back: it waits for him again, and she no longer reads it.
    await ben.route('/threads/takeback', { id, message: mine.id });
    await until(() => ann.threads.get(id)?.state === 'passed');
    expect((await page(ann, id)).messages.map((m) => m.text)).not.toContain('Then it is 80.');
    expect(await list(ben, { needs: true })).toMatchObject([{ id, needsYou: true }]);
    // The first message is the thread: it is deleted, not taken back.
    const [first] = (await page(ann, id)).messages;
    expect(await refusal(ann.route('/threads/takeback', { id, message: first!.id }))).toContain(
      'The thread begins with this message.',
    );
    expect(
      await refusal(ann.route('/threads/takeback', { id, message: answered.messages[1]!.id })),
    ).toBe('it was taken');
    await ann.route('/threads/state', { id, state: 'closed' });
    await until(() => ben.threads.get(id)?.state === 'closed');
    expect(await refusal(ben.route('/threads/reply', { id, text: 'One more' }))).toContain(
      'closed',
    );
    expect((await page(ben, id)).messages.map((m) => m.text)).not.toContain('One more');
  });

  it('is deleted for both, also on a computer that was off', async () => {
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    ben.sync.stop();
    await ann.route('/threads/delete', { id });
    expect(await list(ann)).toEqual([]);
    expect(ben.memory.db.prepare('SELECT id FROM threads').all()).toHaveLength(1);
    await ben.sync.start();
    await ben.sync.ready;
    for (const table of ['threads', 'thread_messages', 'thread_outbox'])
      expect(ben.memory.db.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
  });

  it('names a project by its name or its address; another team’s or your own is refused', async () => {
    const about = async (project: string) =>
      (await page(ann, (await ask('Which port?', { project })).id)).project;
    // She is not in it, and nothing says whether the server knows it.
    expect(await about(API)).toEqual({ key: API, name: API });
    expect(await about('github.com/acme/none')).toMatchObject({ key: 'github.com/acme/none' });
    // Ben's computer reads the key only of a project he is in.
    await until(async () => (await list(ben)).length === 2);
    expect((await list(ben)).map((t) => t.project?.name ?? null).sort()).toEqual(['api', null]);
    // She is in web and he is not: he would not know what it is about.
    expect(await refusal(ask('Which colour?', { project: 'web' }))).toBe(
      'Ben is not in that project. Choose another, or leave it out.',
    );
    expect(await refusal(ask('Which port?', { project: 'api' }))).toBe(
      'No project called api is here.',
    );
    await acme.as('ann', 'POST', 'projects', { name: 'diary', remote: 'github.com/ann/diary' });
    await ann.sync.sync();
    expect(await refusal(ask('Which port?', { project: 'github.com/ann/diary' }))).toBe(
      'diary is not a project of Acme.',
    );
    expect(await list(ann)).toHaveLength(2);
  });
});

describe('what cannot be sent', () => {
  it('is told at once in the server’s words, and leaves nothing behind', async () => {
    expect(await refusal(ann.route('/threads/ask', { person: 'Chen', question: 'Hello?' }))).toBe(
      "Chen's MyPi is not answering in this team yet. Chen turns it on with `mypi team agent on`.",
    );
    await acme.on(ben, { work: false });
    expect(await refusal(ann.route('/threads/request', { person: 'Ben', text: 'Add it' }))).toBe(
      "Ben's MyPi does not take on work in this team.",
    );
    const token = ['ghp', 'abcdefghij0123456789'].join('_');
    expect(await refusal(ask(`Is ${token} still used?`))).toBe(
      'Not sent: it seems to contain an API key or token.',
    );
    expect(await refusal(ann.route('/threads/ask', { person: 'Eve', question: 'Hi' }))).toContain(
      'Nobody in Acme is called Eve.',
    );
    expect(await refusal(ann.route('/threads/ask', { person: 'Ann', question: 'Hi' }))).toBe(
      'That is you. Name a teammate.',
    );
    expect([await list(ann), waiting(ann), alerts(ann)]).toEqual([[], [], []]);
    expect(ann.memory.db.prepare('SELECT * FROM thread_messages').all()).toEqual([]);
  });

  it('is told later when it was refused after she had left, and is not tried again', async () => {
    const off = cut(ann, 'before');
    const people = await refusal(ask());
    // Who is in the team was never asked, so she cannot be told more.
    expect(people).toContain('Your server cannot be reached now');
    off.back();
    await ann.route('/threads/people');
    const gone = cut(ann, 'before', /threads$/);
    const { id, sent } = await ask();
    expect(sent).toBe(false);
    expect(await page(ann, id)).toMatchObject({
      sending: true,
      words: 'On its way: it goes when your server answers.',
      messages: [{ sending: true }],
    });
    await acme.on(ben, { on: false });
    gone.back();
    await ann.sync.sync();
    expect(waiting(ann)).toEqual([]);
    const why =
      "Ben's MyPi is not answering in this team yet. Ben turns it on with `mypi team agent on`.";
    expect(await page(ann, id)).toMatchObject({
      words: 'Not sent.',
      notSent: { text: 'Which port does staging use?', why, whole: true },
    });
    expect(alerts(ann)).toMatchObject([
      { type: 'team.unsent', message: `Not sent to Ben: ${why}` },
    ]);
    // Looking at it does not lose it. Deleting it does, and the server hears nothing of that.
    await ann.route('/threads/seen', { id });
    await ann.sync.sync();
    expect(await list(ann, { needs: true })).toHaveLength(1);
    const quiet = cut(ann, 'before', /^DELETE/);
    await ann.route('/threads/delete', { id });
    expect([quiet.calls, await list(ann)]).toEqual([[], []]);
  });
});

describe('a server that goes away in the middle', () => {
  it('a question that never arrived goes later, and one whose answer was lost is there once', async () => {
    await ann.route('/threads/people');
    for (const when of ['before', 'after'] as const) {
      const gone = cut(ann, when, /^POST teams/);
      const { id, sent } = await ask(`Asked ${when}`);
      expect([sent, waiting(ann)]).toEqual([false, ['start']]);
      gone.back();
      await ann.sync.sync();
      expect(waiting(ann)).toEqual([]);
      await until(() => ben.threads.get(id));
    }
    expect((await list(ben)).map((t) => t.title).sort()).toEqual(['Asked after', 'Asked before']);
  });

  it('what is written meanwhile goes in its order', async () => {
    await ann.route('/threads/people');
    const gone = cut(ann, 'before');
    const { id } = await ask('First');
    await ann.route('/threads/reply', { id, text: 'Second' });
    await ann.route('/threads/reply', { id, text: 'Third' });
    // Never sent, so it goes without a trace.
    const third = (await page(ann, id)).messages.at(-1)!;
    await ann.route('/threads/takeback', { id, message: third.id });
    expect((await page(ann, id)).messages.map((m) => m.text)).toEqual(['First', 'Second']);
    gone.back();
    await ann.sync.sync();
    await until(() => ben.threads.get(id)?.messages.length === 2);
    expect(ben.threads.get(id)!.messages.map((m) => m.text)).toEqual(['First', 'Second']);
  });

  it('an answer whose reply was lost is there once, and counted once', async () => {
    await ben.route('/team/agent/page', { text: 'I own the API' });
    await ben.sync.sync();
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    const gone = cut(ben, 'after', /messages$/);
    expect(await answers(id)).toBe('waits');
    gone.back();
    await ben.sync.sync();
    expect(waiting(ben)).toEqual([]);
    await until(() => ann.threads.get(id)?.state === 'answered');
    expect(ann.threads.get(id)!.messages).toHaveLength(2);
  });

  it('an answer that comes too late is dropped with its count: somebody else was faster', async () => {
    await ben.route('/team/agent/page', { text: 'I own the API' });
    await ben.sync.sync();
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    await ben.threads.claim(id);
    const gone = cut(ben, 'before', /messages$/);
    const row = ben.threads.queueAnswer(
      id,
      { text: 'It is 4310.', sources: [{ kind: 'page' }] },
      (message) => {
        ben.memory.db
          .prepare(
            'INSERT INTO agent_answers(message, thread, asker, used, at) VALUES (?, ?, ?, ?, 1)',
          )
          .run(message, id, ann.id, '[]');
        return true;
      },
    )!;
    expect(await ben.threads.send(row)).toBe('waits');
    // Ben answers on the dashboard, or on another computer.
    await acme.as('ben', 'POST', `threads/${id}/messages`, {
      id: `tm_${'b'.repeat(24)}`,
      text: 'It is 4400 now.',
      via: 'person',
    });
    gone.back();
    await ben.sync.sync();
    await until(() => ann.threads.get(id)?.state === 'answered');
    expect(ann.threads.get(id)!.messages.map((m) => m.text)).toEqual([
      'Which port does staging use?',
      'It is 4400 now.',
    ]);
    expect(ben.memory.db.prepare('SELECT * FROM agent_answers').all()).toEqual([]);
    // The person is told nothing: it was their MyPi's, and the question was answered.
    expect(alerts(ben)).toEqual([]);
  });

  it('a thread deleted while the server is away is gone here, and there once it is back', async () => {
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    const gone = cut(ann, 'before', /^DELETE/);
    expect(await ann.route('/threads/delete', { id })).toEqual({ sent: false });
    // The server still lists it: it does not come back.
    await ben.route('/threads/reply', { id, text: '4310' });
    await ann.threads.pull();
    expect(await list(ann)).toEqual([]);
    gone.back();
    await ann.sync.sync();
    await until(() => !ben.threads.get(id));
  });
});

it('what both do at once ends well: a thread deleted twice, and words to one that is gone', async () => {
  const { id } = await ask();
  await until(() => ben.threads.get(id));
  // Ben's computer hears nothing for a moment.
  const deaf = vi.spyOn(ben.threads, 'pull').mockResolvedValue(undefined);
  await ann.route('/threads/delete', { id });
  expect(await ben.route('/threads/delete', { id })).toEqual({ sent: true });
  deaf.mockRestore();
  const second = await ask('And which host?');
  await until(() => ben.threads.get(second.id));
  const gone = cut(ben, 'before');
  await ben.route('/threads/reply', { id: second.id, text: 'The new one.' });
  await ann.route('/threads/delete', { id: second.id });
  gone.back();
  await ben.sync.sync();
  expect([await list(ben), waiting(ben)]).toEqual([[], []]);
  expect(alerts(ben).at(-1)!.message).toBe('Not sent: that thread was deleted meanwhile.');
});

describe('who is signed in, and in which team', () => {
  it('a team you left shows and sends nothing of its threads', async () => {
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    // The team is gone from this computer before the server says what went with it.
    ben.sync.workspaces = ben.sync.workspaces.filter((w) => w.personal);
    expect([await list(ben), ben.threads.toAnswer()]).toEqual([[], []]);
    expect(await refusal(page(ben, id))).toContain('No such thread');
  });

  it('another account on this memory reads and sends nothing of the first one’s', async () => {
    await ann.route('/threads/people');
    const { id } = await ask();
    const gone = cut(ann, 'before', /messages$/);
    await ann.route('/threads/reply', { id, text: 'From Ann' });
    gone.back();
    const link = ann.sync.link!;
    const mine = ann.sync.api;
    ann.sync.link = { ...link, user: { ...link.user, id: acme.chen.id, name: 'Chen' } };
    ann.sync.api = acme.chen.sync.api;
    expect([await list(ann), waiting(ann)]).toEqual([[], []]);
    await ann.threads.flush();
    await ann.threads.pull();
    expect(await list(ann)).toEqual([]);
    ann.sync.link = link;
    ann.sync.api = mine;
    expect(waiting(ann)).toEqual(['message']);
    await ann.sync.sync();
    expect((await page(ann, id)).messages.map((m) => m.text)).toContain('From Ann');
  });

  it('two people of one thread on one memory: each reads it by their own numbers', async () => {
    // Ann has more changes behind her than Ben, so her number of their thread is higher than his.
    await acme.on(acme.chen);
    for (const question of ['One', 'Two', 'Three'])
      await ann.route('/threads/ask', { person: 'Chen', question });
    const { id } = await ask('Which port?');
    await until(() => ben.threads.get(id));
    expect(ann.threads.get(id)!.seq).toBeGreaterThan(ben.threads.get(id)!.seq);
    // Meanwhile Ben answers on a computer of his own, and then signs in on hers.
    await ben.route('/threads/reply', { id, text: 'It is 80.' });
    await until(() => ann.threads.get(id)?.state === 'answered');
    ann.sync.stop();
    await ben.route('/threads/reply', { id, text: 'On staging, that is.' });
    const link = ann.sync.link!;
    ann.sync.link = { ...link, user: { ...link.user, id: ben.id, name: 'Ben' } };
    ann.sync.api = ben.sync.api;
    // Before the first list he has looked at nothing of it by any number of his.
    ann.threads.look(ann.threads.get(id)!);
    expect(waiting(ann)).toEqual([]);
    await ann.threads.pull();
    const his = ann.threads.get(id)!;
    expect(his.messages.map((m) => m.text)).toContain('On staging, that is.');
    expect([his.seq, his.seen]).toEqual([ben.threads.get(id)!.seq, 0]);
  });

  it('the People list has each one once, by name, with what their MyPi takes', async () => {
    await acme.on(acme.chen, { answers: false });
    const { teams } = await ann.route<{ teams: ThreadPeople[] }>('/threads/people');
    expect(teams).toEqual([
      {
        team: { id: acme.team, name: 'Acme' },
        people: [
          { id: ann.id, name: 'Ann', you: true, on: false, answers: false, work: false },
          { id: ben.id, name: 'Ben', you: false, on: true, answers: true, work: true },
          { id: acme.chen.id, name: 'Chen', you: false, on: true, answers: false, work: true },
          { id: acme.dara.id, name: 'Dara', you: false, on: false, answers: false, work: false },
        ],
      },
    ]);
  });
});

describe('the switch and the rules, for the server', () => {
  const claimed = async (who: Computer, id: string) =>
    who.threads.claim(id).then(
      // The team's handbook may be on the list, which everyone reads.
      ({ reads }) => reads.filter((project) => [acme.api, acme.web].includes(project)),
      (error: TeamError) => error.code,
    );
  it('go at once with each change, so the newest computer may answer', async () => {
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    // No project of the team is one that both of them read.
    expect(await claimed(ben, id)).toEqual([]);
    // The rule itself is on its way: until the server has it, nobody answers by the old one.
    const held = vi.spyOn(ben.sync, 'push').mockResolvedValue(undefined);
    await ben.route('/team/agent/use', { project: 'api', use: 'never' });
    expect(await claimed(ben, id)).toBe('old-rules');
    held.mockRestore();
    await ben.sync.sync();
    expect(await claimed(ben, id)).toEqual([]);
    await ben.route('/team/agent/switch', { on: false });
    await ben.sync.sync();
    expect(await claimed(ben, id)).toBe('off');
    expect(waiting(ben)).toEqual([]);
  });

  it('are not sent for a team where nothing was ever chosen', async () => {
    const calls = cut(ann, 'before', /^PUT/).calls;
    await ann.route('/team/agent/page', { text: 'I own the web app' });
    await ann.sync.sync();
    expect(calls).toEqual([]);
  });
});

describe('“Keep this for the project”', () => {
  it('saves the sent words as a note of the team, at once, also when they read as personal', async () => {
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    ben.memory.updateSettings({ teamPublishDelay: 60 } as never);
    const text = 'I moved staging to 4310 in May, my own decision.';
    const { note } = await ben.route<{ note: { id: number } }>('/threads/send', {
      id,
      text,
      keep: true,
      project: 'api',
    });
    expect(ben.memory.items.get(note.id)).toMatchObject({
      text,
      type: 'fact',
      source: 'manual',
      share: 'shared',
    });
    await acme.chen.sync.sync();
    expect(
      acme.chen.memory.db.prepare('SELECT text, author, held FROM items WHERE text = ?').all(text),
    ).toEqual([{ text, author: ben.id, held: 0 }]);
    await until(() => ann.threads.get(id)?.state === 'answered');
  });

  it('is refused before anything is sent: no project, one of another team, a secret, or too long', async () => {
    await acme.as('ben', 'POST', 'projects', { name: 'diary', remote: 'github.com/ben/diary' });
    await ben.sync.sync();
    const { id } = await ask();
    await until(() => ben.threads.get(id));
    const keep = (body: Record<string, unknown>) =>
      refusal(ben.route('/threads/send', { id, text: '4310', keep: true, ...body }));
    expect(await keep({})).toBe('Say which project of this team to keep it in.');
    expect(await keep({ project: 'diary' })).toBe('diary is not a project of this team.');
    expect(await keep({ project: WEB })).toBe('Say which project of this team to keep it in.');
    expect(await keep({ project: 'api', text: 'x '.repeat(400) })).toContain('at most 600');
    const token = ['ghp', 'abcdefghij0123456789'].join('_');
    expect(await keep({ project: 'api', note: `Use ${token}` })).toContain('Not kept');
    expect(ben.threads.get(id)!.messages).toHaveLength(1);
    expect(ben.memory.items.list({ limit: 10 })).toEqual([]);
    // A short note for a long answer is taken.
    expect(await keep({ project: 'api', text: 'x '.repeat(400), note: 'Staging: 4310' })).toBe(
      'it was taken',
    );
  });
});

describe('while nobody answers', () => {
  it('after a minute it says so, with what that person shared where both are, and no more', async () => {
    const { chen } = acme;
    await acme.share(ben, 'Staging listens on port 4310.');
    await acme.share(ben, 'The proxy closes an idle connection after 60 seconds.');
    const hidden = await acme.share(ben, 'The staging port was 80 once.');
    await acme.share(chen, 'I think the staging port is 9999.');
    acme.keepBack(ben, 'The staging port moves in May.');
    await chen.sync.sync();
    chen.memory.db
      .prepare('UPDATE items SET hidden = 1 WHERE text LIKE ? AND author IS NOT NULL')
      .run('%once%');
    void hidden;
    const { id } = await chen.route<{ id: string }>('/threads/ask', {
      person: 'Ben',
      question: 'Which port does staging use?',
    });
    expect(await read(chen, id)).toMatchObject({ words: "Asking Ben's MyPi.", quotes: [] });
    chen.memory.db.prepare('UPDATE threads SET updated = updated - 60000').run();
    expect(await read(chen, id)).toMatchObject({
      words: "Waiting for Ben's computer.",
      quotes: [{ text: 'Staging listens on port 4310.', project: 'api' }],
    });
    // Ann shares no project with him, so there is nothing of his here.
    const other = await ask();
    ann.memory.db.prepare('UPDATE threads SET updated = updated - 60000').run();
    expect(await read(ann, other.id)).toMatchObject({
      words: "Waiting for Ben's computer.",
      quotes: [],
    });
  });
});
