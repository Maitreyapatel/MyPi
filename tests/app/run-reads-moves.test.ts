// 0.35 (STEP3 A9): the same for a chat that ends in a run, for what an agent writes into one, and for a
// project of his own that goes to the team while its runs are there.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ChatService } from '@mypi/assistant';
import { Board, TaskStore } from '@mypi/research';
import type { ChatDetail, ChatView, TaskView } from '@mypi/shared';
import { chatPlugin } from '../../apps/mypi/src/daemon/chat.js';
import { pushAll } from '../helpers/push.js';
import { git, gitRepo } from '../helpers/tmp.js';
import { until } from '../helpers/two-projects.js';
import {
  world,
  ben,
  repo,
  SECRET,
  marks,
  project,
  earlier,
  SPECS,
  told,
  heard,
  atWork,
  type AtWork,
  lessons,
  run,
} from '../helpers/run-reads.js';

describe('a chat whose words end in a run the team gets', () => {
  let chats: ChatService;
  let work: AtWork;
  /** What the model of a chat does, step by step: each answer it gets is in `heard`. */
  let steps: { name: string; arguments: Record<string, unknown> }[] = [];
  const LOOK = [
    { name: 'memory', arguments: { op: 'search', query: 'the score' } },
    { name: 'memory', arguments: { op: 'search', query: 'ABOUTMARK KEPTMARK HEREMARK' } },
    ...['map', 'browse', 'changes'].map((op) => ({ name: 'memory', arguments: { op } })),
    { name: 'research', arguments: { op: 'list' } },
    { name: 'research', arguments: { op: 'snapshot', run: 'hush' } },
    { name: 'research', arguments: { op: 'experts', text: 'score' } },
    { name: 'research', arguments: { op: 'home' } },
    { name: 'research', arguments: { op: 'team' } },
    { name: 'sessions', arguments: { op: 'list' } },
    { name: 'show', arguments: { source: 'run_metric', run: 'hush' } },
    { name: 'show', arguments: { source: 'notes_by_topic', scope: 'profile' } },
    { name: 'open', arguments: { page: 'project', scope: 'api' } },
  ];
  beforeEach(async () => {
    work = await atWork({
      agent: (_tools, request) => {
        heard.push(told(request));
        const last = request.messages.findLastIndex((m) => m.role === 'user');
        const step = request.messages.slice(last).filter((m) => m.role === 'tool').length;
        return steps[step] ? { toolCalls: [steps[step]] } : { text: 'Done.' };
      },
    });
    // The lines of notes the model may ask for one by one, though it was not told of them.
    const ids = ben.memory.db.prepare('SELECT id FROM items').all() as { id: number }[];
    steps = [...LOOK, ...ids.map(({ id }) => ({ name: 'memory', arguments: { op: 'get', id } }))];
    chats = chatPlugin(work.d);
  });
  afterEach(() => {
    chats.dispose();
    work.stopPump();
  });
  const say = async (chat: string, text: string): Promise<ChatDetail> => {
    await ben.route('/chat/send', { chat, text });
    return until<ChatDetail | false>(async () => {
      const detail = await ben.route<ChatDetail>('/chat/get', { chat });
      return detail.chat.state !== 'working' && !detail.queued && detail.chat.turns > 0 && detail;
    }, 20_000);
  };
  const setup = (more: Record<string, unknown> = {}) =>
    ben
      .route<{ chat: ChatView }>('/chat/new', { scope: 'setup', repo, ...more })
      .then((made) => made.chat.id);
  const secrets = () => SECRET.filter((word) => heard.join('\n').includes(word));

  it('with the lead of a run: it reads what the team has', async () => {
    const run = earlier('now', false);
    const { chat } = await ben.route<{ chat: ChatView }>('/chat/lead', { task: run.id });
    await say(chat.id, 'What do we know of the score?');
    expect(secrets()).toEqual([]);
    expect(heard.join('\n')).toContain('SHAREDMARK');
    // With the lead of a private run it reads all there is.
    heard.length = 0;
    const lead = await ben.route<{ chat: ChatView }>('/chat/lead', { task: 'hush' });
    await say(lead.chat.id, 'What do we know of the score?');
    expect(secrets()).toEqual(expect.arrayContaining(['KEPTMARK', 'ABOUTMARK', 'HEREMARK']));
  }, 60_000);

  it('one that sets a run up: the same, unless the run is to be private', async () => {
    await say(await setup(), 'Lower the score');
    expect(secrets()).toEqual([]);
    expect(heard.join('\n')).toContain('SHAREDMARK');
    heard.length = 0;
    steps = [...steps, { name: 'propose_spec', arguments: { name: 'quiet', text: SPECS.improve } }];
    const chat = await setup({ private: true });
    const { actions } = await say(chat, 'Lower the score');
    expect(secrets()).toEqual(expect.arrayContaining(['KEPTMARK', 'ABOUTMARK', 'HEREMARK']));
    // What it wrote starts as a private run, and as no other.
    expect(actions.at(-1)).toMatchObject({
      summary: 'Start research “quiet”, a private run',
      status: 'proposed',
    });
    const { task } = await ben.route<{ task: string }>('/chat/decide', {
      ...{ chat, action: actions.at(-1)!.id, apply: true },
    });
    expect(work.store.get(task)).toMatchObject({ private: true, reads: 'all' });
  }, 60_000);

  it('Ask MyPi reads all his notes, so what it says to a run waits for his click, word for word', async () => {
    const shared = earlier('now', false);
    const { chat } = await ben.route<{ chat: ChatView }>('/chat/new', {});
    const direction = 'Mind that the score matters to one customer. KEPTMARK';
    steps = [
      { name: 'research', arguments: { op: 'steer', run: 'now', text: direction } },
      {
        name: 'research',
        arguments: { op: 'idea', run: 'now', title: 'Ask them', text: 'KEPTMARK' },
      },
      { name: 'research', arguments: { op: 'setup', repo, text: 'Lower it for KEPTMARK' } },
      { name: 'research', arguments: { op: 'steer', run: 'hush', text: direction } },
    ];
    const { actions } = await say(chat.id, 'Tell the runs what I know');
    expect(actions.map(({ kind, status, detail }) => [kind, status, detail])).toEqual([
      ['research.steer', 'proposed', direction],
      ['research.idea', 'proposed', 'Ask them\nKEPTMARK'],
      ['research.setup', 'proposed', 'Lower it for KEPTMARK'],
      // The team gets nothing of a private run.
      ['research.steer', 'done', null],
    ]);
    const board = new Board(ben.memory.db);
    expect(board.directions(shared.id)).toEqual([]);
    expect(board.directions('hush')).toEqual([direction]);
    const decide = (at: number) =>
      ben.route<{ chat: string | null }>('/chat/decide', {
        ...{ chat: chat.id, action: actions[at]!.id, apply: true },
      });
    await decide(0);
    expect(board.directions(shared.id)).toEqual([direction]);
    steps = [];
    const opened = await decide(2);
    const made = await ben.route<ChatDetail>('/chat/get', { chat: opened.chat });
    expect(made.chat).toMatchObject({ scope: 'setup', ref: repo });
  }, 60_000);
});

