// `/evidence/get` (0.33, STEP1 E2): which evidence a folder's work has, and its card. A run named,
// a session named, a run whose result is on this branch, a session that checked this branch, or
// nothing. It reads only: the repository, its index and its worktree stay as they were.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Memory, reachNote } from '@mypi/memory';
import { parseSpec, TaskStore } from '@mypi/research';
import {
  evidenceProblem,
  readCard,
  runSessionId,
  type ConfirmationView,
  type EvidenceV2,
} from '@mypi/shared';
import { forgetFolders } from '../../apps/mypi/src/daemon/evidence.js';
import { evidenceRoutes, type EvidenceAnswer } from '../../apps/mypi/src/daemon/evidence-route.js';
import type { DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { spec } from '../helpers/research.js';
import { onServer } from '../helpers/on-server.js';
import { git, gitRepo, tempDir, writeSession } from '../helpers/tmp.js';

let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let sessions: string;
let routes: Map<string, (body: Record<string, unknown>) => unknown>;
let queued: string[];
let resolved: [string, string | undefined, string | undefined][];
let n = 0;

const write = (path: string, content: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
const commit = (message: string) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};
/** A shell call and its result, as Pi writes them. */
const ran = (command: string, isError = false, at = Date.now()) => {
  const id = `c${++n}`;
  const timestamp = new Date(at).toISOString();
  return [
    {
      type: 'message',
      id: `a-${id}`,
      timestamp,
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id, name: 'bash', arguments: { command } }],
      },
    },
    {
      type: 'message',
      id: `r-${id}`,
      timestamp,
      message: {
        role: 'toolResult',
        toolCallId: id,
        toolName: 'bash',
        content: [{ type: 'text', text: isError ? 'Tests 1 failed' : 'ok' }],
        isError,
      },
    },
  ];
};
const get = async (body: Record<string, unknown>) =>
  (await routes.get('/evidence/get')!(body)) as EvidenceAnswer;
/** Index what was written and keep the code each check saw: what the jobs loop does. */
const settle = () => get({ cwd: repo });

beforeEach(async () => {
  dir = await tempDir('mypi-evidence-route-');
  sessions = join(dir.path, 'sessions');
  mkdirSync(join(dir.path, 'vault'));
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions });
  repo = await gitRepo(join(dir.path, 'api'), {
    'src/due.ts': 'export const due = 1;\n',
    'a.json': '{"x": 100}\n',
    'b.json': '{"y": 100}\n',
    'metric.js': 'console.log(JSON.stringify({ score: 1 }));\n',
  });
  routes = new Map();
  queued = [];
  resolved = [];
  forgetFolders();
  evidenceRoutes(
    {
      memory,
      routes,
      log: () => undefined,
      // One job at a time, as the daemon's loop runs them: here, at once.
      jobs: {
        queue: async (name: string, fn: () => Promise<unknown>) => {
          queued.push(name);
          return fn();
        },
      },
      resolveSession: (agent: string, cwd: string | undefined, hint: string | undefined) => {
        resolved.push([agent, cwd, hint]);
        return 's-claude';
      },
    } as unknown as DaemonContext,
    { freshMs: 15_000 },
  );
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});

/**
 * A finished run of this repository that kept one change, confirmed, on its own branch. It starts
 * from the commit checked out, and goes back to `back` after.
 */
function keptRun(name = 'speed', back = 'main') {
  const store = new TaskStore(memory.db);
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', `mypi/${name}`);
  write('a.json', '{"x": 50}\n');
  const best = commit('halve x');
  git(repo, 'checkout', '-q', back);
  const parsed = parseSpec(
    spec('experiments: 1   agents: 1'),
    join(repo, `.mypi/research/${name}.md`),
  );
  const task = store.create({
    id: `${name}-1`,
    name,
    project: null,
    repo,
    specPath: `.mypi/research/${name}.md`,
    specHash: 'h',
    spec: parsed,
    kind: 'optimize',
    isolation: 'worktree',
    direction: 'minimize',
    agents: 1,
    autonomy: 'auto',
  });
  const confirmation: ConfirmationView = {
    pairs: [
      [200, 150],
      [202, 151],
      [198, 149],
    ],
    effect: 50,
    relative: 25,
    ci: [47.5, 52.5],
    verdict: 'confirmed',
    note: null,
    line: '200 → 150 (-25% ± 1.2%, 95% CI, 3 pairs): confirmed',
    commit: best,
    baseCommit: base,
  };
  store.update(task.id, {
    state: 'done',
    branch: `mypi/${name}`,
    baseCommit: base,
    bestCommit: best,
    baseline: 199,
    best: 148,
    confirmation,
    ended: Date.now(),
  });
  return { id: task.id, base, best };
}

