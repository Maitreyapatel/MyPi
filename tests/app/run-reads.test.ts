// 0.35: a run in a team's project gives the team its goal, tries, findings, playbook and report, so it
// reads only the notes the team has. Here each kind of note holds a word of its own, the stand-in model
// repeats every such word it is told, wherever a run's agents can say something, and the test looks at
// what the server holds. A private run reads everything, and the server gets nothing of it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ChatService } from '@mypi/assistant';
import { addEpisode } from '@mypi/memory';
import { Board, TaskStore } from '@mypi/research';
import type { ChatDetail, ChatView, TaskView } from '@mypi/shared';
import { chatPlugin } from '../../apps/mypi/src/daemon/chat.js';
import { pushAll } from '../helpers/push.js';
import { annAndBen, submit, write } from '../helpers/request-work.js';
import { messageText, type FakeRequest, type Reply } from '../helpers/fake-openai.js';
import { git, gitRepo } from '../helpers/tmp.js';
import { API, until, type Computer } from '../helpers/two-projects.js';

let world: Awaited<ReturnType<typeof annAndBen>>;
let ben: Computer;
let repo: string;
/** The words of the notes the team does not have, and of those it has. */
const SECRET = [
  'KEPTMARK',
  'HEREMARK',
  'ABOUTMARK',
  'LOOKSMARK',
  'WAITSMARK',
  'SUMMARYMARK',
  'HUSHMARK',
  'ELSEMARK',
];
const KNOWN = ['SHAREDMARK', 'BOOKMARK', 'THEIRSMARK', 'OPENMARK'];
const marks = (text: string) => [...new Set(text.match(/[A-Z]+MARK/g) ?? [])].sort();
const project = () => ben.sync.allProjects().find((p) => p.remote === API)!;

/** One measured try in a project's record, of a run that was here, or came with a teammate's. */
function tried(task: string, change: string, origin = '') {
  ben.memory.db
    .prepare(
      `INSERT INTO tried(project, task, n, run_name, metric, direction, change, measured, base, result, at, origin)
       VALUES (?, ?, 1, ?, 'score', 'minimize', ?, 12, 10, 'discarded', ?, ?)`,
    )
    .run(project().project, task, `run ${change.split(' ')[0]}`, change, Date.now(), origin);
}
/** A run of Ben's that was here before, private or not. */
const earlier = (id: string, isPrivate: boolean) =>
  new TaskStore(ben.memory.db).create({
    ...{ id, name: id, project: project().project, repo, specPath: '', specHash: id, spec: {} },
    ...{ kind: 'optimize', isolation: 'worktree', direction: null, private: isPrivate },
  });

beforeEach(async () => {
  world = await annAndBen('mypi-run-reads-');
  ({ ben, repo } = world);
  const { acme } = world;
  await acme.share(ben, 'The score comes from the loop. SHAREDMARK');
  acme.keepBack(ben, 'The score matters to one customer. KEPTMARK');
  const here = ben.memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project: project().project,
      text: 'The score. HEREMARK',
      source: 'user',
    },
    'user',
  );
  ben.memory.items.keep(here.id, 'here');
  ben.memory.remember('The score is what I look at first. ABOUTMARK', {
    cwd: repo,
    kind: 'profile',
  });
  ben.memory.remember('My score review is in March. LOOKSMARK', { cwd: repo, kind: 'project' });
  await ben.route('/team/handbook/add', {
    text: 'The score is an integer. BOOKMARK',
    team: acme.team,
  });
  await pushAll(ben.sync);
  // Within its ten minutes: it may still be kept.
  ben.memory.updateSettings({ teamPublishDelay: 600 } as never);
  ben.memory.remember('The score is cached. WAITSMARK', { cwd: repo, kind: 'project' });
  addEpisode(ben.memory.db, {
    ...{ project: project().project, session: 's1', source: 'extract' },
    ...{ summary: 'Looked at the score. SUMMARYMARK', goal: 'The score. SUMMARYMARK' },
  });
  // Another project of his, in no team.
  ben.memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project: 'p:else',
      text: 'The score. ELSEMARK',
      source: 'user',
    },
    'user',
  );
  // What was tried: by a private run of his, by one the team could read, and by a teammate's.
  earlier('hush', true);
  tried('hush', 'HUSHMARK raise the loop');
  earlier('open', false);
  tried('open', 'OPENMARK lower the loop');
  const theirs = `${acme.accounts.chen.id}:c1`;
  ben.memory.db
    .prepare(
      `INSERT INTO team_records(kind, uid, team, author, updated_by, version, deleted, data, seq, created, updated)
       VALUES ('run', ?, ?, ?, ?, 1, 0, '{}', 1, 1, 1)`,
    )
    .run(theirs, project().id, acme.accounts.chen.id, acme.accounts.chen.id);
  tried('c1', 'THEIRSMARK skip the loop', theirs);
  // The project the runs work in: a number to lower.
  writeFileSync(join(repo, 'n.json'), '{ "n": 10 }\n');
  writeFileSync(
    join(repo, 'metric.js'),
    "console.log(JSON.stringify({ score: require('./n.json').n }));\n",
  );
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'a number');
});
afterEach(() => world.close());

