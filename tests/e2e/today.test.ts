// Today (0.28): the background service's `today` route. One case per kind of thing that needs the
// person: its id (the same from every source), its project, and its actions on routes that exist.
// Then what runs and what happened since, the team's kinds against the stand-in server, and the
// route as the page and a paired browser that may only watch see it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { addEpisode, Memory, openDb, setMeta, upsertProject } from '@mypi/memory';
import { Inbox, TaskStore, WatchStore } from '@mypi/research';
import { maskResult, OPS, offeredOps, refusal } from '@mypi/remote';
import type { SessionView, TodayFeed, TodayItem } from '@mypi/shared';
import { todayFeed, todaySince } from '../../apps/mypi/src/daemon/home.js';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';
import type { DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { actionsFor, atComputerLine, mergeNeeds } from '../../apps/web/src/today/feed.js';
import { api, startBackend, type Backend } from '../helpers/backend.js';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { teamPerson } from '../helpers/team-person.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';
import { login } from '../helpers/web.js';
import { toHerself } from '@mypi/team';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Routes = Map<string, (body: Record<string, unknown>) => unknown>;
/** The parts of the background service the feed reads, around one memory. */
const service = (memory: Memory, routes: Routes, dir: string) =>
  ({
    memory,
    routes,
    context: { dirs: { agent: join(dir, 'pi'), state: join(dir, 'state') } },
    llm: async () => null,
    log: () => {},
  }) as unknown as DaemonContext;
const byId = (feed: TodayFeed, id: string) => feed.needs.find((item) => item.id === id);
/** Every action of every item is a route the page may call, classed for remote use. */
function onRealRoutes(items: TodayItem[]) {
  for (const action of items.flatMap((item) => item.actions)) {
    expect(EXPOSED_ROUTES, action.route).toContain(action.route);
    expect(OPS[action.route], action.route).toBeDefined();
  }
}

describe('on this computer', () => {
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let memory: Memory;
  let routes: Routes;
  let store: TaskStore;
  const project = 'git:0a1b2c3d4e5f6071';
  const task = (id: string, name: string, state: string, patch: Record<string, unknown> = {}) => {
    store.create({
      id,
      name,
      project,
      repo: dir.path,
      specPath: `${name}.md`,
      specHash: 'h',
      spec: {},
      kind: 'optimize',
      isolation: 'worktree',
      direction: 'minimize',
    });
    store.update(id, { state, ...patch });
  };
  beforeEach(async () => {
    dir = await tempDir('mypi-today-');
    await mkdir(join(dir.path, 'vault'), { recursive: true });
    memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 'sessions') });
    upsertProject(memory.db, { id: project, name: 'api', root: dir.path, remote: null } as never);
    routes = new Map();
    store = new TaskStore(memory.db);
  });
  afterEach(async () => {
    memory.close();
    await dir.cleanup();
  });
  const feed = (lastVisit = 0) => todayFeed(service(memory, routes, dir.path), lastVisit);

  it('a question: its options, and a default that is not one of them, answer it', async () => {
    task('t1', 'recall', 'running');
    const inbox = new Inbox(memory.db);
    const asked = inbox.ask({
      task: 't1',
      askedBy: 'lead',
      text: 'The dev set has near-duplicate queries. Drop them from the metric?',
      options: ['Keep them', 'Drop them'],
      defaultAnswer: 'Keep them',
      deadline: Date.now() + 20 * 60_000,
    });
    const other = inbox.ask({
      task: 't1',
      askedBy: 'worker',
      text: 'Try fp16?',
      defaultAnswer: 'no',
    });
    const { needs } = await feed();
    expect(byId({ needs } as TodayFeed, `question:${asked.id}`)).toMatchObject({
      kind: 'question',
      project: { name: 'api', scope: project },
      title: 'The dev set has near-duplicate queries. Drop them from the metric?',
      detail: 'Asked in recall by the lead · if you do not answer: Keep them',
      href: '#/research/t1',
      actions: [
        {
          label: 'Keep them',
          route: 'research/answer',
          body: { question: asked.id, answer: 'Keep them', via: 'web' },
          confirm: 'Answer “Keep them”? The agents act on it.',
        },
        { label: 'Drop them', body: { question: asked.id, answer: 'Drop them', via: 'web' } },
      ],
    });
    expect(byId({ needs } as TodayFeed, `question:${other.id}`)!.actions).toMatchObject([
      { label: 'Use default: no', body: { question: other.id, useDefault: true } },
    ]);
    onRealRoutes(needs);
    // Answered (here, in Pi or from a phone), it is gone.
    inbox.answer(asked.id, 'Drop them', 'owner', 'web');
    expect(byId(await feed(), `question:${asked.id}`)).toBeUndefined();
  });

  it('a session waiting for an approval offers Open only: it is answered in its session', async () => {
    const session = (id: string, waiting?: SessionView['waiting'], scope?: string) =>
      ({
        id,
        title: 'Refactor config loading',
        project: { name: 'api', root: dir.path },
        ...(scope ? { scope } : {}),
        live: true,
        state: waiting ? 'waiting' : 'tool',
        tool: 'bash: npm test',
        activity: Date.now(),
        ...(waiting ? { waiting } : {}),
      }) as SessionView;
    routes.set('/sessions/list', () => ({
      live: [
        session('pi:s1', { kind: 'approval', title: 'Allow bash: rm -rf build?' }),
        session('pi:s2'),
        // From 0.29 a session names its project by id: its page finds the session by it.
        session('pi:s3', { kind: 'approval', title: 'Allow bash: make?' }, project),
      ],
    }));
    const today = await feed();
    expect(byId(today, 'approval:pi:s1')).toEqual(
      expect.objectContaining({
        id: 'approval:pi:s1',
        kind: 'approval',
        project: { name: 'api' },
        title: 'Allow bash: rm -rf build?',
        detail: 'Refactor config loading',
        href: '#/sessions/pi%3As1',
        actions: [],
      }),
    );
    expect(today.needs.map((item) => item.id).sort()).toEqual(['approval:pi:s1', 'approval:pi:s3']);
    expect(byId(today, 'approval:pi:s3')!.project).toEqual({ name: 'api', scope: project });
    // All are running now, the waiting ones too.
    expect(today.running.map((r) => [r.id, r.state, r.project])).toEqual([
      ['session:pi:s1', 'waiting', { name: 'api' }],
      ['session:pi:s2', 'tool', { name: 'api' }],
      ['session:pi:s3', 'waiting', { name: 'api', scope: project }],
    ]);
  });

  // 0.32: a newcomer read "Running now: stopped" for a run that waited for its provider.
  it('a run that waits for its provider is running now, with until when; one paused by you too', async () => {
    const at = Date.now() + HOUR;
    task('wait', 'bench-ops', 'paused', { resumeAt: at, started: Date.now() - 2 * HOUR });
    task('held', 'speed', 'paused', { started: Date.now() - 3 * HOUR });
    const { running } = await feed();
    expect(running.map((r) => [r.id, r.state, r.run?.resumeAt])).toEqual([
      ['run:wait', 'paused', at],
      ['run:held', 'paused', undefined],
    ]);
  });

  it('a run that failed since the last visit, not one that failed before it', async () => {
    const now = Date.now();
    task('old', 'loader', 'failed', { ended: now - 3 * DAY, error: 'metric missing' });
    task('new', 'speed', 'failed', { ended: now - HOUR, error: 'The metric printed no number.' });
    const { needs } = await feed(now - 2 * DAY);
    expect(needs).toEqual([
      {
        id: 'failed:new',
        kind: 'failed',
        project: { name: 'api', scope: project },
        title: 'speed',
        detail: 'The metric printed no number.',
        at: now - HOUR,
        href: '#/research/new',
        actions: [],
      },
    ]);
  });

  // 0.33: evidence on pull requests, from the team plugin's `evidence/pending`.
  it('evidence: the one question, a card turned partial, one ready to post, one refused; none adds nothing', async () => {
    const now = Date.now();
    task('r1', 'speed', 'done');
    const card = (branch: string, at: number, more: Record<string, unknown> = {}) => ({
      project,
      name: 'api',
      branch,
      status: 'complete',
      pr: null,
      url: null,
      at,
      ...more,
    });
    const pr = 'https://github.com/acme/api/pull/482';
    const pending = {
      questions: [card('feat/cache', now - 1000, { cwd: '/work/api' })],
      marked: [card('feat/speed', now - 2000, { status: 'partial', pr: 482, url: pr, run: 'r1' })],
      waiting: [card('feat/retry', now - 3000, { cwd: '/work/api' })],
      refused: [card('feat/docs', now - 4000, { message: 'The App is not on <b>acme/api</b>.' })],
    };
    routes.set('/evidence/pending', () => pending);
    const { needs } = await feed();
    onRealRoutes(needs);
    const where = { name: 'api', scope: project };
    const page = `#/p/${encodeURIComponent(project)}`;
    expect(needs.map((i) => [i.id, i.kind, i.title, i.detail, i.href])).toEqual([
      [
        `evidence-question:${project}`,
        'evidence-question',
        'Post evidence on pull requests for api?',
        'The card shows checks, numbers and changed file paths to anyone who can see the pull request, never your code or sessions. On a private repository, it may also name team rules and teammates.',
        page,
      ],
      [
        `evidence-partial:${project}:feat/speed`,
        'evidence-partial',
        'The evidence on pull request 482 turned partial',
        'New commits came after the checked one on feat/speed. Run the checks on them, then send the card again:',
        '#/research/r1/overview/evidence',
      ],
      [
        `evidence-ready:${project}:feat/retry`,
        'evidence-ready',
        'The evidence of feat/retry is ready to post',
        "It reads complete. Post sends it to MyPi's server, which puts it on the pull request once one opens.",
        page,
      ],
      [
        `evidence-refused:${project}:feat/docs`,
        'evidence-refused',
        "MyPi's server did not post the evidence of feat/docs",
        // The server's words as they are: the page shows them as text.
        'The App is not on <b>acme/api</b>.',
        page,
      ],
    ]);
    expect(needs.every((i) => JSON.stringify(i.project) === JSON.stringify(where))).toBe(true);
    const [question, partial, ready, refused] = needs as [
      TodayItem,
      TodayItem,
      TodayItem,
      TodayItem,
    ];
    // The question's three answers go to C6's route, each with what it does.
    expect(question.actions.map((a) => [a.label, a.route, a.body])).toEqual([
      ['Always', 'evidence/choose', { project, post: 'always' }],
      ['Ask each time', 'evidence/choose', { project, post: 'ask' }],
      ['Never', 'evidence/choose', { project, post: 'never' }],
    ]);
    // The partial card names the command that checks again, by the run's name.
    expect(partial.actions).toEqual([]);
    expect(partial.command).toEqual({ line: 'mypi evidence --run speed', where: 'in a terminal' });
    expect(ready.actions.map((a) => [a.label, a.route, a.body])).toEqual([
      ['Post', 'evidence/post', { cwd: '/work/api' }],
    ]);
    expect(refused.actions).toEqual([]);
    // Through the server, even a browser that may act cannot answer the question: the page says
    // where it is answered instead. It can still post a card ready for the person's yes.
    const remote = (route: string) => offeredOps('full').includes(route);
    expect(actionsFor(question, remote)).toEqual([]);
    expect(atComputerLine(question, remote)).toBe(
      'Answer it at the computer: `mypi evidence choose always`, `ask` or `never`, in the project.',
    );
    expect(atComputerLine(question, () => true)).toBeNull();
    expect(actionsFor(ready, remote).map((a) => a.label)).toEqual(['Post']);
    expect(atComputerLine(ready, remote)).toBeNull();
    // A card built in a folder names the command there.
    pending.marked = [card('feat/speed', now - 2000, { pr: 482, url: pr, cwd: '/work/api' })];
    expect(byId(await feed(), `evidence-partial:${project}:feat/speed`)!.command).toEqual({
      line: 'mypi evidence',
      where: 'in /work/api',
    });
    // Nothing pending, or no team plugin: no line at all.
    Object.assign(pending, { questions: [], marked: [], waiting: [], refused: [] });
    expect((await feed()).needs).toEqual([]);
    routes.delete('/evidence/pending');
    expect((await feed()).needs).toEqual([]);
  });

  it('a watch that got worse: Investigate it and It’s fine; one that could not measure: Measure now', async () => {
    const watches = new WatchStore(memory.db);
    const add = (id: string, branch: string) =>
      watches.create({
        id,
        name: 'speed',
        repo: dir.path,
        project,
        branch,
        kind: 'optimize',
        everyMs: 86_400_000,
        atMinute: null,
        nextAt: Date.now() + DAY,
      });
    const at = new Date(2026, 11, 17, 2, 0).getTime();
    add('w1', 'main');
    watches.update('w1', {
      state: 'tripped',
      goodCommit: 'a'.repeat(40),
      trippedCommit: 'abc1234'.padEnd(40, '0'),
      trippedValue: 640,
      trippedAt: at,
      reason: 'latency_ms got worse: 512 → 640 ms at abc1234',
    });
    add('w2', 'next');
    watches.update('w2', {
      state: 'failing',
      lastAt: at - HOUR,
      lastError: 'The setup command exited with code 3. Fix it.\nIt printed:\nboom',
    });
    add('w3', 'quiet');
    let today = await feed();
    expect(byId(today, 'watch:w1')).toEqual({
      id: 'watch:w1',
      kind: 'watch',
      project: { name: 'api', scope: project },
      title: 'latency_ms got worse: 512 → 640 ms at abc1234',
      detail: 'speed on main in api · measured 2026-12-17 02:00',
      at,
      href: '#/watch/w1',
      actions: [
        expect.objectContaining({
          label: 'Investigate it',
          route: 'research/watch/investigate',
          body: { id: 'w1' },
          confirm: expect.stringContaining('Start a run'),
        }),
        expect.objectContaining({
          label: "It's fine",
          route: 'research/watch/accept',
          body: { id: 'w1' },
          confirm: expect.stringContaining('abc1234'),
        }),
      ],
    });
    expect(byId(today, 'watch:w2')).toMatchObject({
      title: 'Could not measure: The setup command exited with code 3. Fix it.',
      detail: 'speed on next in api · measured 2026-12-17 01:00',
      actions: [{ label: 'Measure now', route: 'research/watch/now', body: { id: 'w2' } }],
    });
    // A watch that is fine needs nobody.
    expect(byId(today, 'watch:w3')).toBeUndefined();
    onRealRoutes(today.needs);
    // Once an Investigate run exists, the item names it and offers It's fine alone.
    task('inv', 'speed-why-abc1234', 'running');
    watches.update('w1', { investigation: 'inv' });
    today = await feed();
    expect(byId(today, 'watch:w1')).toMatchObject({
      detail:
        'speed on main in api · measured 2026-12-17 02:00 · investigating in speed-why-abc1234',
      actions: [{ label: "It's fine" }],
    });
  });

  it('notes flagged for a look are one item, which opens the list of them', async () => {
    const add = (text: string) =>
      memory.items.add({ kind: 'project', type: 'fact', project, text, source: 'user' }, 'user');
    const flag = (id: number, reason: string) =>
      memory.db
        .prepare('UPDATE items SET review = ? WHERE id = ?')
        .run(JSON.stringify({ reason, at: Date.now() }), id);
    flag(add('The config lives in conf/app.yaml').id, 'missing');
    flag(add('Deploys go out on Fridays').id, 'stale');
    flag(add('Staging uses the main branch').id, 'stale');
    flag(add('Retry the upload test once').id, 'unused');
    add('Run the tests with pnpm test');
    const { needs } = await feed();
    expect(needs).toMatchObject([
      {
        id: 'review:all',
        kind: 'review',
        title: '4 notes need a look',
        detail:
          '1 with files that are gone · 2 unused for two months · 1 recalled often, never used',
        href: '#/memories/all/review',
        actions: [],
      },
    ]);
  });

  it('running now, what happened since, and Get started until a first run has finished', async () => {
    const now = Date.now();
    task('r1', 'recall', 'running', { started: now - HOUR, experiments: 3 });
    task('p1', 'tokenizer', 'paused', { started: now - 2 * HOUR });
    task('d1', 'speed', 'done', { ended: now - HOUR, experiments: 2, kept: 1 });
    task('d0', 'loader', 'done', { ended: now - 5 * DAY, experiments: 1 });
    for (const status of ['kept', 'discarded', 'crashed'] as const)
      store.finishExperiment('d1', store.startExperiment('d1'), { status });
    setMeta(memory.db, 'summary', { text: 'A quiet day.', at: now - HOUR });
    let today = await feed();
    expect(today.running.map((r) => [r.id, r.kind, r.state, r.run?.experiments])).toEqual([
      ['run:r1', 'run', 'running', 3],
      ['run:p1', 'run', 'paused', 0],
    ]);
    expect(today.since).toMatchObject({
      summary: { text: 'A quiet day.' },
      attempts: { kept: 1, deadEnds: 2 },
    });
    // Only the run that ended since then: the last visit, or a day ago when that was later.
    expect(today.since.runs.map((r) => r.id)).toEqual(['d1']);
    expect(today.since.at).toBeGreaterThan(now - DAY - 1000);
    expect(todaySince(now - 10 * DAY, now)).toBe(now - 10 * DAY);
    expect(todaySince(now - HOUR, now)).toBe(now - DAY);
    expect(todaySince(0, now)).toBe(now - DAY);
    expect(todaySince(now - 90 * DAY, now)).toBe(now - 30 * DAY);
    // A run has finished: Get started is gone. Without one it shows its three steps.
    expect(today.start).toBeNull();
    memory.db.prepare(`UPDATE tasks SET state = 'stopped', experiments = 0`).run();
    today = await feed();
    expect(today.start?.steps).toHaveLength(3);
    // No team here: no team items, and nothing went wrong asking for them.
    expect(today.needs).toEqual([]);
  });
});

