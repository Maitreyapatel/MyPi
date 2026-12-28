// What a run may read (tests/app/run-reads*.test.ts): Ben's notes of every kind, each with a word of its own, and
// agents that say again all they were told.
import { afterEach, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addEpisode } from '@mypi/memory';
import { Board, TaskStore } from '@mypi/research';
import type { TaskView } from '@mypi/shared';
import { pushAll } from './push.js';
import { annAndBen, submit, write } from './request-work.js';
import { messageText, type FakeRequest, type Reply } from './fake-openai.js';
import { git } from './tmp.js';
import { API, until, type Computer } from './two-projects.js';

export let world: Awaited<ReturnType<typeof annAndBen>>;
export let ben: Computer;
export let repo: string;
/** The words of the notes the team does not have, and of those it has. */
export const SECRET = [
  'KEPTMARK',
  'HEREMARK',
  'ABOUTMARK',
  'LOOKSMARK',
  'WAITSMARK',
  'SUMMARYMARK',
  'HUSHMARK',
  'ELSEMARK',
];
export const KNOWN = ['SHAREDMARK', 'BOOKMARK', 'THEIRSMARK', 'OPENMARK'];
export const marks = (text: string) => [...new Set(text.match(/[A-Z]+MARK/g) ?? [])].sort();
export const project = () => ben.sync.allProjects().find((p) => p.remote === API)!;

/** One measured try in a project's record, of a run that was here, or came with a teammate's. */
export function tried(task: string, change: string, origin = '') {
  ben.memory.db
    .prepare(
      `INSERT INTO tried(project, task, n, run_name, metric, direction, change, measured, base, result, at, origin)
       VALUES (?, ?, 1, ?, 'score', 'minimize', ?, 12, 10, 'discarded', ?, ?)`,
    )
    .run(project().project, task, `run ${change.split(' ')[0]}`, change, Date.now(), origin);
}
/** A run of Ben's that was here before, private or not. */
export const earlier = (id: string, isPrivate: boolean) =>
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

export const SPECS = {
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
export const told = (request: FakeRequest) =>
  request.messages.map((m) => messageText(m.content)).join('\n');
/** Everything the stand-in model was told, by any agent of a run or a chat. */
export const heard: string[] = [];
export const SEARCHES = ['the score', 'HUSHMARK loop', 'ABOUTMARK KEPTMARK'];
/** An agent that looks everywhere it can, then says each word it learned wherever it can say one. */
export const agent = (tools: string[], request: FakeRequest): Reply | null => {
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
export async function atWork(more: Parameters<typeof world.at>[0] = {}) {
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
export type AtWork = Awaited<ReturnType<typeof atWork>>;
/** What the server was sent and holds, but for what is Ben's alone (his `me:` project). */
export function onServer(): string {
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
export const lessons = (task: string) =>
  ben.memory.db
    .prepare('SELECT text, share, private_to FROM items WHERE source = ?')
    .all(`research:${task}`) as { text: string; share: string; private_to: string | null }[];
export async function run(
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
