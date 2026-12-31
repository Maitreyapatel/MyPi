// Experts at work (0.38, STEP2 in the plans): at a session's first prompt each used expert of the project in one line, the
// whole of one by `@name` (also in a short prompt) or by the tool, once a session; nothing for a proposal or in a paused
// session. The same for Claude Code (`/agent/prompt`) and Pi (`/recall`). The service's own handlers, called without a socket.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { join } from 'node:path';
import { changeExpert, listExperts, Memory, proposeExperts } from '@mypi/memory';
import { agentRoutes } from '../../apps/mypi/src/daemon/agents.js';
import { expertsPlugin } from '../../apps/mypi/src/daemon/experts.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { later } from '../helpers/later.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

type Route = (body: Record<string, unknown>) => unknown;
let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let routes: Map<string, Route>;
let repo: string;
let device = 0;

const call = async (route: string, body: Record<string, unknown>) => {
  await later();
  return (await routes.get(route)!(body)) as Record<string, unknown>;
};
const claude = (session: string) => ({
  agent: 'claude-code',
  session,
  transcript: null,
  cwd: repo,
});
const prompt = async (session: string, text: string) =>
  String((await call('/agent/prompt', { ...claude(session), prompt: text })).context);

beforeAll(async () => {
  dir = await tempDir();
  repo = await gitRepo(join(dir.path, 'ini'), { 'lib/a.js': 'x' });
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
  expertsPlugin(context);
  const project = memory.project(repo).id;
  const topic = (name: string, summary: string) =>
    Number(
      memory.db
        .prepare(
          'INSERT INTO topics(scope, name, summary, created, updated) VALUES (?, ?, ?, 1, 1)',
        )
        .run(project, name, summary).lastInsertRowid,
    );
  const note = (t: number, text: string, session: string) => {
    const id = memory.items.add(
      { kind: 'project', type: 'fact', project, text, source: `session:claude:${session}` },
      'test',
    ).id;
    memory.db.prepare('UPDATE items SET topic = ? WHERE id = ?').run(t, id);
  };
  const files = topic('Device files', 'Device files are latin1 [m:1]. A missing one exits 3.');
  for (const [text, s] of [
    ['Device config files are latin1-encoded; read them with latin1.', 'a'],
    ['The first of a repeated key is the one the device uses.', 'b'],
    ['A missing device file exits 3 with one line starting device:.', 'b'],
  ] as const)
    note(files, text, s);
  const repairs = topic('Repairs', 'Each repair starts with a test in test/regress.');
  for (const [text, s] of [
    ['Each repair starts with a failing test at test/regress/NUMBER.js.', 'c'],
    ['Repairs in lib/ours carry the issue number in a comment.', 'd'],
    ['Each repair gets a line in docs/changes.txt.', 'd'],
  ] as const)
    note(repairs, text, s);
  proposeExperts(memory.db);
  device = listExperts(memory.db, project).find((e) => e.slug === 'device-files')!.id;
  changeExpert(memory.db, device, { state: 'used' });
});
afterAll(async () => {
  memory.close();
  await dir.cleanup();
});

it('the first prompt gets each used expert in one line, inside the block; a proposal stays out', async () => {
  const text = await prompt('s1', 'Add a tool that shows a device file.');
  expect(text).toMatch(/^<mypi-recall>[\s\S]*<\/mypi-recall>$/);
  expect(text).toContain('Experts of this project');
  expect(text).toContain(
    '- @device-files (Device files): Device files are latin1. A missing one exits 3.',
  );
  expect(text).not.toContain('@repairs');
  // Once a session: the next prompt gets no list again.
  expect(await prompt('s1', 'Now make the output sorted by key please.')).not.toContain(
    'Experts of this project',
  );
});

it('@name brings the whole expert, also in a short prompt, once a session; a proposal too, since the person named it', async () => {
  await prompt('s2', 'Start on the device tool now.');
  const named = await prompt('s2', '@device-files ok');
  expect(named).toContain('All that the expert @device-files knows');
  expect(named).toContain('latin1-encoded');
  expect(named).toContain('starting device:.');
  expect(await prompt('s2', '@device-files again')).toBe('');
  expect(await prompt('s2', 'ask @repairs')).toContain('test/regress/NUMBER.js');
  // An unknown name brings nothing, and a short prompt stays without notes.
  expect(await prompt('s2', '@nobody ok')).toBe('');
});

it('in Pi the experts come as lines of the recall, with their refs', async () => {
  const recall = await call('/recall', {
    session: 'pi-1',
    cwd: repo,
    prompt: 'Read the device file.',
    first: true,
    exclude: [],
  });
  const lines = recall.lines as { ref: string; label: string; text: string }[];
  expect(lines.filter((l) => l.label === 'expert').map((l) => l.ref)).toEqual([`x:${device}`]);
  expect(String(recall.text)).toContain('@device-files');
});

it('in Pi a short prompt with @name brings the whole expert too, once a session', async () => {
  const pi = (prompt: string, first: boolean) =>
    call('/recall', { session: 'pi-2', cwd: repo, prompt, first, exclude: [] });
  await pi('Read the device file.', true);
  const named = await pi('@device-files ok', false);
  expect(String(named.text)).toContain('All that the expert @device-files knows');
  expect((named.lines as { ref: string }[]).some((l) => l.ref.startsWith('m:'))).toBe(true);
  expect(String((await pi('@device-files ok', false)).text)).not.toContain('All that the expert');
});

it('the tool brings an expert by name; for an unknown name it lists those in use', async () => {
  const found = await call('/memory/expert', { cwd: repo, name: '@device-files', session: 's3' });
  expect(found).toMatchObject({ found: true, name: 'device-files' });
  expect(String(found.text)).toContain('first of a repeated key');
  const missing = await call('/memory/expert', { cwd: repo, name: 'tests' });
  expect(missing).toMatchObject({ found: false });
  expect(String(missing.text)).toContain('Its experts: @device-files.');
  const uses = memory.db.prepare('SELECT how FROM expert_uses WHERE session = ?').all('s3');
  expect(uses).toEqual([{ how: 'tool' }]);
});

it('a paused session gets no experts', async () => {
  memory.db
    .prepare(
      `INSERT INTO sessions(id, file, cwd, started, last_activity, agent, paused) VALUES (?, 'f', ?, 1, 1, 'claude-code', 1)`,
    )
    .run('claude:s4', repo);
  expect(await prompt('s4', 'Add a tool that shows a device file.')).not.toContain(
    'Experts of this project',
  );
});

it('the page lists the used expert and the proposal, and the person can set one aside', async () => {
  const list = await call('/experts', { cwd: repo });
  const experts = list.experts as { slug: string; state: string; projectName: string }[];
  expect(experts.map((e) => [e.slug, e.state])).toEqual([
    ['device-files', 'used'],
    ['repairs', 'proposed'],
  ]);
  const changed = await call('/experts/change', { id: device, state: 'aside' });
  expect(changed.expert).toMatchObject({ state: 'aside' });
  expect(await prompt('s5', 'Add a tool that shows a device file.')).not.toContain(
    'Experts of this project',
  );
});
