import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { HashEmbedder } from '../helpers/hash-embedder.js';

// 0.24: notes about you come unasked only when pinned; the rest must match the first message. On
// real messages this kept 55 unhelpful notes out and lost one helpful one (judged replay).
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  repo = await gitRepo(join(dir.path, 'app'), { 'README.md': '# app' });
  memory = Memory.open({
    vault: join(dir.path, 'vault'),
    sessions: join(dir.path, 's'),
    embedder: new HashEmbedder(),
  });
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const aboutYou = (text: string) =>
  memory.items.add(
    { kind: 'profile', type: 'preference', project: null, text, source: 'test' },
    'test',
  );
const brief = async (prompt: string) =>
  (await memory.recall({ session: `s-${prompt}`, cwd: repo, prompt, first: true })).lines.map(
    (l) => l.ref,
  );

test('about you: pinned notes always, the rest when they match the first message', async () => {
  const pinned = aboutYou('Answer in short paragraphs, no bullet lists.');
  memory.items.pin(pinned.id, true, 'user');
  const docs = aboutYou('Prefers visual HTML documentation with architecture diagrams.');
  const site = aboutYou('The launch website should feel playful and bold.');
  const tests = await brief('fix the flaky upload test in the api client');
  expect(tests).toContain(`m:${pinned.id}`);
  expect(tests).not.toContain(`m:${docs.id}`);
  expect(tests).not.toContain(`m:${site.id}`);
  const writing = await brief('write the architecture documentation as an HTML page with diagrams');
  expect(writing).toContain(`m:${pinned.id}`);
  expect(writing).toContain(`m:${docs.id}`);
  expect(writing).not.toContain(`m:${site.id}`);
  // A brief with no message to match (or the old brief setting) keeps them all.
  expect(await brief('')).toEqual(
    expect.arrayContaining([`m:${pinned.id}`, `m:${docs.id}`, `m:${site.id}`]),
  );
  memory.updateSettings({ relevantBrief: false } as never);
  expect(await brief('fix the flaky upload test in the api client')).toEqual(
    expect.arrayContaining([`m:${docs.id}`, `m:${site.id}`]),
  );
});