const SPECS = {
  improve: `# Goal
Lower the score.

# Metric
command: node metric.js
parse: json:score
direction: minimize

# Scope
editable: n.json

# Ideas
- raise the loop
- halve the number

# Budget
experiments: 2   agents: 2   plateau: 5
`,
  build: `# Goal
The score is at most 5.

# Acceptance
command: node -e "process.exit(require('./n.json').n <= 5 ? 0 : 1)"

# Scope
editable: n.json

# Budget
experiments: 2
`,
  investigate: `# Goal
What decides the score?

# Budget
experiments: 1
`,
};
/** All a model was told in one request. */
const told = (request: FakeRequest) =>
  request.messages.map((m) => messageText(m.content)).join('\n');
/** Everything the stand-in model was told, by any agent of a run or a chat. */
const heard: string[] = [];
const SEARCHES = ['the score', 'HUSHMARK loop', 'ABOUTMARK KEPTMARK'];
/** An agent that looks everywhere it can, then says each word it learned wherever it can say one. */
const agent = (tools: string[], request: FakeRequest): Reply | null => {
  heard.push(told(request));
  const words = marks(told(request)).join(' ') || 'nothing';
  const step = request.messages.filter((m) => m.role === 'tool').length;
  const search = SEARCHES[step];
  const call = (name: string, args: Record<string, unknown>): Reply => ({
    toolCalls: [{ name, arguments: args }],
  });
  if (tools.includes('end_wake')) {
    if (search) return call('inspect', { memory: search });
    if (step === 3)
      return call('plan', {
        ops: [{ op: 'add', title: `Idea ${words}`, brief: words, priority: 1 }],
      });
    if (step === 4) return call('focus', { headline: `Focus ${words}`, narrative: words });
    if (step === 5)
      return call('playbook', { ops: [{ op: 'add', section: 'note', text: `Note ${words}` }] });
    return call('end_wake', {});
  }
  if (tools.includes('submit_report')) {
    if (search) return call('memory_search', { query: search });
    if (step === 3)
      return call('record_finding', { text: `Found ${words}`, sources: ['metric.js:1'] });
    return call('submit_report', { summary: `It is ${words}` });
  }
  return null;
};
/** Ben's computer, his model as talkative as that, and the events of a run told to the team's part. */
async function atWork(more: Parameters<typeof world.at>[0] = {}) {
  heard.length = 0;
  let known = '';
  const work = await world.at({
    work: (n, prompt) => {
      heard.push(prompt);
      const words = () => marks(`${prompt}\n${known}`).join(' ') || 'nothing';
      return [
        ...SEARCHES.map((query) => ({ name: 'memory_search', arguments: { query } })),
        write('n.json', `{ "n": ${5 - n} }\n`),
        submit(`Lower it: ${words()}`, { cause: words(), next_ideas: [words()] }),
      ];
    },
    heard: (text) => {
      known += text;
      heard.push(text);
    },
    agent,
    other: (_system, user) => {
      heard.push(user);
      const words = marks(user).join(' ');
      return JSON.stringify({
        lessons: [`Lesson ${words}`],
        next: [words],
        synthesis: words,
        items: [],
      });
    },
    ...more,
  });
  const board = new Board(ben.memory.db);
  let seq = board.latestSeq();
  const pump = setInterval(() => {
    for (const e of board.since(seq, 500)) {
      seq = e.seq;
      ben.fire({ type: e.type, ...e.data, task: e.task });
    }
  }, 20);
  return Object.assign(work, { stopPump: () => clearInterval(pump) });
}
type AtWork = Awaited<ReturnType<typeof atWork>>;
/** What the server was sent and holds, but for what is Ben's alone (his `me:` project). */
function onServer(): string {
  const { fake } = world.server;
  const his = new Set(
    [...fake.projects.values()].filter((p) => p.remote === 'me:').map((p) => p.id),
  );
  return JSON.stringify([
    fake.seen.map((call: { body: { ops?: { project: string }[] } }) => ({
      ...call,
      body: { ...call.body, ops: call.body.ops?.filter((op) => !his.has(op.project)) },
    })),
    world.server.records().filter((record) => !his.has(record.project)),
  ]);
}
const lessons = (task: string) =>
  ben.memory.db
    .prepare('SELECT text, share, private_to FROM items WHERE source = ?')
    .all(`research:${task}`) as { text: string; share: string; private_to: string | null }[];