it('lists from several sources merge into one: an item once, waiting agents first, then the newest', () => {
  const item = (id: string, kind: TodayItem['kind'], at: number): TodayItem => ({
    id,
    kind,
    title: id,
    at,
    href: '#/',
    actions: [],
  });
  // The cloud's own held note, and the same note from a computer, a newer comment, a question.
  const cloud = [item('held:n_1', 'held', 1), item('comment:c_1', 'comment', 5)];
  const computer = [item('held:n_1', 'held', 2), item('question:7', 'question', 3)];
  expect(mergeNeeds(cloud, computer).map((i) => [i.id, i.at])).toEqual([
    ['question:7', 3],
    ['comment:c_1', 5],
    ['held:n_1', 1],
  ]);
});

describe('with a team (the stand-in server)', () => {
  let dir: { path: string; cleanup: () => Promise<void> };
  let server: Backend;
  let repo: string;
  const people: Awaited<ReturnType<typeof teamPerson>>[] = [];
  beforeEach(async () => {
    dir = await tempDir('mypi-today-team-');
    server = await startBackend(dir.path, 'MyPi Cloud', { privateWorkspaces: true });
    repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'api' });
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  });
  afterEach(async () => {
    for (const p of people.splice(0)) {
      p.sync.stop();
      p.memory.close();
    }
    await server.close();
    await dir.cleanup();
  });

  it("a teammate's held note, comments, a conflict, a hand-off and a note for the handbook, each opening where it is shown", async (ctx) => {
    if (!server.privateWorkspaces || !server.joinTeam) return ctx.skip();
    const [a, b] = [
      await server.person('Alice', 'a@example.com'),
      await server.person('Bob', 'b@example.com'),
    ];
    const team = (
      await api<{ id: string }>(server.base, a.token, 'POST', 'teams', { name: 'Acme' }, 3)
    ).body;
    const shared = (
      await api<{ id: string }>(
        server.base,
        a.token,
        'POST',
        'projects',
        { name: 'api', remote: 'github.com/acme/api', team: team.id },
        3,
      )
    ).body;
    // A second project of the team: the same note in both may belong in the team's handbook.
    await api(
      server.base,
      a.token,
      'POST',
      'projects',
      { name: 'web', remote: 'github.com/acme/web', team: team.id },
      3,
    );
    await server.joinTeam(team.id, b.id);
    const alice = await teamPerson(dir.path, server.base, 'alice', a.token, repo);
    const bob = await teamPerson(dir.path, server.base, 'bob', b.token, repo);
    people.push(alice, bob);
    const flush = async () => {
      for (const p of [alice, bob, alice, bob]) {
        await p.sync.push();
        await p.sync.pull();
      }
    };
    await flush();
    const scope = alice.memory.project(repo).id;
    const add = (text: string, source: string, project = scope) =>
      alice.memory.items.add({ kind: 'project', type: 'lesson', project, text, source }, 'x');
    const note = add('Use yarn for installs', 'user');
    // The same convention in both of the team's projects.
    const web = alice.sync.projects().find((p) => p.name === 'web')!.project;
    const twice = 'Every pull request needs one review before it merges';
    const [first] = [add(twice, 'user'), add(twice, 'user', web)];
    // Alice's run is at work (no result shared yet), and another one shared its result.
    const runs = new TaskStore(alice.memory.db);
    for (const [id, name] of [
      ['t1', 'speed'],
      ['t2', 'flaky tests'],
    ])
      runs.create({
        id: id!,
        name: name!,
        project: scope,
        repo,
        specPath: `${name}.md`,
        specHash: 'h',
        spec: {},
        kind: 'optimize',
        isolation: 'worktree',
        direction: 'minimize',
      });
    // Alice's research learned something: Bob's copy waits for an OK.
    const learned = add('Caching the lockfile hash cut CI time', 'research:t1');
    const its = `team:${String(alice.sync.teamOf(scope)!.workspace ?? '')}`;
    const result = toHerself({ name: 'flaky tests', goal: 'Fewer flaky tests', state: 'done' });
    alice.sync.put('run', `${a.id}:t2`, shared.id, result, its);
    await flush();
    // Bob comments on Alice's note and on both runs; both correct the note at once (a conflict).
    const copy = bob.memory.items.list({ project: scope }).find((n) => n.uid === note.uid)!;
    const comment = await bob.route<{ uid: string }>('/team/comment', {
      on: `note:${note.uid}`,
      text: 'We moved to pnpm last week',
    });
    const onLive = await bob.route<{ uid: string }>('/team/comment', {
      on: `run:${a.id}:t1`,
      team: shared.id,
      text: 'Try a smaller batch',
    });
    const onResult = await bob.route<{ uid: string }>('/team/comment', {
      on: `run:${a.id}:t2`,
      text: 'Did it hold on CI?',
    });
    alice.memory.items.supersede(note.id, 'Use pnpm for installs', 'user correction');
    bob.memory.items.supersede(copy.id, 'Use npm ci for installs', 'user correction');
    await new Promise((r) => setTimeout(r, 2100));
    await alice.sync.push();
    await bob.sync.push();
    await flush();
    // And Alice hands her session's work to Bob.
    addEpisode(alice.memory.db, {
      project: scope,
      session: 'pi:s1',
      source: 'extract',
      ended: Date.now(),
      goal: 'Fix the flaky upload test',
      summary: 'Found that uploads retry without a backoff.',
      decisions: [],
      openThreads: ['Is the retry count right?'],
      nextStep: 'Add a backoff and a regression test',
    });
    await alice.route('/team/handoff/preview', { cwd: repo, to: 'Bob' });
    const handed = await alice.route<{ uid: string }>('/team/handoff', { cwd: repo, to: 'Bob' });
    await flush();

    const feedOf = (p: typeof alice) => todayFeed(service(p.memory, p.routes, dir.path), 0);
    const forBob = await feedOf(bob);
    const forAlice = await feedOf(alice);
    expect(byId(forBob, `held:${learned.uid}`)).toMatchObject({
      kind: 'held',
      project: { name: 'api' },
      title: 'Caching the lockfile hash cut CI time',
      detail: "From Alice, learned from a run or the web. It waits for a teammate's OK.",
      href: `#/memories/note/${bob.memory.items.list({ project: scope }).find((n) => n.uid === learned.uid)!.id}`,
      actions: [
        { label: 'OK it', route: 'memory/ok' },
        { label: 'Wrong', route: 'memory/wrong' },
      ],
    });
    expect(byId(forAlice, `comment:${comment.uid}`)).toMatchObject({
      kind: 'comment',
      title: 'We moved to pnpm last week',
      detail: 'Bob on your note: Use yarn for installs',
      href: `#/memories/note/${note.id}`,
      actions: [{ label: 'Dismiss', route: 'team/dismiss', body: { uid: comment.uid } }],
    });
    // A comment on a run opens the run: its own page while it works, its shared result after.
    expect(byId(forAlice, `comment:${onLive.uid}`)).toMatchObject({
      kind: 'comment',
      project: { name: 'api', scope },
      title: 'Try a smaller batch',
      detail: 'Bob on your run speed',
      href: '#/research/t1',
      actions: [
        { label: 'Use as direction', route: 'team/direction', body: { uid: onLive.uid } },
        { label: 'Dismiss', route: 'team/dismiss' },
      ],
    });
    expect(byId(forAlice, `comment:${onResult.uid}`)).toMatchObject({
      detail: 'Bob on your run flaky tests',
      href: `#/team/run/${encodeURIComponent(`${a.id}:t2`)}`,
    });
    // A conflict opens the note it is about.
    expect(byId(forAlice, `conflict:${note.uid}`)).toMatchObject({
      kind: 'conflict',
      title: 'Use pnpm for installs',
      detail: 'Bob changed it at the same time: Use npm ci for installs',
      href: `#/memories/note/${note.id}`,
      actions: [
        { label: 'Keep yours', route: 'team/conflict', body: { uid: note.uid, choice: 'keep' } },
        { label: 'Use theirs', body: { choice: 'other' } },
      ],
    });
    // A hand-off opens its project's page, where its work goes on; it says all it carries.
    const bobScope = bob.sync.projects().find((p) => p.name === 'api')!.project;
    expect(byId(forBob, `handoff:${handed.uid}`)).toMatchObject({
      kind: 'handoff',
      project: { name: 'api', scope: bobScope },
      title: 'Fix the flaky upload test',
      detail:
        'From Alice. Found that uploads retry without a backoff. Next: Add a backoff and a regression test. Open: Is the retry count right?',
      href: `#/p/${encodeURIComponent(bobScope)}`,
      actions: [{ label: 'Dismiss', route: 'team/handoff/dismiss', body: { uid: handed.uid } }],
    });
    // A note in two of the team's projects: the Team page suggested the handbook, now Today does.
    const wide = forAlice.needs.find((i) => i.title === twice);
    expect(wide).toMatchObject({
      kind: 'review',
      detail:
        "The same note is in api and web. In the team's handbook, MyPi recalls it in every project.",
      href: `#/memories/note/${first.id}`,
      actions: [
        { label: 'Move to handbook', route: 'memory/team-wide', body: { id: first.id } },
        { label: 'Dismiss', route: 'team/dismiss' },
      ],
    });
    expect(wide!.id).toMatch(/^review:teamwide:/);
    // No item opens the Team page: it keeps members and invites only now.
    expect([...forBob.needs, ...forAlice.needs].map((i) => i.href)).not.toContain('#/team');
    // The team records' ids are their own: MyPi Cloud names the same records the same way.
    const uids = new Set(server.records().map((r) => r.uid));
    for (const item of [...forBob.needs, ...forAlice.needs].filter((i) => i.kind !== 'review'))
      expect(uids, item.id).toContain(item.id.slice(item.id.indexOf(':') + 1));
    onRealRoutes([...forBob.needs, ...forAlice.needs]);
    // Each action is the route's own body: once done, the item is gone.
    const run = (p: typeof alice, item: TodayItem | undefined, which = 0) =>
      p.route(`/${item!.actions.at(which)!.route}`, item!.actions.at(which)!.body);
    await run(bob, byId(forBob, `held:${learned.uid}`));
    await run(bob, byId(forBob, `handoff:${handed.uid}`));
    await run(alice, byId(forAlice, `comment:${comment.uid}`));
    await run(alice, byId(forAlice, `comment:${onLive.uid}`), -1);
    await run(alice, byId(forAlice, `comment:${onResult.uid}`), -1);
    await run(alice, byId(forAlice, `conflict:${note.uid}`));
    await run(alice, wide, -1);
    // Bob has the conflict and the note for the handbook too: each computer answers for itself.
    expect((await feedOf(bob)).needs.map((i) => i.kind).sort()).toEqual(['conflict', 'review']);
    expect((await feedOf(alice)).needs).toEqual([]);
  }, 60_000);
});

