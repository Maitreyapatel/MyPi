// What a session says of a goal its person took (0.36, STEP4 A3): whether its one check passed there, and nothing else that
// ran. Ben's agent runs commands in his folder, and Chen reads the card.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { recordCalls, recordResults, setSessionFlags } from '@mypi/memory';
import type { LocalGoalPage } from '@mypi/team';
import { agentRoutes } from '../../apps/mypi/src/daemon/agents.js';
import { sessionEvidence, snapshotChecks } from '../../apps/mypi/src/daemon/evidence.js';
import type { GoalChecked } from '../../apps/mypi/src/daemon/goal-work.js';
import {
  begin,
  ben,
  card,
  chen,
  goalWorld,
  quiet,
  ran,
  team,
  told,
  work,
  writes,
} from '../helpers/goal-work.js';
import { git, gitRepo } from '../helpers/tmp.js';
import { refusal, until } from '../helpers/two-projects.js';

goalWorld();

describe('the check, seen in a session', () => {
  const file = (text: string) => writeFileSync(join(team.repo, 'src/orders.js'), text);
  let id: string;
  let place: Awaited<ReturnType<typeof begin>>;
  beforeEach(async () => {
    place = await begin({}, { spawn: () => {} });
    id = await writes(chen, 'The orders route names its field state');
    await ben.route('/goals/act', { id, act: 'take' });
    git(team.repo, 'switch', '-q', '-c', 'state');
  });

  it('fails, passes, and is committed: the card says each, and names the commit', async () => {
    await ran('node test/state.test.js', false);
    await until(async () => (await card(chen, id)).failed);
    expect((await card(chen, id)).line.parts.at(-1)).toEqual({ text: 'fails' });
    file("exports.field = () => 'state';\n");
    await ran('node test/state.test.js', true);
    await until(async () => (await card(chen, id)).column === 'checked');
    expect(await card(chen, id)).toMatchObject({ branch: 'state', passed: { how: 'session' } });
    expect((await card(chen, id)).passed!.commit).toBeUndefined();
    await work.settle();
    expect((await card(chen, id)).passed!.commit).toBeUndefined();
    git(team.repo, 'commit', '-qam', 'Name it');
    await work.settle();
    const head = git(team.repo, 'rev-parse', 'HEAD');
    await until(async () => (await card(chen, id)).passed?.commit === head);
    // The pull request with that commit stays checked; the next commit does not.
    team.server.fake.goals.pull('state', { number: 7, state: 'open', head, headAt: Date.now() });
    await until(async () => (await card(chen, id)).pull);
    expect((await card(chen, id)).column).toBe('checked');
    team.server.fake.goals.pull('state', {
      number: 7,
      state: 'open',
      head: 'f'.repeat(40),
      headAt: Date.now(),
    });
    await until(async () => (await card(chen, id)).column === 'work');
  }, 30_000);

  it('another change went into the commit: it is not the one that passed', async () => {
    file("exports.field = () => 'state';\n");
    await ran('node test/state.test.js', true);
    await until(async () => (await card(chen, id)).column === 'checked');
    file("exports.field = () => 'state ';\n");
    git(team.repo, 'commit', '-qam', 'Something else');
    await work.settle();
    await quiet();
    expect((await card(chen, id)).passed!.commit).toBeUndefined();
  }, 30_000);

  it('only this command counts, in this project, and never what was printed', async () => {
    for (const command of ['node test/orders.test.js', 'npm test', 'echo node test/state.test.js'])
      await ran(command, true);
    mkdirSync(join(team.dir, 'elsewhere'), { recursive: true });
    await ran('node test/state.test.js', true, { cwd: join(team.dir, 'elsewhere') });
    // Its result is hidden by the pipe: nobody can say that it passed.
    await ran('node test/state.test.js | tail -1', true);
    await quiet();
    expect(told()).toEqual([]);
    await ran('node test/state.test.js && git status', true);
    await until(async () => (await card(chen, id)).column === 'checked');
    for (const { body } of told())
      expect(
        Object.keys(body).every((key) => ['branch', 'passed', 'failed', 'run'].includes(key)),
      ).toBe(true);
  }, 30_000);

  it('another command’s result on the same line is not the goal’s, nor is one of another folder', async () => {
    const beside = join(team.dir, 'beside');
    await gitRepo(beside, { 'a.txt': '1' });
    mkdirSync(join(team.repo, 'web'), { recursive: true });
    for (const [command, ok] of [
      // Its own result is lost here: only the last one's is known.
      ['node test/state.test.js; npm test', true],
      ['node test/state.test.js | tail -5; npm run typecheck', false],
      // It may not have run at all.
      ['npm ci && node test/state.test.js', false],
      ['node test/state.test.js && git push', false],
      ['cd ../beside && node test/state.test.js', true],
      ['npm test && cd ../beside && node test/state.test.js', true],
      ['cd ../beside && node test/state.test.js', false],
      ['cd web && node test/state.test.js', true],
      // More words are another command.
      ['node test/state.test.js --only names', true],
    ] as const)
      await ran(command, ok);
    await ran('node test/state.test.js', true, { cwd: join(team.repo, 'web') });
    await quiet();
    expect(told()).toEqual([]);
    // And these are its own.
    await ran(`cd ${team.repo} && node test/state.test.js`, false);
    await until(async () => (await card(chen, id)).failed);
    await ran('npm ci && node test/state.test.js && git push', true);
    await until(async () => (await card(chen, id)).passed);
  }, 30_000);

  it('a line that prints the check’s own exit code says how it ended, whatever runs after it', async () => {
    const line = 'node test/state.test.js; echo "exit=$?"; npm test 2>&1 | tail -n 12';
    await ran(line, true, { printed: 'SECRETWORD status\nexit=1\nok 12 of 12' });
    await until(async () => (await card(chen, id)).failed);
    await ran(line, true, { printed: 'exit=0\nok 12 of 12' });
    await until(async () => (await card(chen, id)).column === 'checked');
    // Only the number is kept, also here.
    const kept = ben.memory.db.prepare('SELECT * FROM session_checks').all();
    expect(JSON.stringify([kept, told()])).not.toMatch(/SECRETWORD|12 of 12/);
  }, 30_000);

  it('two sessions read together, the older check last: the newest one counts', async () => {
    const now = Date.now();
    for (const [session, ok, at] of [
      ['one', false, now + 2000],
      ['two', true, now + 1000],
    ] as const) {
      recordCalls(
        ben.memory.db,
        session,
        [{ call: session, tool: 'shell', command: 'node test/state.test.js', at } as never],
        { cwd: team.repo, branch: null },
      );
      recordResults(ben.memory.db, session, [{ call: session, ok, at } as never]);
    }
    await snapshotChecks(ben.memory.db);
    await until(async () => (await card(chen, id)).failed);
    await quiet();
    expect((await card(chen, id)).column).toBe('work');
  }, 30_000);

  it('while its pull request is open, the same command on another branch says nothing of it', async () => {
    await ran('node test/state.test.js', false);
    await until(async () => (await card(chen, id)).branch === 'state');
    const head = git(team.repo, 'rev-parse', 'HEAD');
    team.server.fake.goals.pull('state', { number: 7, state: 'open', head, headAt: Date.now() });
    await until(async () => (await card(ben, id)).pull);
    git(team.repo, 'switch', '-q', '-c', 'a-typo');
    await ran('node test/state.test.js', true);
    await quiet();
    expect(await card(chen, id)).toMatchObject({ column: 'work', branch: 'state' });
    git(team.repo, 'switch', '-q', 'state');
    await ran('node test/state.test.js', true);
    await until(async () => (await card(chen, id)).passed);
  }, 30_000);

  it('a commit is named only when all that the check saw is known', async () => {
    // More files than are kept with a check.
    mkdirSync(join(team.repo, 'many'));
    for (let i = 0; i < 230; i++) writeFileSync(join(team.repo, 'many', `${1000 + i}.txt`), 'x');
    git(team.repo, 'add', '-A');
    file("exports.field = () => 'state';\n");
    await ran('node test/state.test.js', true);
    await until(async () => (await card(chen, id)).column === 'checked');
    file("exports.field = () => 'broken since';\n");
    git(team.repo, 'commit', '-qam', 'Many files, and another change');
    await work.settle();
    await quiet();
    expect((await card(chen, id)).passed!.commit).toBeUndefined();
    // No branch that all others come from.
    for (const ref of git(team.repo, 'for-each-ref', '--format=%(refname)').split('\n'))
      if (ref !== 'refs/heads/state') git(team.repo, 'update-ref', '-d', ref);
    file("exports.field = () => 'state';\n");
    await ran('node test/state.test.js', true);
    file("exports.field = () => 'broken again';\n");
    git(team.repo, 'commit', '-qam', 'Something else');
    await work.settle();
    await quiet();
    expect((await card(chen, id)).passed!.commit).toBeUndefined();
  }, 30_000);

  it('the branch is the one git names there, never that of the session’s own project', async () => {
    const hidden = join(team.dir, 'hidden');
    await gitRepo(hidden, { 'a.txt': '1' });
    git(hidden, 'switch', '-q', '-c', 'merger-with-initech');
    const where = { cwd: hidden, branch: 'merger-with-initech' };
    // The session works in another project, and one command of it runs here (Codex names a folder with each call).
    git(team.repo, 'switch', '-q', '--detach');
    await ran('node test/state.test.js', true, { ...where, at: team.repo });
    await until(async () => (await card(chen, id)).passed);
    expect((await card(chen, id)).branch).toBeNull();
    git(team.repo, 'switch', '-q', 'state');
    await ran('node test/state.test.js', true, { ...where, at: team.repo });
    await until(async () => (await card(chen, id)).branch === 'state');
    expect(JSON.stringify(told())).not.toContain('merger');
  }, 30_000);

  it('a copy that MyPi made for a run, and a project that is taken off this computer, say nothing', async () => {
    const copy = join(place.context.dirs.worktrees, 'a-private-run', 'lane-1');
    mkdirSync(join(copy, '..'), { recursive: true });
    git(team.repo, 'worktree', 'add', '-q', '-b', 'mypi/tell-nobody', copy);
    await ran('node test/state.test.js', true, { cwd: copy });
    await quiet();
    expect(told()).toEqual([]);
    const { goals } = ben.sync;
    const flush = goals!.flush;
    Object.assign(goals!, { flush: () => Promise.resolve() });
    await ran('node test/state.test.js', true);
    ben.sync.removeProject(team.acme.api);
    await flush();
    expect(told()).toEqual([]);
  }, 30_000);

  it('a session that keeps nothing: neither its check nor, later, its commit is told', async () => {
    const at = Date.now();
    ben.memory.db
      .prepare(
        `INSERT INTO sessions(id, file, cwd, started, last_activity, agent, paused)
         VALUES ('s1', 'x', ?, ?, ?, 'claude-code', 0)`,
      )
      .run(team.repo, at, at);
    const pause = (paused: boolean) => setSessionFlags(ben.memory.db, 's1', { paused });
    file("exports.field = () => 'state';\n");
    await ran('node test/state.test.js', true);
    await until(async () => (await card(chen, id)).column === 'checked');
    pause(true);
    git(team.repo, 'commit', '-qam', 'Name it');
    const before = told().length;
    await work.settle();
    // One that ended before the pause, and was looked at after it.
    await ran('node test/state.test.js', false);
    await quiet();
    expect(told().slice(before)).toEqual([]);
  }, 30_000);

  it.each([
    ['given back and taken again', 'free', 'take'],
    ['done and opened again', 'done', 'again'],
  ])(
    '%s: what passed before is not told with the next commit',
    async (_, over, anew) => {
      file("exports.field = () => 'state';\n");
      await ran('node test/state.test.js', true);
      await until(async () => (await card(chen, id)).column === 'checked');
      await ben.route('/goals/act', { id, act: over });
      await ben.route('/goals/act', { id, act: anew });
      const before = told().length;
      git(team.repo, 'commit', '-qam', 'Name it');
      await work.settle();
      await quiet();
      expect(told().slice(before)).toEqual([]);
      expect((await card(chen, id)).column).toBe('work');
    },
    30_000,
  );
});