async function run(
  work: AtWork,
  name: keyof typeof SPECS,
  body: Record<string, unknown> = {},
  goes = !body.private,
) {
  const { task } = await ben.route<{ task: TaskView }>('/research/launch', {
    ...{ repo, name, text: SPECS[name], ...body },
  });
  const ended = await until(() => {
    const now = work.store.get(task.id)!;
    return ['done', 'failed', 'stopped'].includes(now.state) && now.pid === null && now;
  }, 60_000);
  // The result, and the lessons after their ten minutes.
  await until(() => !goes || ben.sync.record('run', `${ben.id}:${task.id}`));
  ben.memory.db.prepare('UPDATE team_outbox SET due = 0').run();
  ben.memory.db
    .prepare(
      "DELETE FROM team_outbox WHERE uid = (SELECT uid FROM items WHERE text LIKE '%WAITSMARK%')",
    )
    .run();
  await pushAll(ben.sync);
  work.stopPump();
  return { started: task, ended };
}

describe.each(['improve', 'build', 'investigate'] as const)(
  '%s, in a project of a team',
  (name) => {
    it('reads what the team has and no more, whatever its agents ask, and so does all it shares', async () => {
      const work = await atWork();
      const { started, ended } = await run(work, name, { lead: true, agents: 2 });
      expect([ended.error, ended.state]).toEqual([null, 'done']);
      expect(started.recall).toBe('team');
      const all = heard.join('\n');
      expect(SECRET.filter((word) => all.includes(word))).toEqual([]);
      // It is no empty run: it had the team's notes, its handbook and its tries, and says them again.
      const its = name === 'investigate' ? KNOWN.slice(0, 2) : KNOWN;
      expect(its.filter((word) => !all.includes(word))).toEqual([]);
      const server = onServer();
      expect(SECRET.filter((word) => server.includes(word))).toEqual([]);
      const record = JSON.stringify(ben.sync.record('run', `${ben.id}:${ended.id}`)!.data);
      expect(record).toContain('SHAREDMARK');
      if (name !== 'investigate') expect(record).toContain('"evidence":');
      // Its lessons go to the team, as before.
      expect(lessons(ended.id).length).toBeGreaterThan(0);
      expect(lessons(ended.id).every((note) => note.share === 'shared')).toBe(true);
      // The idea of its spec that a private run found dead is not held back by it: that would name the run.
      if (name === 'improve')
        expect(JSON.stringify(ben.memory.db.prepare('SELECT * FROM nodes').all())).not.toContain(
          'HUSH',
        );
    }, 90_000);

    it('marked private it reads everything, and the server gets nothing of it, its lessons neither', async () => {
      const work = await atWork();
      const before = world.server.records().filter((r) => r.kind === 'run').length;
      const { started, ended } = await run(work, name, { private: true, lead: true, agents: 2 });
      expect([ended.error, ended.state, started.recall]).toEqual([null, 'done', 'private']);
      const all = heard.join('\n');
      const read = ['KEPTMARK', 'HEREMARK', 'ABOUTMARK', 'LOOKSMARK', 'WAITSMARK', 'SHAREDMARK'];
      expect(read.filter((word) => !all.includes(word))).toEqual([]);
      if (name !== 'investigate') expect(all).toContain('HUSHMARK');
      const server = onServer();
      expect(SECRET.filter((word) => server.includes(word))).toEqual([]);
      expect(server).not.toContain(ended.id);
      expect(world.server.records().filter((r) => r.kind === 'run')).toHaveLength(before);
      expect(lessons(ended.id).length).toBeGreaterThan(0);
      expect(lessons(ended.id)).toEqual(
        lessons(ended.id).map((note) => ({ ...note, share: 'private', private_to: 'me' })),
      );
    }, 90_000);
  },
);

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
    'That repeats a note the person keeps from their team',
  );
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
  await expect(start('copy', { via: 'codex' })).rejects.toThrow('That repeats a note the person');
  await expect(start('copy', { via: 'pi' })).rejects.toThrow('That repeats a note the person');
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