describe('which evidence', () => {
  it('has none in a folder that is no repository, and says why', async () => {
    const plain = join(dir.path, 'plain');
    mkdirSync(plain);
    expect(await get({ cwd: plain })).toEqual({
      evidence: null,
      status: 'none',
      why: ['no-check'],
      card: null,
      summary: [
        'This folder is not in a git repository, so MyPi cannot tell which work is here.',
        'Run `mypi evidence` in a repository, or name a run with `--run`.',
      ],
      source: null,
      ref: null,
      branch: null,
      files: [],
      now: { by: 'record' },
    });
  });

  it('has none for a branch nobody checked, and says what makes some', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    const answer = await get({ cwd: repo });
    expect(answer).toMatchObject({ evidence: null, status: 'none', card: null, branch: 'ann/due' });
    expect(answer.summary).toEqual([
      'MyPi has no evidence of the work on this branch yet.',
      'Run a check here in an agent session, such as the tests, or start a run with `mypi research setup`.',
    ]);
  });

  it('reads a check that ended a moment ago: an index pass and the snapshot step come first', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    write('src/due.ts', 'export const due = 2;\n');
    const head = commit('the fix');
    await writeSession(sessions, 's1', repo, ran('pnpm test'));
    // Nothing indexed yet: the route does it.
    const answer = await get({ cwd: repo });
    expect(queued).toEqual(['evidence']);
    expect(answer).toMatchObject({
      status: 'complete',
      why: [],
      source: 'session',
      ref: 's1',
      branch: 'ann/due',
      files: [],
      now: { by: 'computer', head, total: 1 },
    });
    expect(evidenceProblem(answer.evidence)).toBeNull();
    expect(answer.evidence!.covers).toMatchObject({ commit: head, total: 1 });
    expect(readCard(answer.card!)).toEqual(answer.evidence);
    expect(answer.summary[0]).toBe('MyPi evidence: complete');
  });

  it('takes the session with the newest passed check on this branch, else the newest with a check', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    const t = Date.now();
    await writeSession(sessions, 's-passed', repo, ran('pnpm test', false, t - 60_000));
    await writeSession(sessions, 's-failed', repo, ran('pnpm test', true, t - 30_000));
    expect((await get({ cwd: repo })).ref).toBe('s-passed');
    // On another branch, neither checked anything.
    git(repo, 'checkout', '-q', '-b', 'ann/other');
    expect((await get({ cwd: repo })).evidence).toBeNull();
    await writeSession(sessions, 's-late', repo, ran('pnpm test', true, t - 10_000));
    await writeSession(sessions, 's-later', repo, ran('pnpm lint', true, t - 5_000));
    const answer = await get({ cwd: repo });
    expect(answer).toMatchObject({ ref: 's-later', status: 'none', why: ['no-pass', 'failed'] });
  });

  it('prefers the session of the agent that asks, when it checked this branch', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    const t = Date.now();
    await writeSession(sessions, 's-claude', repo, ran('pnpm test', true, t - 60_000));
    await writeSession(sessions, 's-other', repo, ran('pnpm test', false, t - 30_000));
    expect((await get({ cwd: repo })).ref).toBe('s-other');
    expect((await get({ cwd: repo, agent: 'claude-code', session: 'hint' })).ref).toBe('s-claude');
    expect(resolved).toEqual([['claude-code', repo, 'hint']]);
    // Pi knows its session itself: it is preferred too, and only when it checked this branch.
    expect((await get({ cwd: repo, agent: 'pi', session: 's-claude' })).ref).toBe('s-claude');
    expect((await get({ cwd: repo, agent: 'pi', session: 's-none' })).ref).toBe('s-other');
    // A session named by a person is that session, whatever it checked.
    await writeSession(sessions, 's-quiet', repo, ran('git status'));
    expect((await get({ cwd: repo, session: 's-quiet' })).evidence!.checks).toEqual([]);
  });

  it('finds a session named by its agent’s own id, and says so when there is none (B5 F3)', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    // Claude Code's own id, as a person sees it; MyPi keeps the session as `claude:<id>`.
    const own = '74fb8e55-1c2d-4e3f-9a0b-1c2d3e4f5a6b';
    memory.db
      .prepare("INSERT INTO sessions(id, file, cwd, agent) VALUES (?, 'c.jsonl', ?, 'claude-code')")
      .run(`claude:${own}`, repo);
    memory.db
      .prepare(
        `INSERT INTO session_checks(session, at, kind, cmd, check_kind, ok, cwd, branch)
         VALUES (?, ?, 'cmd', 'pnpm test', 'test', 1, ?, 'ann/due')`,
      )
      .run(`claude:${own}`, Date.now(), repo);
    const answer = await get({ cwd: repo, session: own });
    expect(answer).toMatchObject({ source: 'session', ref: `claude:${own}` });
    expect(answer.evidence!.checks).toMatchObject([{ command: 'pnpm test', result: 'passed' }]);
    // Its full id works as before.
    expect((await get({ cwd: repo, session: `claude:${own}` })).ref).toBe(`claude:${own}`);
    // An id that names no session: an error, not an empty card.
    await expect(get({ cwd: repo, session: 'nobody' })).rejects.toThrow(
      'No session "nobody" on this computer.',
    );
    // An agent's own session is only preferred, as before: no error.
    expect((await get({ cwd: repo, agent: 'pi', session: 'nobody' })).ref).toBe(`claude:${own}`);
  });

  it('judges a session of another project, named here, on its record alone (review 4)', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    write('secret-plan.ts', 'export const plan = 1;\n');
    commit('plan');
    const other = join(dir.path, 'web');
    mkdirSync(other);
    for (const { id, cwd } of [
      { id: 'claude:mine', cwd: repo },
      { id: 'claude:theirs', cwd: other },
    ]) {
      memory.db
        .prepare(
          "INSERT INTO sessions(id, file, cwd, agent) VALUES (?, 'c.jsonl', ?, 'claude-code')",
        )
        .run(id, cwd);
      memory.db
        .prepare(
          `INSERT INTO session_checks(session, at, kind, cmd, check_kind, ok, cwd, branch)
           VALUES (?, ?, 'cmd', 'pnpm test', 'test', 1, ?, 'ann/due')`,
        )
        .run(id, Date.now(), cwd);
    }
    // This project's session is judged against the code here.
    expect((await get({ cwd: repo, session: 'claude:mine' })).now).toMatchObject({
      by: 'computer',
    });
    // Another project's: this folder's commit and files are not its, so none of them go with it.
    const theirs = await get({ cwd: repo, session: 'claude:theirs' });
    expect(theirs).toMatchObject({
      source: 'session',
      ref: 'claude:theirs',
      now: { by: 'record' },
    });
    expect(JSON.stringify(theirs.now)).not.toContain('secret-plan');
  });

  it('takes a run whose result is on this branch and not yet in main, before an older session', async () => {
    const run = keptRun();
    git(repo, 'checkout', '-q', '-b', 'ann/speed');
    git(repo, 'merge', '-q', '--ff-only', run.best);
    await writeSession(sessions, 's1', repo, ran('pnpm test', false, Date.now() - 60_000));
    const answer = await get({ cwd: repo });
    expect(answer).toMatchObject({
      source: 'run',
      ref: 'speed',
      status: 'complete',
      branch: 'ann/speed',
      now: { by: 'computer', head: run.best, total: 1 },
    });
    // Built on the branch it is on now.
    expect(answer.evidence!.branch).toBe('ann/speed');
    expect(answer.evidence!.covers.commit).toBe(run.best);
    // The sessions were read too, fresh: a check that passed after the run's would come first.
    expect(queued).toEqual(['evidence']);
    // Once merged into main, it is no longer this branch's work.
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--ff-only', run.best);
    git(repo, 'checkout', '-q', 'ann/speed');
    expect((await get({ cwd: repo })).source).toBe('session');
  });

  it('takes a session whose check passed after the run’s, on the same branch (B5 F4)', async () => {
    const t = Date.now();
    const run = keptRun();
    new TaskStore(memory.db).update(run.id, { ended: t - 30_000 });
    git(repo, 'checkout', '-q', '-b', 'ann/speed');
    git(repo, 'merge', '-q', '--ff-only', run.best);
    await writeSession(sessions, 's-before', repo, ran('pnpm test', false, t - 60_000));
    // A check that failed after the run is no newer evidence of the work: the run stays.
    await writeSession(sessions, 's-failed', repo, ran('pnpm test', true, t - 10_000));
    expect(await get({ cwd: repo })).toMatchObject({ source: 'run', ref: 'speed' });
    // A new commit, and the tests pass on it after the run ended: the session's card.
    write('README.md', 'Read me.\n');
    const head = commit('a readme');
    await writeSession(sessions, 's-after', repo, ran('pnpm test', false, t));
    const answer = await get({ cwd: repo });
    expect(answer).toMatchObject({
      source: 'session',
      ref: 's-after',
      status: 'complete',
      branch: 'ann/speed',
      now: { by: 'computer', head },
    });
    // A run named is that run, whatever came after.
    expect(await get({ cwd: repo, run: 'speed' })).toMatchObject({ source: 'run', ref: 'speed' });
  });

  it('takes a run card’s base from the branch: a test added before the run counts (B5 F2)', async () => {
    const main = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'ann/speed');
    write('a.test.js', 'test("a", () => {});\n');
    const start = commit('a test for a');
    const run = keptRun('speed', 'ann/speed');
    expect(run.base).toBe(start);
    git(repo, 'merge', '-q', '--ff-only', run.best);
    const answer = await get({ cwd: repo });
    expect(answer).toMatchObject({ source: 'run', status: 'complete', files: [] });
    // What a pull request of this branch holds: the test, and the run's change.
    expect(answer.evidence!.base).toBe(main);
    expect(answer.evidence!.covers.files.map((f) => f.path)).toEqual(['a.json', 'a.test.js']);
    expect(answer.evidence!.covers.total).toBe(2);
    expect(answer.evidence!.gaps).not.toContainEqual({ kind: 'no-test-change' });
    // Its result not checked out (as when its record is sent to the team): from where the run's
    // own branch meets the main line, so the test still counts (B5 F6).
    git(repo, 'checkout', '-q', 'main');
    const named = await get({ cwd: repo, run: 'speed' });
    expect(named.evidence!.branch).toBe('mypi/speed');
    expect(named.evidence!.base).toBe(main);
    expect(named.evidence!.covers.files.map((f) => f.path)).toEqual(['a.json', 'a.test.js']);
    expect(named.evidence!.gaps).not.toContainEqual({ kind: 'no-test-change' });
    // A repository with no main line to meet: from where the run started, as before.
    git(repo, 'branch', '-q', '-m', 'main', 'trunk');
    const alone = await get({ cwd: repo, run: 'speed' });
    expect(alone.evidence!.base).toBe(start);
    expect(alone.evidence!.covers.files.map((f) => f.path)).toEqual(['a.json']);
  });

  it('names what changed after the run’s check', async () => {
    const run = keptRun();
    git(repo, 'checkout', '-q', '-b', 'ann/speed');
    git(repo, 'merge', '-q', '--ff-only', run.best);
    write('b.json', '{"y": 1}\n');
    // Only in the folder: no pull request holds it, so the card is as it was (0.33).
    expect(await get({ cwd: repo })).toMatchObject({ status: 'complete', files: [] });
    commit('change b');
    const answer = await get({ cwd: repo });
    expect(answer).toMatchObject({ status: 'partial', why: ['files-changed'], files: ['b.json'] });
    expect(answer.card).toContain('**1 file changed after the check:** `b.json`.');
  });

  it('judges the committed code: a check of uncommitted work is partial until it is committed', async () => {
    // The third security review (F2): tests passed on a fix that was never committed, and the
    // card read complete while the pull request held none of it.
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    write('src/due.ts', 'export const due = 2;\n');
    await writeSession(sessions, 's1', repo, ran('pnpm test'));
    const uncommitted = await get({ cwd: repo });
    const head = git(repo, 'rev-parse', 'HEAD');
    expect(uncommitted).toMatchObject({
      source: 'session',
      status: 'partial',
      why: ['files-changed'],
      files: ['src/due.ts'],
      // What is judged and what would be sent: the commit, which lacks the fix.
      now: { by: 'computer', head, files: [], total: 0 },
    });
    expect(uncommitted.evidence!.covers).toMatchObject({ commit: null, total: 1 });
    // The same content, committed: the check covers exactly the code there is.
    const fix = commit('the fix');
    const committed = await get({ cwd: repo });
    expect(committed).toMatchObject({
      status: 'complete',
      why: [],
      files: [],
      now: { by: 'computer', head: fix, total: 1 },
    });
    // Other content committed in its place: partial again.
    write('src/due.ts', 'export const due = 3;\n');
    commit('another fix');
    expect(await get({ cwd: repo })).toMatchObject({ status: 'partial', why: ['files-changed'] });
  });

  it('gives a run or a session that is named, wherever its work is', async () => {
    const run = keptRun();
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    await writeSession(sessions, 's1', repo, ran('pnpm test'));
    await settle();
    git(repo, 'checkout', '-q', 'main');
    // The run's result is not checked out: it is judged as its branch holds it.
    const named = await get({ cwd: repo, run: 'speed' });
    expect(named).toMatchObject({
      source: 'run',
      ref: 'speed',
      status: 'complete',
      branch: 'main',
      now: { by: 'computer', head: run.best },
    });
    expect(named.evidence!.branch).toBe('mypi/speed');
    // From a folder that is no repository too.
    const plain = join(dir.path, 'plain');
    mkdirSync(plain);
    expect(await get({ cwd: plain, run: run.id })).toMatchObject({
      ref: 'speed',
      status: 'complete',
    });
    expect(await get({ cwd: repo, session: 's1' })).toMatchObject({ source: 'session', ref: 's1' });
    await expect(get({ cwd: repo, run: 'nope' })).rejects.toThrow('No run "nope".');
  });

  it('reads only: the index, the worktree and HEAD stay as they were', async () => {
    const run = keptRun();
    git(repo, 'checkout', '-q', '-b', 'ann/speed');
    git(repo, 'merge', '-q', '--ff-only', run.best);
    write('b.json', '{"y": 1}\n');
    write('new.txt', 'new\n');
    await writeSession(sessions, 's1', repo, ran('pnpm test'));
    // `git status` may refresh the index itself: read it first.
    const status = git(repo, 'status', '--porcelain');
    const head = git(repo, 'rev-parse', 'HEAD');
    const index = readFileSync(join(repo, '.git', 'index'));
    await get({ cwd: repo });
    await get({ cwd: repo, run: 'speed' });
    await get({ cwd: repo, session: 's1' });
    expect(readFileSync(join(repo, '.git', 'index')).equals(index)).toBe(true);
    expect(git(repo, 'status', '--porcelain')).toBe(status);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });
});