describe('an agent that works in the project', () => {
  const NOTE = 'MyPi sees by itself when a check passes';
  const asks = async (session: string, prompt = 'Please have a look at the orders route') =>
    (
      await ben.route<{ context: string }>('/agent/prompt', {
        ...{ agent: 'claude-code', session, cwd: team.repo, prompt },
      })
    ).context;
  let place: Awaited<ReturnType<typeof begin>>;
  let id: string;
  beforeEach(async () => {
    place = await begin({}, { spawn: () => {} });
    Object.assign(place.d, { goalsAt: (project: string) => ben.sync.goals!.atWork(project) });
    agentRoutes(place.d);
    id = await writes(chen, 'The orders route "names" its field state');
  });
  it('hears once a session which goal Ben has here, and how its check has to run', async () => {
    expect(await asks('one')).not.toContain(NOTE);
    await ben.route('/goals/act', { id, act: 'take' });
    // Also a session that is open already: Ben took it on the board meanwhile.
    const heard = await asks('one');
    expect(heard).toContain(
      `Goal #1 on the team's board is this person's: "The orders route 'names' its field state". It is done when \`node test/state.test.js\` passes.`,
    );
    expect(heard).toContain(NOTE);
    expect(await asks('one')).not.toContain(NOTE);
    expect(await asks('two')).toContain(NOTE);
    // It forgot what it was shown.
    await ben.route('/agent/start', {
      ...{ agent: 'claude-code', session: 'one', cwd: team.repo, source: 'compact' },
    });
    expect(await asks('one')).toContain(NOTE);
  });
  it('hears nothing of one that is checked, of a teammate’s, in another project, or where nothing is kept', async () => {
    expect(await asks('one')).not.toContain(NOTE);
    await ben.route('/goals/act', { id, act: 'take' });
    const at = Date.now();
    ben.memory.db
      .prepare(
        `INSERT INTO sessions(id, file, cwd, started, last_activity, agent, paused)
         VALUES ('claude:quiet', 'x', ?, ?, ?, 'claude-code', 1)`,
      )
      .run(team.repo, at, at);
    expect(await asks('quiet')).not.toContain(NOTE);
    const beside = join(team.dir, 'beside');
    await gitRepo(beside, { 'a.txt': '1' });
    const { context } = await ben.route<{ context: string }>('/agent/prompt', {
      ...{ agent: 'codex', session: 'three', cwd: beside, prompt: 'What is there to do here now' },
    });
    expect(context).not.toContain(NOTE);
    await ran('node test/state.test.js', true);
    await until(async () => (await card(ben, id)).column === 'checked');
    expect(await asks('four')).not.toContain(NOTE);
  });
});

