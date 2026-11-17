import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import { mypi, testEnv, type Env } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';

// `mypi memory restore`: a copy goes back in place; what was there is kept in a copy first.
let dir: { path: string; cleanup: () => Promise<void> };
let env: Env;
let repo: string;
beforeAll(async () => {
  dir = await tempDir();
  env = testEnv(dir.path);
  repo = join(dir.path, 'repo');
  mkdirSync(repo, { recursive: true });
  await mypi(env, repo, 'setup');
}, 120_000);
afterAll(async () => {
  await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await dir.cleanup();
});

test('restore puts a copy back, keeps what was there, and the service comes back', async () => {
  await mypi(env, repo, 'remember', 'Deploys go out on Tuesdays');
  const paths = mypiPaths(env);
  const context = pickContext(paths)!;
  const dirs = contextDirs(paths, context.id, env);
  const backups = join(dirs.state, 'backups');
  mkdirSync(backups, { recursive: true });
  // A copy taken now (as the daily copy is).
  const live = new DatabaseSync(join(context.vault, 'mypi.sqlite'), { readOnly: true });
  live.exec(`VACUUM INTO '${join(backups, 'mypi-test-copy.sqlite')}'`);
  live.close();
  await mypi(env, repo, 'remember', 'The staging database is reset nightly');
  expect(await mypi(env, repo, 'memory', 'list')).toContain('staging database');
  const text = await mypi(env, repo, 'memory', 'restore', 'mypi-test-copy.sqlite', '--yes');
  expect(text).toMatch(
    /Restored mypi-test-copy\.sqlite\. What was there before is kept as mypi-before-restore-/,
  );
  const listed = await mypi(env, repo, 'memory', 'list');
  expect(listed).toContain('Tuesdays');
  expect(listed).not.toContain('staging database');
  // The note made after the copy is in the copy set aside.
  const aside = readdirSync(backups).find((n) => n.startsWith('mypi-before-restore-'))!;
  const kept = new DatabaseSync(join(backups, aside), { readOnly: true });
  expect(JSON.stringify(kept.prepare('SELECT text FROM items').all())).toContain(
    'staging database',
  );
  kept.close();
  expect(await mypi(env, repo, 'memory', 'backups')).toContain('before a restore');
  await expect(ipc(dirs.socket, '/health')).resolves.toBeTruthy();
}, 120_000);