it('an agent of his cannot hand a run a copy of a note he keeps from the team', async () => {
  await world.at({}, { spawn: () => {} });
  const [shared, quiet] = [earlier('now', false), new TaskStore(ben.memory.db).get('hush')!];
  const text = 'Know that the score matters to one customer, says KEPTMARK.';
  const tell = (task: string, more: Record<string, unknown>) =>
    ben.route('/research/note', { task, text, ...more });
  await expect(tell(shared.id, { agent: 'claude-code' })).rejects.toThrow(
    'That repeats a note that the person’s team does not have',
  );
  // Nor of one that waits for him to share it.
  const waits = 'The staging box is paid by the other customer, says WAITMARK.';
  const { id } = ben.memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project: ben.memory.project(repo).id,
      text: waits,
      source: 'user',
    },
    'user',
  );
  ben.memory.items.mark(id, 'local');
  await expect(
    tell(shared.id, { agent: 'claude-code', text: `Know this: ${waits}` }),
  ).rejects.toThrow('That repeats a note that the person’s team does not have');
  await tell(shared.id, { agent: 'claude-code', text: 'Look at the loop first.' });
  // His own words are his, and the team gets nothing of a private run.
  await tell(shared.id, {});
  await tell(quiet.id, { agent: 'codex' });
  expect(new Board(ben.memory.db).directions(shared.id)).toEqual([text, 'Look at the loop first.']);
});

