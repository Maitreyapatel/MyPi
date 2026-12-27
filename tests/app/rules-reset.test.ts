// After compaction or /clear an agent has forgotten what MyPi showed it (0.34, STEP2 R7): a team
// rule it was given may come again, at the next prompt or edit, also after the background service
// restarts. It still counts once a session. The service's own handlers, called without a socket.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { agentRoutes } from '../../apps/mypi/src/daemon/agents.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { later } from '../helpers/later.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

type Route = (body: Record<string, unknown>) => unknown;
let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let routes: Map<string, Route>;
let repo: string;
let tests: string;
let rule = 0;
const RULE = 'Reset fixtures between cases.';
// Prompts with no word of the rule: only where the session works can bring it.
const ASK = ['Why does the login page render slowly on phones?', 'Make the header sticky please.'];

/** The background service starting: its handlers, with nothing in memory but the database. */
function start() {
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  routes = new Map();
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
}
const call = async (route: string, body: Record<string, unknown>) => {
  await later();
  return (await routes.get(route)!(body)) as Record<string, unknown>;
};
const claude = (session: string) => ({ agent: 'claude-code', session, transcript: null });
/** What a Claude Code prompt gets, in the folder tests/. */
const prompt = async (session: string, text: string) =>
  String((await call('/agent/prompt', { ...claude(session), cwd: tests, prompt: text })).context);
/** What a Claude Code edit of tests/a.test.ts gets. */
const edit = async (session: string) =>
  (await call('/rules/at', { ...claude(session), cwd: repo, paths: ['tests/a.test.ts'] })).text;
const compact = (session: string, source = 'compact') =>
  call('/agent/start', { ...claude(session), cwd: tests, source });
const has = (text: unknown) => typeof text === 'string' && text.includes(`[m:${rule}]`);
const rows = (session: string) =>
  memory.db.prepare('SELECT how FROM note_reach WHERE session = ? AND item = ?').all(session, rule);

beforeAll(async () => {
  dir = await tempDir();
  repo = await gitRepo(join(dir.path, 'api'), { 'tests/a.test.ts': 'x', 'src/a.ts': 'x' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  tests = join(repo, 'tests');
  start();
  const project = memory.project(repo).id;
  memory.db
    .prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES ('p_api', ?, 'api', 'github.com/acme/api', 'member', 1, 0, 't_acme')`,
    )
    .run(project);
  memory.db.prepare("INSERT INTO team_users(id, name) VALUES ('u_ann', 'Ann')").run();
  rule = memory.items.applyRemote(
    'n_tests',
    {
      project,
      text: RULE,
      type: 'convention',
      status: 'active',
      supersededBy: null,
      held: false,
      author: 'u_ann',
      created: Date.now(),
      paths: ['tests/**'],
    },
    'test',
  )!;
});
afterAll(async () => {
  memory.close();
  await dir.cleanup();
});

describe('a team rule after compaction or /clear', () => {
  it('given at a prompt, not at the next one; after compaction, at the next one again', async () => {
    expect(has(await prompt('p1', ASK[0]!))).toBe(true);
    expect(has(await prompt('p1', ASK[1]!))).toBe(false);
    await compact('p1');
    // The first prompt after it has the brief again, and the rule in it.
    expect(has(await prompt('p1', ASK[1]!))).toBe(true);
    expect(has(await prompt('p1', ASK[0]!))).toBe(false);
    // An edit there now adds nothing either: the agent has the rule.
    expect(await edit('p1')).toBeNull();
    await compact('p1', 'clear');
    expect(has(await prompt('p1', ASK[0]!))).toBe(true);
    // Counted once for the session, the first way it came.
    expect(rows('claude:p1')).toEqual([{ how: 'prompt' }]);
  });

  it('given at an edit, not at the next one; after compaction, at the next one again', async () => {
    expect(has(await edit('e1'))).toBe(true);
    expect(await edit('e1')).toBeNull();
    // Another start (a resumed session) forgets nothing.
    await compact('e1', 'resume');
    expect(await edit('e1')).toBeNull();
    await compact('e1');
    expect(has(await edit('e1'))).toBe(true);
    expect(await edit('e1')).toBeNull();
    expect(rows('claude:e1')).toEqual([{ how: 'edit' }]);
  });

  it('holds across a restart: what came before the compaction does not hold the rule back', async () => {
    expect(has(await prompt('r1', ASK[0]!))).toBe(true);
    expect(has(await edit('r2'))).toBe(true);
    // A restart alone forgets nothing.
    memory.close();
    start();
    expect(has(await prompt('r1', ASK[1]!))).toBe(false);
    expect(await edit('r2')).toBeNull();
    await compact('r1');
    await compact('r2');
    memory.close();
    start();
    expect(has(await prompt('r1', ASK[1]!))).toBe(true);
    expect(has(await edit('r2'))).toBe(true);
    // And once again only.
    expect(has(await prompt('r1', ASK[0]!))).toBe(false);
    expect(await edit('r1')).toBeNull();
    expect(has(await prompt('r2', ASK[0]!))).toBe(false);
    expect(rows('claude:r1')).toEqual([{ how: 'prompt' }]);
    expect(rows('claude:r2')).toEqual([{ how: 'edit' }]);
  });

  it('in Pi too: after it compacts, the next prompt brings the rule again', async () => {
    const recall = async (first: boolean, text: string) =>
      (await call('/recall', { session: 'pi-1', cwd: tests, prompt: text, first })).text;
    expect(has(await recall(true, ASK[0]!))).toBe(true);
    expect(has(await recall(false, ASK[1]!))).toBe(false);
    await call('/session/compact', { session: 'pi-1' });
    expect(has(await recall(false, ASK[1]!))).toBe(true);
    expect(has(await recall(false, ASK[0]!))).toBe(false);
    expect(rows('pi-1')).toEqual([{ how: 'prompt' }]);
  });
});
