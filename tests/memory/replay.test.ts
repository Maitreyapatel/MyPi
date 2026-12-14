import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { judge, loggedUse, Memory, replay, replayCases } from '@mypi/memory';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { HashEmbedder } from '../helpers/hash-embedder.js';
import { fakeLlm } from '../helpers/fake-llm.js';

// 0.24: real messages replayed through recall as of when they were typed, the gate for memory changes.
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 20, 12);
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let project: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  const repo = await gitRepo(join(dir.path, 'app'), { 'README.md': '# app' });
  memory = Memory.open({
    vault: join(dir.path, 'vault'),
    sessions: join(dir.path, 'sessions'),
    embedder: new HashEmbedder(),
  });
  project = memory.project(repo).id;
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const note = (text: string, type: 'convention' | 'lesson', created: number) => {
  const item = memory.items.add({ kind: 'project', type, project, text, source: 'test' }, 'test');
  memory.db
    .prepare('UPDATE items SET created = ?, updated = ? WHERE id = ?')
    .run(created, created, item.id);
  return item.id;
};
const session = (id: string, agent: string, messages: [number, string][]) => {
  memory.db
    .prepare(
      'INSERT INTO sessions(id, file, project, cwd, started, last_activity, agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, `/x/${id}.jsonl`, project, '/x', messages[0]![0], messages.at(-1)![0], agent);
  messages.forEach(([at, text], i) =>
    memory.db
      .prepare('INSERT INTO archive(session, entry, role, at, text) VALUES (?, ?, ?, ?, ?)')
      .run(id, `u${i}`, 'user', at, text),
  );
};

test('replay shows each message what recall knew then, once per session', async () => {
  const old = note(
    'Run the docker integration suite with pnpm test:docker before a release.',
    'convention',
    NOW - 10 * DAY,
  );
  const later = note(
    'The docker integration suite needs the compose file in ops/compose.yaml.',
    'lesson',
    NOW + DAY,
  );
  session('pi-1', 'pi', [
    [NOW, 'how do I run the docker integration suite before the release?'],
    [NOW + 60_000, 'and run the docker integration suite again after the fix'],
  ]);
  const cases = replayCases(memory, NOW - DAY, NOW + 2 * DAY);
  expect(cases.map((c) => [c.agent, c.first])).toEqual([
    ['pi', true],
    ['pi', false],
  ]);
  const results = await replay(memory, cases);
  // The note learned a day later never shows; the one shown first is not shown again.
  expect(results[0]!.notes).toContain(old);
  expect(results.flatMap((r) => r.notes)).not.toContain(later);
  expect(results[1]!.notes).not.toContain(old);
  // Nothing was written: no recall log, no injection counts.
  expect(memory.db.prepare('SELECT count(*) AS n FROM recalls').get()).toEqual({ n: 0 });
  expect(memory.items.get(old)!.injected).toBe(0);
});

test('hook sessions: the brief at session start or with the first message; short follow-ups get nothing', async () => {
  note('Use pnpm, never npm, in this repository.', 'convention', NOW - DAY);
  session('cc-1', 'claude-code', [
    [NOW, 'fix the flaky upload test in the api package'],
    [NOW + 60_000, 'yes do it'],
  ]);
  const cases = replayCases(memory, NOW - DAY, NOW + DAY);
  const atStart = await replay(memory, cases, { hookBrief: 'start' });
  const withPrompt = await replay(memory, cases, { hookBrief: 'prompt' });
  // Either way the standing convention comes once, with the first message.
  expect(atStart[0]!.notes.length).toBeGreaterThan(0);
  expect(withPrompt[0]!.notes.length).toBeGreaterThan(0);
  expect(atStart[1]!.notes).toEqual([]);
  expect(withPrompt[1]!.notes).toEqual([]);
});

test('the judge labels shown notes and candidates once; a second run reuses the verdicts', async () => {
  const helpful = note(
    'Run the docker integration suite with pnpm test:docker before a release.',
    'convention',
    NOW - DAY,
  );
  const noise = note(
    'The docker logo in the docs is an SVG from the brand kit.',
    'lesson',
    NOW - DAY,
  );
  session('pi-2', 'pi', [[NOW, 'run the docker integration suite before the release please']]);
  const results = await replay(memory, replayCases(memory, NOW - DAY, NOW + DAY));
  const llm = fakeLlm([JSON.stringify({ helpful: [helpful] })]);
  const cache = join(dir.path, 'vault', 'eval', 'judged.jsonl');
  const first = await judge(memory, results, llm, { cache, max: 10 });
  expect(first.calls).toBe(1);
  expect(llm.calls[0]!.user).toContain(`[${helpful}]`);
  expect(first.judged).toBe(1);
  if (results[0]!.notes.includes(noise)) expect(first.precision).toBeLessThan(1);
  else expect(first.precision).toBe(1);
  const again = await judge(memory, results, llm, { cache, max: 10 });
  expect(again.calls).toBe(0);
  expect(again.precision).toBe(first.precision);
  expect(await readFile(cache, 'utf8')).toContain(`"note":${helpful}`);
  // The judge's calls are counted under their own purpose.
  expect(memory.db.prepare("SELECT calls FROM budget WHERE purpose = 'eval'").get()).toEqual({
    calls: 1,
  });
});

test('the recall log per agent: shown and cited', () => {
  session('cc-2', 'claude-code', [[NOW, 'anything']]);
  memory.db
    .prepare('INSERT INTO recalls(session, at, refs, tokens, cited) VALUES (?, ?, ?, ?, ?)')
    .run('cc-2', NOW, JSON.stringify(['m:1', 'm:2']), 50, JSON.stringify(['m:2']));
  expect(loggedUse(memory, NOW - DAY)).toEqual([
    { agent: 'claude-code', recalls: 1, shown: 2, cited: 1, applied: 0 },
  ]);
});
