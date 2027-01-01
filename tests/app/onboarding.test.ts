import { expect, test } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { forgetDetected } from '@mypi/harness';
import { Memory } from '@mypi/memory';
import { TaskStore } from '@mypi/research';
import { getStarted, todayFeed } from '../../apps/mypi/src/daemon/home.js';
import { startShown } from '../../apps/web/src/today/feed.js';
import { helpLink, slug } from '../../apps/web/src/util.js';
import { fakeAgents } from '../helpers/fake-agents.js';
import { tempDir } from '../helpers/tmp.js';

test('help links stay inside the app and anchors match GitHub headings', () => {
  expect(helpLink('memory.md#projects-and-topics', 'get-started')).toBe(
    '#/help/memory/projects-and-topics',
  );
  expect(helpLink('./research.md', 'x')).toBe('#/help/research');
  expect(helpLink('#how-sure-is-the-result', 'research')).toBe(
    '#/help/research/how-sure-is-the-result',
  );
  expect(helpLink('../dev/architecture.md', 'x')).toBe(null);
  // On the public docs site the same links are ordinary pages and anchors.
  expect(helpLink('memory.md#projects-and-topics', 'x', true)).toBe(
    '/docs/memory#projects-and-topics',
  );
  expect(helpLink('#how-sure-is-the-result', 'research', true)).toBe('#how-sure-is-the-result');
  expect(helpLink('../dev/architecture.md', 'x', true)).toBe(null);
  expect(slug('How sure is the result?')).toBe('how-sure-is-the-result');
  expect(slug('Pi packages & settings')).toBe('pi-packages--settings');
});