it('nor start one with a spec that has a copy of it', async () => {
  await world.at({}, { spawn: () => {} });
  const dir = join(repo, '.mypi', 'research');
  mkdirSync(dir, { recursive: true });
  const spec = (goal: string) => SPECS.improve.replace(/^(# Goal\n)[^\n]*/m, `$1${goal}`);
  const start = (name: string, more: Record<string, unknown>) =>
    ben.route('/research/start', { cwd: repo, name, ...more });
  writeFileSync(join(dir, 'copy.md'), spec('The score matters to one customer, so lower it.'));
  await expect(start('copy', { via: 'codex' })).rejects.toThrow(
    'That repeats a note that the person',
  );
  await expect(start('copy', { via: 'pi' })).rejects.toThrow('That repeats a note that the person');
  // He may say it himself, and a private run may have it.
  await start('copy', { private: true, via: 'pi' });
});

describe('a project of his own that goes to the team', () => {
  let own: string;
  beforeEach(async () => {
    own = await gitRepo(join(world.dir, 'solo'), {
      'n.json': '{ "n": 10 }\n',
      'metric.js': "console.log(JSON.stringify({ score: require('./n.json').n }));\n",
    });
    git(own, 'remote', 'add', 'origin', 'https://github.com/acme/solo.git');
    // He works there: it joins his private workspace, where nothing is held back.
    await ben.route('/session/start', { cwd: own });
    await until(() => solo());
    ben.memory.remember('The score was wrong for a year. KEPTMARK', { cwd: own, kind: 'project' });
    ben.memory.items.keep(ben.memory.items.list({ query: 'wrong for a year' })[0]!.id, 'me');
  });
  const solo = () => ben.sync.allProjects().find((p) => p.remote === 'github.com/acme/solo');
  const share = () => ben.route('/team/share', { cwd: own, team: 'acme' });
  /** What Dara, who owns the team, could read of it. */
  const theirs = () =>
    JSON.stringify(world.server.records().filter((record) => record.project === solo()!.id));

  it('there a run reads all his notes; its result and lessons stay with him when the project moves', async () => {
    const work = await atWork();
    const { started, ended } = await run(work, 'improve', { repo: own });
    expect([ended.state, started.recall]).toEqual(['done', undefined]);
    expect(heard.join('\n')).toContain('KEPTMARK');
    expect(theirs()).toContain(ended.id);
    expect(theirs()).toContain('KEPTMARK');
    const preview = await ben.route<{ runs: number; groups: Record<string, { why?: string }[]> }>(
      '/team/share/preview',
      { cwd: own },
    );
    expect(preview.runs).toBe(1);
    // A lesson with words of a note he keeps was kept when it was written (0.34.2).
    const why = ['its run read all your notes', 'kept to your computers'];
    expect(
      preview.groups.private!.filter((note) => why.includes(note.why!)).length,
    ).toBeGreaterThan(1);
    await share();
    ben.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
    await pushAll(ben.sync);
    expect(solo()!.personal).toBe(false);
    expect(SECRET.filter((word) => theirs().includes(word))).toEqual([]);
    expect(world.server.records().filter((r) => r.kind === 'run' && !r.deleted)).toEqual([]);
    expect(lessons(ended.id).every((note) => note.private_to === 'me')).toBe(true);
    // The run is still here for him. Measured again, its result goes nowhere.
    work.store.update(ended.id, { state: 'done' });
    ben.fire({ type: 'research.state', task: ended.id });
    await sleep(200);
    await pushAll(ben.sync);
    expect(theirs()).not.toContain('KEPTMARK');
  }, 90_000);

  it('a run at work as it moves goes on, and the team gets nothing of it', async () => {
    let moved: Promise<unknown> | null = null;
    const work = await atWork({ hold: async () => void (await (moved ??= share())) });
    const { ended } = await run(work, 'improve', { repo: own }, false);
    const { task } = await ben.route<{ task: TaskView }>('/research/get', { task: ended.id });
    expect(task).toMatchObject({ state: 'done', recall: 'before' });
    expect(heard.join('\n')).toContain('KEPTMARK');
    expect(SECRET.filter((word) => theirs().includes(word))).toEqual([]);
    expect(theirs()).not.toContain(ended.id);
    expect(lessons(ended.id).length).toBeGreaterThan(0);
    expect(lessons(ended.id).every((note) => note.private_to === 'me')).toBe(true);
  }, 90_000);

  it('a chat that set a run up there does not go on, nor does what it wrote become a run', async () => {
    const work = await atWork({
      agent: (_tools, request) => {
        heard.push(told(request));
        const step = request.messages.filter((m) => m.role === 'tool').length;
        const calls = [
          {
            name: 'memory',
            arguments: { op: 'search', query: 'the score', scope: solo()!.project },
          },
          { name: 'propose_spec', arguments: { name: 'early', text: SPECS.improve } },
        ];
        return calls[step] ? { toolCalls: [calls[step]] } : { text: 'Done.' };
      },
    });
    const chats = chatPlugin(work.d);
    try {
      const { chat } = await ben.route<{ chat: ChatView }>('/chat/new', {
        scope: 'setup',
        repo: own,
      });
      await ben.route('/chat/send', { chat: chat.id, text: 'Lower the score' });
      const { actions } = await until<ChatDetail | false>(async () => {
        const detail = await ben.route<ChatDetail>('/chat/get', { chat: chat.id });
        return detail.actions.length > 0 && detail.chat.state === 'idle' && detail;
      }, 20_000);
      expect(heard.join('\n')).toContain('KEPTMARK');
      await share();
      const began = 'This chat began before its run was for your team';
      await expect(ben.route('/chat/send', { chat: chat.id, text: 'Go on' })).rejects.toThrow(
        began,
      );
      await expect(
        ben.route('/chat/decide', { chat: chat.id, action: actions[0]!.id, apply: true }),
      ).rejects.toThrow(began);
      expect(work.store.list().map((task) => task.name)).not.toContain('early');
    } finally {
      chats.dispose();
      work.stopPump();
    }
  }, 60_000);
});

it('one from before 0.35 reads only the team’s notes from now on; its result goes where it was already', async () => {
  await world.at({}, { spawn: () => {} });
  const store = new TaskStore(ben.memory.db);
  const old = earlier('old', false);
  ben.memory.db.prepare('UPDATE tasks SET reads = NULL WHERE id = ?').run(old.id);
  const recall = async () => {
    const { task } = await ben.route<{ task: TaskView }>('/research/get', { task: old.id });
    return task.recall;
  };
  const { items } = await ben.route<{ items: { text: string }[] }>('/memory/search', {
    ...{ query: 'the score', cwd: repo, session: `research:${old.id}` },
  });
  expect(marks(JSON.stringify(items))).toEqual(['BOOKMARK', 'SHAREDMARK']);
  expect(await recall()).toBe('before');
  // It ended, and nobody can say what it read: nothing is said of it.
  store.update(old.id, { state: 'done' });
  expect(await recall()).toBeUndefined();
  ben.memory.db
    .prepare(
      `INSERT INTO team_records(kind, uid, team, author, updated_by, version, deleted, data, seq, created, updated)
       VALUES ('run', ?, ?, ?, ?, 1, 0, '{}', 1, 1, 1)`,
    )
    .run(`${ben.id}:${old.id}`, project().id, ben.id, ben.id);
  expect(await recall()).toBe('team');
});
