import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { addsLeft, Memory, replayLearning, SESSION_ADDS, WINDOW_ADDS } from '@mypi/memory';
import { assistantMsg, gitRepo, tempDir, userMsg, writeSession } from '../helpers/tmp.js';
import { fakeLlm } from '../helpers/fake-llm.js';

// 0.24: fewer, better notes. Before, a session added 10.5 notes on average (up to 62), and 20 of
// 424 notes were ever used. A window may add 3 notes, a session 8; the model is told how many.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
const SAID = [
  'we deploy with make ship',
  'tests run with pnpm vitest run',
  'the api lives in services/api',
  'logs go to the ops channel',
  'never push on fridays',
];
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  repo = await gitRepo(join(dir.path, 'repo'), { 'a.txt': 'a' });
  const sessions = join(dir.path, 'sessions');
  await writeSession(sessions, 'sx', repo, [
    userMsg(`Some facts: ${SAID.join('; ')}.`),
    assistantMsg('Noted.'),
  ]);
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions });
  await memory.index();
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const fiveAdds = JSON.stringify({
  ops: SAID.map((said) => ({
    op: 'add',
    kind: 'project',
    type: 'fact',
    text: `Fact: ${said}.`,
    quote: said,
  })),
  episode: { summary: 'Listed facts.' },
});
const fromSession = () =>
  (
    memory.db.prepare("SELECT count(*) AS n FROM items WHERE source = 'session:sx'").get() as {
      n: number;
    }
  ).n;

test('a window adds at most three notes, and the model is told how many it may add', async () => {
  const llm = fakeLlm([fiveAdds]);
  const result = await memory.extract('sx', llm);
  expect(llm.calls[0]!.user).toContain(`NEW NOTES ALLOWED: ${WINDOW_ADDS}`);
  expect(result?.added).toBe(WINDOW_ADDS);
  expect(result?.skipped).toBe(SAID.length - WINDOW_ADDS);
  expect(fromSession()).toBe(WINDOW_ADDS);
});

test('a session adds at most eight notes across its windows', () => {
  const add = (n: number) => {
    for (let i = 0; i < n; i++)
      memory.items.add(
        {
          kind: 'project',
          type: 'fact',
          project: memory.project(repo).id,
          text: `note ${fromSession()}`,
          source: 'session:sx',
        },
        'test',
      );
  };
  expect(addsLeft(memory.db, 'sx')).toBe(WINDOW_ADDS);
  add(SESSION_ADDS - 1);
  expect(addsLeft(memory.db, 'sx')).toBe(1);
  add(1);
  expect(addsLeft(memory.db, 'sx')).toBe(0);
});

test('learning again writes nothing, hides what the session itself taught, and reports the limits', async () => {
  // A note this session already taught must not make the replay think the fact is known.
  memory.items.add(
    {
      kind: 'project',
      type: 'fact',
      project: memory.project(repo).id,
      text: 'Fact: we deploy with make ship.',
      source: 'session:sx',
    },
    'test',
  );
  const before = memory.db.prepare('SELECT count(*) AS n FROM items').get();
  const journal = memory.db.prepare('SELECT count(*) AS n FROM journal').get();
  const llm = fakeLlm([fiveAdds]);
  const report = await replayLearning({ db: memory.db, items: memory.items, llm }, ['sx']);
  expect(llm.calls[0]!.user).not.toContain('Fact: we deploy with make ship.');
  expect(report).toMatchObject({ sessions: 1, windows: 1, calls: 1, duplicates: 0 });
  expect(report.added).toHaveLength(WINDOW_ADDS);
  expect(report.overLimit).toBe(SAID.length - WINDOW_ADDS);
  expect(memory.db.prepare('SELECT count(*) AS n FROM items').get()).toEqual(before);
  expect(memory.db.prepare('SELECT count(*) AS n FROM journal').get()).toEqual(journal);
  // Without limits (learning before 0.24), every grounded add counts.
  const open = await replayLearning(
    { db: memory.db, items: memory.items, llm: fakeLlm([fiveAdds]) },
    ['sx'],
    {
      limits: false,
    },
  );
  expect(open.added).toHaveLength(SAID.length);
});
