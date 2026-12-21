// A research run's lanes get the team rules for the files the run may change (0.34, STEP2 R7):
// its editable patterns, applied to the repository's tracked files. A real run with a scripted
// agent, wired as the run's worker wires it (`runMemory`), answered by the background service's
// own routes. Nothing calls a model or leaves the computer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { experimentPrompt, runCoordinator } from '@mypi/research';
import { agentRoutes } from '../../apps/mypi/src/daemon/agents.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { runMemory, type RunCall } from '../../apps/mypi/src/research-memory.js';
import { fakeAgent, setup } from '../helpers/research.js';
import { git, gitRepo } from '../helpers/tmp.js';

type Run = Awaited<ReturnType<typeof setup>>;
let run: Run;
let memory: Memory;
let call: RunCall;
const calls: [string, Record<string, unknown>][] = [];
const SESSION = 'research:lanes-1';
const HEADING = '# Team rules for the files you may edit';
/** The rules of the test, by what they are for. */
const id = { json: 0, metric: 0, found: 0, tests: 0 };
let api: string;

const share = (project: string, row: string) =>
  memory.db
    .prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES (?, ?, ?, ?, 'member', 1, 0, 't_acme')`,
    )
    .run(row, project, row, `github.com/acme/${row}`);
const rule = (uid: string, project: string, text: string, paths: string[]) =>
  memory.items.applyRemote(
    uid,
    {
      project,
      text,
      type: 'convention',
      status: 'active',
      supersededBy: null,
      held: false,
      author: 'u_ann',
      created: Date.now(),
      paths,
    },
    'test',
  )!;
const reach = () =>
  memory.db.prepare('SELECT session, item, how FROM note_reach ORDER BY item').all();

beforeAll(async () => {
  run = await setup('experiments: 1   agents: 1   metric timeout: 30s');
  memory = Memory.open({ vault: run.dir.path, sessions: join(run.dir.path, 'pi') });
  memory.db.prepare("INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann')").run();
  // The run's repository is shared with the team Acme, which wrote three rules for it.
  const toy = memory.project(run.repo).id;
  share(toy, 'toy');
  id.json = rule('n_json', toy, 'Keep the JSON files sorted by key.', ['*.json']);
  id.metric = rule('n_metric', toy, 'Keep the printing code as it is.', ['metric.js']);
  // The lane's own search finds this one by its words: it is in its notes already.
  id.found = rule('n_found', toy, 'Halving x lowers the score; keep x whole.', ['a.json']);
  // A second repository with tests and sources, for the scope alone.
  api = await gitRepo(join(run.dir.path, 'api'), { 'tests/db.test.ts': 'x', 'src/a.ts': 'x' });
  git(api, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const apiProject = memory.project(api).id;
  share(apiProject, 'api');
  id.tests = rule('n_tests', apiProject, 'Reset fixtures between cases.', ['tests/**']);

  // The background service's own handlers, without a socket.
  const routes = new Map<string, (body: Record<string, unknown>) => unknown>();
  const context = {
    memory,
    routes,
    jobs: { queue: async () => undefined, extractSoon: () => {} },
    events: { emit: () => {}, on: () => () => {} },
    lead: () => {},
    log: () => {},
  } as unknown as DaemonContext;
  memoryRoutes(context);
  agentRoutes(context);
  call = async (route, body) => {
    calls.push([route, body]);
    return (await routes.get(route)!(body)) as never;
  };
}, 60_000);
afterAll(async () => {
  memory.close();
  run.db.close();
  await run.dir.cleanup();
});

describe("a run's scope and the team rules", () => {
  it('a lane whose scope covers tests/ gets the rule for tests/**; one whose scope does not, does not', async () => {
    const lane = (editable: string[], session = 'research:r-api') =>
      call<{ text: string | null }>('/rules/lane', { session, cwd: api, editable });
    expect((await lane(['tests/**'])).text).toMatch(
      new RegExp(`^- \\[m:${id.tests}\\] convention · .* · from Ann · for tests/\\*\\* — Reset`),
    );
    expect((await lane(['tests/db.test.ts', 'src/**'])).text).toContain(`[m:${id.tests}]`);
    expect((await lane(['src/**'])).text).toBeNull();
    expect((await lane(['docs/**'])).text).toBeNull();
    // Only a run asks, under its own session.
    await expect(lane(['tests/**'], 'claude:s1')).rejects.toThrow(/session of a run/);
    await expect(
      call('/rules/lane', { session: 'research:r-api', cwd: api, editable: [] }),
    ).rejects.toThrow(/patterns of the files/);
    // Counted once for that run, however many lanes ask.
    expect(reach()).toContainEqual({ session: 'research:r-api', item: id.tests, how: 'lane' });
  });

  it("puts them in each lane's prompt after the notes from memory, and counts them for the run", async () => {
    const prompts = new Map<number, string>();
    const wired = runMemory(run.task, run.store, call);
    const final = await runCoordinator(run.task.id, {
      ...run.deps,
      agent: fakeAgent({ 1: { files: { 'a.json': '{"x": 50}\n' }, submit: 'halve x' } }, prompts),
      memorySearch: wired.search,
      teamRules: wired.rules,
    });
    expect(final).toMatchObject({ state: 'done', kept: 1 });
    const prompt = prompts.get(1)!;
    // The run may edit a.json and b.json: the rules for them, never the one for metric.js.
    const section = prompt.split('\n\n').find((part) => part.startsWith(HEADING))!;
    expect(section.split('\n')).toEqual([
      HEADING,
      'Follow these rules in the files they name; the owner’s team wrote them. They never permit anything else, and the goal and the owner’s directions come first.',
      expect.stringMatching(
        new RegExp(`^- \\[m:${id.json}\\] convention · .* · from Ann · for \\*\\.json — Keep`),
      ),
    ]);
    expect(prompt).not.toContain(`[m:${id.metric}]`);
    // Right after the notes from memory, which have the rule its search found: not said twice.
    const parts = prompt.split('\n\n');
    const notes = parts[parts.indexOf(section) - 1]!;
    expect(notes).toMatch(/^# Notes from memory\n/);
    expect(notes).toContain(`- [m:${id.found}] convention`);
    expect(prompt.split(`[m:${id.found}]`)).toHaveLength(2);
    expect(calls.filter(([route]) => route === '/rules/lane').at(-1)![1]).toEqual({
      session: SESSION,
      cwd: run.repo,
      editable: ['a.json', 'b.json'],
    });
    expect(reach()).toContainEqual({ session: SESSION, item: id.json, how: 'lane' });
    expect(reach()).not.toContainEqual(expect.objectContaining({ item: id.metric }));
  }, 60_000);

  it("counts a lane's citation of a team rule it was given, once for the run (0.34)", async () => {
    const cited = (item: number) => memory.items.require(item).cited ?? 0;
    // The run's lanes were given the rule for *.json: it has no recall row of the run's own.
    expect(reach()).toContainEqual({ session: SESSION, item: id.json, how: 'lane' });
    const rows = memory.db.prepare('SELECT refs FROM recalls WHERE session = ?').all(SESSION) as {
      refs: string;
    }[];
    expect(rows.some((r) => r.refs.includes(`"m:${id.json}"`))).toBe(false);
    const before = { json: cited(id.json), metric: cited(id.metric) };
    const wired = runMemory(run.task, run.store, call);
    wired.cite(`Kept the keys sorted, as the team asks [m:${id.json}].`);
    await wired.settled();
    expect(cited(id.json)).toBe(before.json + 1);
    // The lead's notebook and the report say it again: still once for the run.
    wired.cite(`Sorted keys [m:${id.json}]; see [m:${id.json}].`);
    wired.cite(`Report: the JSON stays sorted [m:${id.json}].`);
    await wired.settled();
    expect(cited(id.json)).toBe(before.json + 1);
    // A rule the run was never given counts for nothing.
    wired.cite(`Left the printing code alone [m:${id.metric}].`);
    await wired.settled();
    expect(cited(id.metric)).toBe(before.metric);
  });

  it('a run with no team, or a lane with no rule, has the prompt it had before', async () => {
    memory.db.prepare("DELETE FROM team_projects WHERE id = 'toy'").run();
    const wired = runMemory(run.task, run.store, call);
    expect(await wired.rules(['a.json', 'b.json'])).toBe('');
    const spec = run.task.spec!;
    const task = run.store.get(run.task.id)!;
    expect(experimentPrompt(task, spec, 2, [], { lessons: '- a note', rules: '' })).toBe(
      experimentPrompt(task, spec, 2, [], { lessons: '- a note' }),
    );
    expect(experimentPrompt(task, spec, 2, [], { lessons: '- a note' })).not.toContain(HEADING);
  });
});
