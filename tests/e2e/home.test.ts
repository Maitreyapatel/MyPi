import { expect, test, vi } from 'vitest';
import { summaryText } from '../../apps/mypi/src/daemon/home.js';
import type { HomeView } from '@mypi/shared';

const view = (patch: Partial<HomeView> = {}): HomeView => ({
  summary: null,
  runs: [],
  questions: [],
  findings: [],
  memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
  since: 0,
  ...patch,
});
const run = {
  id: 'r',
  name: 'speed',
  kind: 'optimize' as const,
  metricName: 'ms',
  direction: 'minimize' as const,
  baseline: 200,
  best: 50,
  experiments: 8,
  kept: 3,
  maxExperiments: 10,
  openQuestions: 0,
  verdict: 'confirmed',
  focus: null,
  spark: [200, 50],
};

test('the morning summary says what happened, in plain words, from data', () => {
  expect(summaryText(view(), 0, 0)).toBe('A quiet day: nothing new in research or memory.');
  const text = summaryText(
    view({
      runs: [
        { ...run, state: 'done' },
        { ...run, id: 'q', name: 'loader', state: 'running', experiments: 4 },
      ],
      questions: [{ id: 1, task: 'q', name: 'loader', text: 'Keep going?' }],
      memory: { added: 5, changed: 2, forgot: 0, topics: 1 },
    }),
    12,
    2,
  );
  expect(text).toBe(
    'In the last day agents ran 12 experiments across 2 runs. speed finished: ms 200 → 50 (-75.0%), confirmed. ' +
      'Still running: loader (4/10). 1 question is waiting for you. Memory: 5 new notes, 2 changed; topics refreshed in 1 project.',
  );
});

test('the summary is written once a day after the chosen hour, and announced', async () => {
  const { openDb } = await import('@mypi/memory');
  const { homePlugin } = await import('../../apps/mypi/src/daemon/home.js');
  const { tempDir } = await import('../helpers/tmp.js');
  const { join } = await import('node:path');
  const dir = await tempDir('mypi-home-');
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const events: { type: string; text?: string }[] = [];
  const routes = new Map<string, (b: Record<string, unknown>) => unknown>();
  const d = {
    lead: (start: () => void) => start(),
    memory: {
      db,
      settings: () => ({ summaryHour: 8 }),
      embedder: undefined,
      options: { vault: join(dir.path, 'vault') },
    },
    context: { dirs: { agent: join(dir.path, 'no-pi') } },
    llm: async () => null,
    routes,
    events: {
      emit: (type: string, data: Record<string, unknown>) => events.push({ type, ...data }),
    },
  } as never;
  try {
    const { summarize } = homePlugin(d);
    const at = (h: number, dayOffset = 0) => new Date(2026, 10, 14 + dayOffset, h, 5).getTime();
    expect(summarize(at(7))).toBeNull();
    expect(summarize(at(9))?.text).toContain('quiet day');
    expect(summarize(at(15))).toBeNull(); // once a day
    expect(summarize(at(9, 1))).not.toBeNull();
    expect(events.filter((e) => e.type === 'mypi.summary')).toHaveLength(2);
    expect(
      ((await routes.get('/home')!({})) as { summary: { text: string } }).summary.text,
    ).toContain('quiet');
  } finally {
    db.close();
    await dir.cleanup();
  }
});

// 0.32: before the hour, "Write it now" cleared the last summary and wrote none, so Today said the
// summary "appears here each day". Asked for, it is written at once, whatever the hour.
test('Write it now writes the summary at once, before the hour or with summaries off', async () => {
  const { getMeta, openDb } = await import('@mypi/memory');
  const { homePlugin } = await import('../../apps/mypi/src/daemon/home.js');
  const { tempDir } = await import('../helpers/tmp.js');
  const { join } = await import('node:path');
  const dir = await tempDir('mypi-home-');
  const db = openDb(join(dir.path, 'mypi.sqlite'));
  const settings = { summaryHour: 8 };
  const events: { type: string }[] = [];
  const routes = new Map<string, (b: Record<string, unknown>) => unknown>();
  const d = {
    lead: () => {},
    memory: { db, settings: () => settings, embedder: undefined },
    context: { dirs: { agent: join(dir.path, 'no-pi') } },
    llm: async () => null,
    routes,
    events: { emit: (type: string) => events.push({ type }) },
  } as never;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const { summarize } = homePlugin(d);
    const write = () => routes.get('/home/summary')!({}) as { text: string; at: number } | null;
    vi.setSystemTime(new Date(2026, 10, 14, 6, 30));
    // The daily one waits for 8; asked for, it comes now.
    expect(summarize()).toBeNull();
    expect(write()).toEqual({ text: expect.stringContaining('quiet day'), at: Date.now() });
    expect(getMeta(db, 'summary')).toEqual({ text: expect.any(String), at: Date.now() });
    // Asked again, a new one replaces it; and with daily summaries off, it still comes.
    settings.summaryHour = -1;
    vi.setSystemTime(new Date(2026, 10, 14, 7, 10));
    expect(write()?.at).toBe(Date.now());
    expect(getMeta<{ at: number }>(db, 'summary')?.at).toBe(Date.now());
    expect(events.filter((e) => e.type === 'mypi.summary')).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    db.close();
    await dir.cleanup();
  }
});