describe('Ben asks whether it passes now', () => {
  const saw = 'node test/state.test.js';
  let id: string;
  const checks = (more: object = {}) =>
    ben.route<LocalGoalPage & { checked: GoalChecked }>('/goals/check', { id, saw, ...more });
  beforeEach(async () => {
    await begin({}, { spawn: () => {} });
    ben.sync.goals!.sandbox = () => true;
    id = await writes(chen, 'The orders route names its field state');
  });
  it('on his last commit, once, in a fresh copy: the card says so, and what it printed stays with him', async () => {
    expect(await refusal(checks())).toBe('Take it first. Then you can check it here.');
    await ben.route('/goals/act', { id, act: 'take' });
    git(team.repo, 'switch', '-q', '-c', 'state');
    writeFileSync(join(team.repo, 'src/orders.js'), "exports.field = () => 'state';\n");
    // Not committed: the copy has what the commit holds.
    const { checked, column } = await checks();
    expect([checked, column]).toMatchObject([{ passed: false, left: true }, 'work']);
    expect(checked.printed).toContain('SECRETWORD');
    git(team.repo, 'commit', '-qam', 'Name it');
    const now = await checks();
    const commit = git(team.repo, 'rev-parse', 'HEAD');
    expect(now).toMatchObject({
      checked: { passed: true, left: false, printed: '', commit },
      column: 'checked',
      branch: 'state',
      passed: { how: 'fresh', of: [1, 1], commit },
    });
    await until(async () => (await card(chen, id)).column === 'checked');
    expect(JSON.stringify(told())).not.toContain('SECRETWORD');
  }, 45_000);
  it('only he asks for it, with the command he saw, and on the branch of its open pull request', async () => {
    await ben.route('/goals/act', { id, act: 'take' });
    expect(await refusal(checks({ agent: 'claude-code' }))).toBe('Only you ask for this check.');
    expect(await refusal(checks({ saw: 'node test/other.test.js' }))).toMatch(/not as you saw it/);
    ben.sync.goals!.sandbox = () => false;
    expect(await refusal(checks())).toMatch(/cannot isolate it/);
    ben.sync.goals!.sandbox = () => true;
    git(team.repo, 'switch', '-q', '-c', 'state');
    await ran('node test/state.test.js', false);
    await until(async () => (await card(chen, id)).branch === 'state');
    const head = git(team.repo, 'rev-parse', 'HEAD');
    team.server.fake.goals.pull('state', { number: 7, state: 'open', head, headAt: Date.now() });
    git(team.repo, 'switch', '-q', '-c', 'other');
    expect(await refusal(checks())).toBe(
      "The goal's pull request is on state, and this folder is on other.",
    );
  }, 45_000);
});

it('a goal of a teammate makes no other command a check of a session’s evidence', async () => {
  await begin({}, { spawn: () => {} });
  const at = Date.now();
  ben.memory.db
    .prepare(
      `INSERT INTO sessions(id, file, cwd, started, last_activity, agent, paused)
       VALUES ('s1', 'x', ?, ?, ?, 'claude-code', 0)`,
    )
    .run(team.repo, at, at);
  const id = await writes(chen, 'It builds', { kind: 'command', command: 'make' });
  await ben.route('/goals/act', { id, act: 'take' });
  await ran('make deploy CUSTOMER=initech', true);
  await quiet();
  expect(told()).toEqual([]);
  expect((await sessionEvidence(ben, 's1')).checks).toEqual([]);
});
