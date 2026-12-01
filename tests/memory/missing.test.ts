import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { flagMissingPaths, keepReviewed, Memory } from '@mypi/memory';
import type { ItemType } from '@mypi/shared';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.24: notes about files the repository no longer has are flagged, recalled lower and never
// brought unasked. In real memories, 12 of 17 notes naming repository files named deleted ones.
let dir: Awaited<ReturnType<typeof tempDir>>;
let memory: Memory;
let repo: string;
let project: string;
beforeEach(async () => {
  dir = await tempDir();
  await mkdir(join(dir.path, 'vault'));
  repo = await gitRepo(join(dir.path, 'app'), {
    'src/app.ts': 'x',
    'packages/core/src/index.ts': 'x',
    'docs/guide.md': 'x',
  });
  memory = Memory.open({ vault: join(dir.path, 'vault'), sessions: join(dir.path, 's') });
  project = memory.project(repo).id;
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const note = (text: string, type: ItemType = 'fact') =>
  memory.items.add({ kind: 'project', type, project, text, source: 'test' }, 'test');
const flag = (id: number) => memory.items.get(id)!.review;

test('a note naming files that are gone is flagged with them; present files, prose and links are not', () => {
  const present = note('The entry point is src/app.ts.');
  const gone = note('Settings live in `src/config.ts`; see docs/guide.md for the rest.');
  const folder = note('The core package lives in packages/core.');
  const suffix = note('Exports are in core/src/index.ts.');
  const prose = note('Use and/or sparingly; docs at https://example.com/a/b, see @scope/pkg.');
  const otherRepo = note('In the other repo, server/routes are generated.');
  const words = note('Separate Browse/Continuity/Processing views; plan v0.4/v0.5; feat/v0.12.');
  expect(flagMissingPaths(memory.db)).toEqual({ missing: 1, cleared: 0 });
  expect(flag(gone.id)).toMatchObject({ reason: 'missing', paths: ['src/config.ts'] });
  for (const id of [present.id, folder.id, suffix.id, prose.id, otherRepo.id, words.id])
    expect(flag(id)).toBeNull();
  // Run again: nothing new; the flag stays as it was.
  expect(flagMissingPaths(memory.db)).toEqual({ missing: 0, cleared: 0 });
});

test('the flag clears when the files come back; kept, pinned and edited notes behave', async () => {
  const back = note('Settings live in src/config.ts.');
  const kept = note('The old plan is in docs/plan-v1.md.');
  const pinned = note('Deploys use ops/deploy.sh.');
  memory.items.pin(pinned.id, true, 'user');
  flagMissingPaths(memory.db);
  expect(flag(back.id)).toMatchObject({ reason: 'missing' });
  expect(flag(pinned.id)).toBeNull();
  keepReviewed(memory.db, kept.id);
  await writeFile(join(repo, 'src/config.ts'), 'x'); // on disk, not yet committed: present
  expect(flagMissingPaths(memory.db)).toEqual({ missing: 0, cleared: 1 });
  expect(flag(back.id)).toBeNull();
  expect(flag(kept.id)).toBeNull();
  // A correction clears the flag, as for other reasons.
  await rm(join(repo, 'src/config.ts'));
  flagMissingPaths(memory.db);
  memory.items.update(back.id, { text: 'Settings live in src/settings.ts.' }, 'edit', 'user');
  expect(flag(back.id)).toBeNull();
});

test('nothing is flagged when the project folder is gone', async () => {
  const gone = note('Settings live in src/config.ts.');
  await rm(repo, { recursive: true, force: true });
  expect(flagMissingPaths(memory.db)).toEqual({ missing: 0, cleared: 0 });
  expect(flag(gone.id)).toBeNull();
});

test('a flagged note is recalled below an equal fresh one and never comes unasked', async () => {
  const fresh = note('Run the upload tests with pnpm test:upload in src/app.ts.', 'convention');
  const stale = note('Run the upload tests with pnpm test:upload in src/upload.ts.', 'convention');
  flagMissingPaths(memory.db);
  expect(flag(stale.id)).toMatchObject({ reason: 'missing', paths: ['src/upload.ts'] });
  // Unasked at a session start: only the fresh convention.
  const brief = await memory.recall({ session: 's1', cwd: repo, prompt: '', first: true });
  expect(brief.lines.map((l) => l.ref)).toContain(`m:${fresh.id}`);
  expect(brief.lines.map((l) => l.ref)).not.toContain(`m:${stale.id}`);
  // Asked about: both may come, the flagged one lower and marked.
  const asked = await memory.recall({
    session: 's2',
    cwd: repo,
    prompt: 'how do I run the upload tests with pnpm test:upload?',
    first: false,
  });
  const refs = asked.lines.map((l) => l.ref);
  expect(refs.indexOf(`m:${fresh.id}`)).toBeLessThan(
    refs.includes(`m:${stale.id}`) ? refs.indexOf(`m:${stale.id}`) : Infinity,
  );
  if (refs.includes(`m:${stale.id}`))
    expect(asked.text).toContain('(some files it names are gone)');
});
