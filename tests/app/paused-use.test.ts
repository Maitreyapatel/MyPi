// A paused session keeps nothing (0.34, the third security review's N7): team rules still reach its
// agent, each once, but nothing counts as reached or cited, so nothing of it is ever sent to a team.
// The service's own handlers, called without a socket.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { useCounts, type TeamSync } from '@mypi/team';
import { agentRoutes } from '../../apps/mypi/src/daemon/agents.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

type Route = (body: Record<string, unknown>) => unknown;
let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let repo: string;
let rule = 0;
const routes = new Map<string, Route>();
const call = async (route: string, body: Record<string, unknown>) =>
  (await routes.get(route)!(body)) as Record<string, unknown>;
const edit = async (agent: string, session: string, file = 'tests/a.test.ts') =>
  (await call('/rules/at', { agent, session, cwd: repo, paths: [file] })).text;
const prompt = async (session: string) =>
  (
    await call('/agent/prompt', {
      agent: 'claude-code',
      session,
      transcript: null,
      cwd: join(repo, 'tests'),
      prompt: 'Why does the login page render slowly on phones?',
    })
  ).context;
const has = (text: unknown) => typeof text === 'string' && text.includes(`[m:${rule}]`);
/** What this computer would send for the rule. */
const counts = () => {
  const [{ reached, cited } = { reached: -1, cited: -1 }] = useCounts({
    db: memory.db,
  } as TeamSync);
  return { reached, cited };
};
const session = (id: string, flag: 'paused' | 'forgotten' | null) =>
  memory.db
    .prepare('INSERT INTO sessions(id, file, paused, forgotten) VALUES (?, ?, ?, ?)')
    .run(id, `${id}.jsonl`, Number(flag === 'paused'), Number(flag === 'forgotten'));

beforeAll(async () => {
  dir = await tempDir();
  repo = await gitRepo(join(dir.path, 'api'), { 'tests/a.test.ts': 'x' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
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
  const project = memory.project(repo).id;
  memory.db
    .prepare(
      `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
       VALUES ('p_api', ?, 'api', 'github.com/acme/api', 'member', 1, 0, 't_acme')`,
    )
    .run(project);
  rule = memory.items.applyRemote(
    'n_tests',
    {
      project,
      text: 'Reset fixtures between cases.',
      type: 'convention',
      status: 'active',
      supersededBy: null,
      held: false,
      author: 'u_ann',
      created: 1,
      paths: ['tests/**'],
    },
    'test',
  )!;
  memory.db
    .prepare(
      `INSERT INTO team_records(kind, uid, team, author, updated_by, version, data, seq, created, updated)
       VALUES ('note', 'n_tests', 'p_api', 'u_ann', 'u_ann', 1, '{}', 1, 1, 1)`,
    )
    .run();
});
afterAll(async () => {
  memory.close();
  await dir.cleanup();
});

describe('a paused session', () => {
  it('gets each rule once at an edit, and counts nothing', async () => {
    for (const flag of ['paused', 'forgotten'] as const) {
      session(`claude:${flag}`, flag);
      expect(has(await edit('claude-code', flag))).toBe(true);
      expect(await edit('claude-code', flag, 'tests/b.test.ts')).toBeNull();
      // Nor again with the next prompt.
      expect(has(await prompt(flag))).toBe(false);
      session(`pi-${flag}`, flag);
      expect(has(await edit('pi', `pi-${flag}`))).toBe(true);
      expect(await edit('pi', `pi-${flag}`)).toBeNull();
    }
    session('claude:asked', 'paused');
    expect(has(await prompt('asked'))).toBe(true);
    expect(await edit('claude-code', 'asked')).toBeNull();
    expect(memory.db.prepare('SELECT * FROM note_reach').all()).toEqual([]);
    expect(memory.db.prepare('SELECT * FROM session_edits').all()).toEqual([]);
    expect(counts()).toEqual({ reached: 0, cited: 0 });
  });

  it('cites a rule without counting it; one that goes on counts again', async () => {
    const cite = (id: string) => call('/memory/used', { session: id, cited: [`m:${rule}`] });
    expect(await cite('claude:asked')).toEqual({ used: 0 });
    expect(memory.items.require(rule)).toMatchObject({ cited: 0, useCount: 0 });
    expect(counts()).toEqual({ reached: 0, cited: 0 });
    session('claude:open', null);
    expect(has(await edit('claude-code', 'open'))).toBe(true);
    expect(await cite('claude:open')).toEqual({ used: 1 });
    expect(counts()).toEqual({ reached: 1, cited: 1 });
    // Paused from here on: what it did before stays, and nothing is added.
    await call('/memory/pause', { session: 'claude:open' });
    expect(await cite('claude:open')).toEqual({ used: 0 });
    expect(counts()).toEqual({ reached: 1, cited: 1 });
    await call('/memory/pause', { session: 'claude:open', paused: false });
    expect(await cite('claude:open')).toEqual({ used: 1 });
    expect(counts()).toEqual({ reached: 1, cited: 2 });
  });
});