describe('version 2: the team rules for the changed files, and who knows the area (0.34)', () => {
  /** The folder's project shared with the team Acme, with a handbook; Chen and Dara in it. */
  function team() {
    const project = memory.project(repo).id;
    const add = memory.db.prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES (?, ?, ?, ?, 'member', 1, 0, 't_acme')`,
    );
    add.run('p_api', project, 'api', 'github.com/acme/api');
    add.run('p_hb', 'handbook:t_acme', 'Acme handbook', 'handbook:t_acme');
    memory.db
      .prepare("INSERT INTO team_users(id, name) VALUES ('u_chen', 'Chen'), ('u_dara', 'Dara')")
      .run();
    return project;
  }
  /** A teammate's rule as it arrives from the server. */
  function rule(text: string, paths: string[] | null, author = 'u_chen', where?: string) {
    const uid = `n_rule${++n}`;
    const id = memory.items.applyRemote(
      uid,
      {
        project: where ?? memory.project(repo).id,
        text,
        type: 'convention',
        status: 'active',
        supersededBy: null,
        held: false,
        author,
        created: 1_766_000_000_000 + n * 1000,
        paths,
      },
      'test',
    )!;
    onServer(memory.db, where ?? memory.project(repo).id, id, { author });
    return { id, uid };
  }

  it('names the rules for the files, whether the agent had them, and who knows the area', async () => {
    git(repo, 'checkout', '-q', '-b', 'ann/due');
    write('src/due.ts', 'export const due = 2;\n');
    commit('the fix');
    await writeSession(sessions, 's1', repo, ran('pnpm test'));
    // Outside a team: version 2, with nothing in either list, and a card as before.
    const alone = await get({ cwd: repo });
    expect(alone.evidence).toMatchObject({ v: 2, rules: [], knows: [] });
    expect(alone.card).not.toContain('Team rules');
    const project = team();
    const reset = rule('Reset the clock in each test.', ['src/**']);
    const pool = rule('Keep due dates in UTC.\nThe server reads them so.', ['src/*.ts'], 'u_dara');
    rule('Commit messages say why.', null);
    rule('Docs use plain words.', ['docs/**']);
    const book = rule('Name files in kebab case.', ['**/*.ts'], 'u_dara', 'handbook:t_acme');
    reachNote(memory.db, 's1', reset.id, 'edit');
    const asked: Record<string, unknown>[] = [];
    routes.set('/team/experts', (b) => {
      asked.push(b);
      return [
        { name: 'Chen', why: 'wrote 1 rule for src/due.ts', notes: 0, runs: 0, examples: ['x'] },
        { name: 'Dara', why: 'wrote 2 rules for src/due.ts', notes: 0, runs: 0, examples: [] },
        { name: 'Eve', why: 'shared 1 note about src/due.ts', notes: 1, runs: 0, examples: [] },
      ];
    });
    const answer = await get({ cwd: repo });
    expect(asked).toEqual([{ paths: ['src/due.ts'], project }]);
    const e = answer.evidence as EvidenceV2;
    expect(evidenceProblem(e)).toBeNull();
    expect(e.rules).toEqual([
      {
        n: 1,
        uid: book.uid,
        first: 'Name files in kebab case.',
        author: 'Dara',
        paths: ['**/*.ts'],
        had: false,
      },
      {
        n: 2,
        uid: pool.uid,
        first: 'Keep due dates in UTC.',
        author: 'Dara',
        paths: ['src/*.ts'],
        had: false,
      },
      {
        n: 3,
        uid: reset.uid,
        first: 'Reset the clock in each test.',
        author: 'Chen',
        paths: ['src/**'],
        had: true,
      },
    ]);
    expect(e.knows).toEqual([
      { name: 'Chen', why: 'wrote 1 rule for src/due.ts' },
      { name: 'Dara', why: 'wrote 2 rules for src/due.ts' },
    ]);
    expect(answer.card).toContain(
      '**Team rules for these files**\n' +
        '1. Name files in kebab case (Dara) — the agent did not have it.\n' +
        '2. Keep due dates in UTC (Dara) — the agent did not have it.\n' +
        '3. Reset the clock in each test (Chen) — the agent had it.\n\n' +
        '**Knows this area:** Chen (wrote 1 rule for src/due.ts) and Dara (wrote 2 rules for src/due.ts).',
    );
    expect(readCard(answer.card!)).toEqual(e);
    // Who knows the area is not needed for the rules: a team route that fails leaves it empty.
    routes.set('/team/experts', () => {
      throw new Error('no team here');
    });
    expect((await get({ cwd: repo })).evidence).toMatchObject({ knows: [], rules: e.rules });
  });

  it("a run's rules: had, when the rule reached one of the run's agents", async () => {
    team();
    const run = keptRun();
    const json = rule('Keep JSON keys sorted.', ['a.json']);
    rule('Never change b.json by hand.', ['b.json']);
    git(repo, 'checkout', '-q', '-b', 'ann/speed');
    git(repo, 'merge', '-q', '--ff-only', run.best);
    const had = async () =>
      ((await get({ cwd: repo, run: 'speed' })).evidence as EvidenceV2).rules.map((r) => [
        r.uid,
        r.had,
      ]);
    expect(await had()).toEqual([[json.uid, false]]);
    reachNote(memory.db, runSessionId(run.id), json.id, 'lane');
    expect(await had()).toEqual([[json.uid, true]]);
  });
});
