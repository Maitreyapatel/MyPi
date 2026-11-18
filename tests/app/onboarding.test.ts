import { expect, test } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { getStarted } from '../../apps/mypi/src/daemon/home.js';
import { helpLink, slug } from '../../apps/web/src/util.js';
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

test('Get started has the six steps, ticks them off from real data and can be hidden', async () => {
  const dir = await tempDir('mypi-start-');
  try {
    const agent = join(dir.path, 'pi');
    const state = join(dir.path, 'state');
    await mkdir(agent, { recursive: true });
    await mkdir(join(dir.path, 'vault'), { recursive: true });
    const memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
    let llm: object | null = null;
    // Signed in, the person's progress anywhere comes from the server (stood in for here).
    let everywhere: { done: string[]; hidden: boolean } | null = null;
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
    const start = await getStarted(d);
    expect(start.steps.map((s) => s.id)).toEqual([
      'install',
      'session',
      'learn',
      'cloud',
      'connect',
      'research',
    ]);
    // Every step but the install has a command to copy as it is.
    for (const step of start.steps) expect(step.commands?.length).toBeGreaterThan(0);
    expect(await ids()).toEqual(['install']);
    await writeFile(join(agent, 'auth.json'), JSON.stringify({ openai: {} }));
    llm = { label: 'x' };
    memory.items.add(
      { kind: 'profile', type: 'fact', project: null, text: 'Likes tea', source: 'user' },
      't',
    );
    memory.updateSettings({ ntfyTopic: 'mine', learnClaudeCode: true } as never);
    expect(await ids()).toEqual(['install', 'learn', 'connect']);
    expect((await getStarted(d)).more?.find((m) => m.id === 'alerts')?.done).toBe(true);
    // It tells the server what it saw.
    expect(reports.at(-1)).toEqual({ done: ['install', 'learn', 'connect'], hidden: false });
    // What the person did on another computer, or the server saw (a teammate), ticks here too.
    everywhere = { done: ['cloud', 'research'], hidden: false };
    expect(await ids()).toEqual(['install', 'learn', 'cloud', 'connect', 'research']);
    // Hidden on the dashboard: hidden here too.
    everywhere = { done: [], hidden: true };
    expect((await getStarted(d)).dismissed).toBe(true);
    everywhere = null;
    expect((await getStarted(d)).dismissed).toBe(false);
    memory.updateSettings({ getStarted: false } as never);
    expect((await getStarted(d)).dismissed).toBe(true);
    memory.close();
  } finally {
    await dir.cleanup();
  }
});