test('Get started has the three steps, ticks them off from real data, can be hidden, and goes once a first run has finished', async () => {
  const dir = await tempDir('mypi-start-');
  // Which agents can run comes from PATH: none at first, then a stand-in Claude Code, signed in.
  const path = process.env.PATH;
  const empty = join(dir.path, 'empty');
  await mkdir(empty, { recursive: true });
  process.env.PATH = empty;
  forgetDetected();
  try {
    const agent = join(dir.path, 'pi');
    const state = join(dir.path, 'state');
    await mkdir(agent, { recursive: true });
    await mkdir(join(dir.path, 'vault'), { recursive: true });
    const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
    let llm: object | null = null;
    // Signed in, the person's progress anywhere comes from the server (stood in for here).
    let everywhere: { done: string[]; hidden: boolean; asked?: boolean | null } | null = null;
    const reports: unknown[] = [];
    const routes = new Map([
      [
        '/team/progress',
        (body: unknown) => {
          reports.push(body);
          return everywhere;
        },
      ],
    ]);
    const d = {
      memory,
      context: { dirs: { agent, state } },
      llm: async () => llm,
      routes,
    } as never;
    const ids = async () => (await getStarted(d)).steps.filter((s) => s.done).map((s) => s.id);
    const more = async () =>
      Object.fromEntries(((await getStarted(d)).more ?? []).map((m) => [m.id, m.done]));
    const start = await getStarted(d);
    expect(start.steps.map((s) => s.id)).toEqual(['install', 'connect', 'research']);
    // Every step but the install has a command to copy as it is.
    for (const step of start.steps) expect(step.commands?.length).toBeGreaterThan(0);
    // The research step opens the first-run page, and its link says so (0.32).
    expect(start.steps.find((s) => s.id === 'research')).toMatchObject({
      href: '#/start',
      hrefLabel: 'Find a goal',
    });
    expect(start.steps.filter((s) => s.hrefLabel).map((s) => s.id)).toEqual(['research']);
    // What the six steps until 0.31 also asked is worth doing later.
    expect(start.more?.map((m) => m.id)).toEqual([
      'session',
      'learn',
      'cloud',
      'search',
      'alerts',
      'remote',
      'import',
    ]);
    // 0.40: past conversations, into a draft first.
    expect(start.more?.find((m) => m.id === 'import')).toMatchObject({
      label: 'Import past conversations',
      command: 'mypi import',
      href: '#/memories/import',
    });
    expect(start.more?.find((m) => m.id === 'learn')).toMatchObject({
      label: 'Remember something',
      command: 'mypi remember "…"',
      href: '#/memories',
    });
    // No model in Pi and no agent that can run: only the install is done.
    expect(await ids()).toEqual(['install']);
    expect(reports.at(-1)).toEqual({ done: ['install'], hidden: false });
    // Claude Code, signed in, does the work: the agent step is done without Pi.
    process.env.PATH = fakeAgents(dir.path, { claude: {} });
    forgetDetected();
    expect(await ids()).toEqual(['install', 'connect']);
    // Too old a version cannot run.
    process.env.PATH = fakeAgents(join(dir.path, 'old'), { claude: { version: '0.1.0' } });
    forgetDetected();
    expect(await ids()).toEqual(['install']);
    // Pi with a model is an agent to do the work too.
    await writeFile(join(agent, 'auth.json'), JSON.stringify({ openai: {} }));
    llm = { label: 'x' };
    memory.items.add(
      { kind: 'profile', type: 'fact', project: null, text: 'Likes tea', source: 'user' },
      't',
    );
    memory.updateSettings({ ntfyTopic: 'mine' } as never);
    expect(await ids()).toEqual(['install', 'connect']);
    expect(await more()).toMatchObject({ learn: true, alerts: true, session: false, cloud: false });
    // It still tells the server all it saw, the old steps too.
    expect(reports.at(-1)).toEqual({ done: ['install', 'learn', 'connect'], hidden: false });
    // What the person did on another computer, or the server saw (a teammate), ticks here too.
    everywhere = { done: ['cloud', 'research'], hidden: false };
    expect(await ids()).toEqual(['install', 'connect', 'research']);
    expect((await more()).cloud).toBe(true);
    // In a team, what makes your MyPi answer teammates comes before a first run (0.35.1); in none, nothing of it.
    const steps = async () => (await getStarted(d)).steps.map((s) => s.id);
    everywhere = { done: ['cloud'], hidden: false, asked: null };
    expect(await steps()).toEqual(['install', 'connect', 'research']);
    everywhere = { done: ['cloud'], hidden: false, asked: false };
    expect(await steps()).toEqual(['install', 'connect', 'asked', 'research']);
    expect(await ids()).toEqual(['install', 'connect']);
    const asked = (await getStarted(d)).steps.find((s) => s.id === 'asked')!;
    expect(asked).toMatchObject({ label: 'Let teammates ask you', doc: 'team' });
    expect(asked.commands!.map((c) => c.command)).toEqual([
      'mypi remember "Staging runs on port 4310"',
      'mypi team share',
      'mypi team agent on',
    ]);
    everywhere = { done: ['cloud'], hidden: false, asked: true };
    expect(await ids()).toEqual(['install', 'connect', 'asked']);
    // Hidden on the dashboard: hidden here too.
    everywhere = { done: [], hidden: true };
    expect((await getStarted(d)).dismissed).toBe(true);
    everywhere = null;
    expect((await getStarted(d)).dismissed).toBe(false);
    memory.updateSettings({ getStarted: false } as never);
    expect((await getStarted(d)).dismissed).toBe(true);
    // Today shows it while a step is left and it is not hidden.
    expect(startShown(await getStarted(d))).toBe(false);
    memory.updateSettings({ getStarted: true } as never);
    expect(startShown(await getStarted(d))).toBe(true);
    expect(startShown({ ...(await getStarted(d)), steps: [] })).toBe(false);
    // Today's feed has it until a first run has finished; then never again.
    expect((await todayFeed(d, 0)).start?.steps).toHaveLength(3);
    const store = new TaskStore(memory.db);
    store.create({
      id: 't1',
      name: 'speed',
      project: null,
      repo: dir.path,
      specPath: 'speed.md',
      specHash: 'h',
      spec: {},
      kind: 'optimize',
      isolation: 'worktree',
      direction: 'minimize',
    });
    expect((await todayFeed(d, 0)).start).not.toBeNull();
    store.update('t1', { state: 'done', experiments: 2, ended: Date.now() });
    expect((await todayFeed(d, 0)).start).toBeNull();
    memory.close();
  } finally {
    process.env.PATH = path;
    forgetDetected();
    await dir.cleanup();
  }
});
