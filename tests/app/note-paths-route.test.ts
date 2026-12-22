// The background service's `/memory/save` and `/memory/edit` (0.34, STEP2 R6): each takes an
// optional `paths`, where the note applies. Nothing else changes in them.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import type { MemoryItem } from '@mypi/shared';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let memory: Memory;
let repo: string;
let call: (route: string, body: Record<string, unknown>) => MemoryItem & { batch?: string };

beforeEach(async () => {
  dir = await tempDir();
  memory = Memory.open({ vault: dir.path, sessions: join(dir.path, 'sessions') });
  repo = await gitRepo(join(dir.path, 'api'), { 'a.txt': 'a' });
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  const routes = new Map<string, (body: Record<string, unknown>) => unknown>();
  memoryRoutes({
    memory,
    routes,
    jobs: { queue: async () => undefined, extractSoon: () => {} },
    events: { emit: () => {}, on: () => () => {} },
  } as unknown as DaemonContext);
  call = (route, body) => routes.get(route)!(body) as MemoryItem & { batch?: string };
});
afterEach(async () => {
  memory.close();
  await dir.cleanup();
});
const RULE = 'Reset the database for each test file.';

describe('/memory/save', () => {
  it('keeps where a note applies; a note with paths is a project note', () => {
    const saved = call('/memory/save', {
      text: RULE,
      cwd: repo,
      paths: ['tests/**', 'src/db/*.ts'],
    });
    expect(saved).toMatchObject({ kind: 'project', paths: ['tests/**', 'src/db/*.ts'] });
    expect(memory.items.get(saved.id)!.paths).toEqual(['tests/**', 'src/db/*.ts']);
    // Without paths, as before; an empty list is none.
    expect(call('/memory/save', { text: 'Use pnpm, not npm.', cwd: repo }).paths).toBeNull();
    expect(
      call('/memory/save', { text: 'Tabs, not spaces.', cwd: repo, paths: [] }).paths,
    ).toBeNull();
  });
  it('refuses paths it cannot keep, and paths on a note about you, and saves nothing', () => {
    const before = memory.items.counts().active;
    expect(() => call('/memory/save', { text: RULE, cwd: repo, paths: ['../x/**'] })).toThrow(
      /\. or \.\. part/,
    );
    expect(() => call('/memory/save', { text: RULE, cwd: repo, paths: 'tests/**' })).toThrow(
      /as a list/,
    );
    expect(() =>
      call('/memory/save', { text: RULE, cwd: repo, kind: 'profile', paths: ['tests/**'] }),
    ).toThrow(/a note about you applies everywhere/i);
    expect(memory.items.counts().active).toBe(before);
  });
});

describe('/memory/edit', () => {
  it('changes only the paths of your own note in place, and undo puts them back', () => {
    const saved = call('/memory/save', { text: RULE, cwd: repo, paths: ['tests/**'] });
    const edited = call('/memory/edit', { id: saved.id, paths: ['tests/', 'src/db/*.ts'] });
    expect(edited).toMatchObject({ id: saved.id, text: RULE, paths: ['tests/', 'src/db/*.ts'] });
    expect(edited.batch).toBeTruthy();
    // The same text given with it is still only a change of paths.
    expect(
      call('/memory/edit', { id: saved.id, text: `  ${RULE} `, paths: ['tests/'] }),
    ).toMatchObject({ id: saved.id, paths: ['tests/'] });
    // An empty list clears them: it applies everywhere.
    const cleared = call('/memory/edit', { id: saved.id, paths: [] });
    expect(cleared).toMatchObject({ id: saved.id, paths: null });
    memory.items.undo(cleared.batch);
    expect(memory.items.get(saved.id)!.paths).toEqual(['tests/']);
  });
  it('a correction applies where the note did, unless it says otherwise', () => {
    const saved = call('/memory/save', { text: RULE, cwd: repo, paths: ['tests/**'] });
    const corrected = call('/memory/edit', { id: saved.id, text: 'Reset the database per file.' });
    expect(corrected.id).not.toBe(saved.id);
    expect(corrected.paths).toEqual(['tests/**']);
    expect(memory.items.get(saved.id)).toMatchObject({ status: 'superseded', paths: ['tests/**'] });
    const both = call('/memory/edit', {
      id: corrected.id,
      text: 'Reset the database for each file.',
      paths: ['tests/e2e/'],
    });
    expect(both.paths).toEqual(['tests/e2e/']);
    // As before, a text is needed when no paths are given.
    expect(() => call('/memory/edit', { id: both.id })).toThrow(/Missing "text"/);
    expect(() => call('/memory/edit', { id: both.id, paths: ['/abs'] })).toThrow(
      /not inside the repository/,
    );
    // A note about you has none, here either; clearing them is no change.
    const you = call('/memory/save', { text: 'I like short answers.', cwd: repo, kind: 'profile' });
    expect(() => call('/memory/edit', { id: you.id, paths: ['tests/**'] })).toThrow(
      /a note about you applies everywhere/i,
    );
    expect(memory.items.get(you.id)!.paths).toBeNull();
  });
});