describe('through the background service', () => {
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let env: Env;
  let repo: string;
  beforeAll(async () => {
    dir = await tempDir('mypi-today-web-');
    env = testEnv(dir.path);
    await mkdir(env.HOME, { recursive: true });
    await mkdir(join(dir.path, 'run'), { recursive: true });
    repo = await gitRepo(join(dir.path, 'toy'), { 'a.txt': 'toy' });
    await mypi(env, repo, 'setup');
    await mypi(env, repo, 'remember', 'The settings live in conf/settings.yaml');
  }, 60_000);
  afterAll(async () => {
    await mypi(env, repo, 'daemon', 'stop').catch(() => {});
    await dir.cleanup();
  });

  it('the page reads it and answers from it; a paired browser that may only watch gets the same items, with Open only', async () => {
    const { post } = await login(env, repo);
    // A run that asked something, and a note naming a file that is gone (as the daily job flags).
    const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
    let asked: number;
    try {
      new TaskStore(db).create({
        id: 't1',
        name: 'speed',
        project: null,
        repo,
        specPath: 'speed.md',
        specHash: 'h',
        spec: {},
        kind: 'optimize',
        isolation: 'worktree',
        direction: 'minimize',
      });
      asked = new Inbox(db).ask({
        task: 't1',
        askedBy: 'lead',
        text: 'Try 250 iterations next?',
        options: ['Yes', 'No'],
        defaultAnswer: 'No',
      }).id;
      db.prepare('UPDATE items SET review = ?').run(
        JSON.stringify({ reason: 'missing', paths: ['conf/settings.yaml'], at: Date.now() }),
      );
    } finally {
      db.close();
    }
    const reply = await post('today', { since: Date.now() - HOUR });
    expect(reply.status).toBe(200);
    const feed = reply.body as unknown as TodayFeed;
    expect(feed.needs.map((i) => i.id).sort()).toEqual([`question:${asked}`, 'review:all']);
    // A browser paired in view mode may ask for it, and gets the same items: the ids and links
    // the page needs survive the mask. Its page then offers Open only.
    expect(offeredOps('view')).toContain('today');
    expect(refusal('today', { since: 1 }, 'view', () => [])).toBeNull();
    expect(maskResult('today', feed)).toEqual(feed);
    const question = byId(feed, `question:${asked}`)!;
    const watching = (route: string) => offeredOps('view').includes(route);
    expect(actionsFor(question, watching)).toEqual([]);
    expect(actionsFor(question, () => true).map((a) => a.label)).toEqual(['Yes', 'No']);
    // The page answers with the action's own route and body.
    const yes = question.actions[0]!;
    expect((await post(yes.route, yes.body)).status).toBe(200);
    const after = (await post('today')).body as unknown as TodayFeed;
    expect(after.needs.map((i) => i.id)).toEqual(['review:all']);
  }, 60_000);
});
