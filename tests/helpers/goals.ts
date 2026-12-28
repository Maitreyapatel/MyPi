// Goals found in a repository's own files (tests/research/goals*.test.ts).
import { afterAll, beforeAll, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseSpec, type Detected } from '@mypi/research';
import { gitRepo, tempDir } from './tmp.js';

export const exec = promisify(execFile);
/** This checkout: its own ESLint stands in for a repository's. */
export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export let dir: Awaited<ReturnType<typeof tempDir>>;
let n = 0;
/** A folder that is not there yet. */
export const fresh = () => join(dir.path, `r${++n}`);
export const repoWith = (files: Record<string, string>) => gitRepo(fresh(), files);
beforeAll(async () => {
  dir = await tempDir('mypi-goals-');
  // npm writes its cache and logs in HOME: a scratch one, never the person's.
  await mkdir(join(dir.path, 'home'), { recursive: true });
  vi.stubEnv('HOME', join(dir.path, 'home'));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await dir.cleanup();
});
export const names = (d: Detected) => d.candidates.map((c) => c.name);
/** Tests that pass: "Make the tests pass" is measured, so it is left out with why (0.32). */
export const PASSING = { title: 'Make the tests pass', reason: 'Its tests already pass.' };
/** Every candidate's spec reads, under its own name. */
export const specs = (d: Detected) =>
  d.candidates.map((c) => parseSpec(c.text, `/r/.mypi/research/${c.name}.md`));
