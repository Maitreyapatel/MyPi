import { existsSync } from 'node:fs';
import { lstat, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { UserError } from '@mypi/shared';
import { addDetachedWorktree, git, removeWorktree, resetTo, type Foreign } from './git.js';
import { copyInside, removeFolder } from './inside.js';
import { Measurements } from './measurements.js';
import type { RunResult } from './process.js';
import { runIsolated, type SandboxConfig } from './sandbox.js';
import type { Spec } from './spec.js';
import type { TaskRecord, TaskStore } from './store.js';

/** The last lines of a command's output, for messages and reports. */
export const tail = (text: string, lines = 15) => text.trim().split('\n').slice(-lines).join('\n');

/** The setup command failed in a copy of the repository: what it printed and where the log is. */
export class SetupFailure extends Error {
  constructor(
    message: string,
    readonly result: RunResult,
    readonly log: string,
  ) {
    super(message);
    this.name = 'SetupFailure';
  }
}
/**
 * A detached worktree at `commit`. A folder left behind at `path` (a run that failed during setup
 * before it recorded the lane) is replaced: it belongs to MyPi, never to the person.
 */
export async function freshWorktree(repo: string, path: string, commit: string, o: Foreign = {}) {
  if (existsSync(path)) {
    await removeWorktree(repo, path);
    await removeFolder(path);
  }
  await addDetachedWorktree(repo, path, commit, o);
}
/** The folder of a spec's helper files, from the top of a repository or a copy of it. */
const supportFolder = (name: string) => `.mypi/research/${name}`;
/** Files kept with the spec (`.mypi/research/<name>/`, e.g. a metric script) into a copy. */
export async function copySupport(repo: string, copy: string, name: string): Promise<boolean> {
  const support = join(repo, supportFolder(name));
  if (!existsSync(support)) return false;
  // Someone may have committed a link in its place: what it names is copied only from the project itself.
  const from = await realpath(support);
  if ((await lstat(support)).isSymbolicLink() && !from.startsWith(`${await realpath(repo)}/`))
    throw new UserError(
      `\`${supportFolder(name)}\` in this project is a link that leads out of it, so MyPi does not use it.`,
      'Put the files themselves there, then try again.',
      'BAD_REQUEST',
    );
  await copyInside(from, copy, supportFolder(name));
  return true;
}
/**
 * A run's own copy of its spec's helper files (0.32), taken when it starts: the folder holds
 * `.mypi/research/<name>/`. They are never committed, so each lane gets them from here.
 */
export const runInputs = (dir: string) => join(dir, 'inputs');
/** Take the run's copy of the helper files from the repository, as they are now. */
export async function takeInputs(repo: string, dir: string, name: string) {
  await rm(runInputs(dir), { recursive: true, force: true });
  await copySupport(repo, runInputs(dir), name);
}
/** Reset a lane to `commit`, then put the run's helper files back as they were taken (0.32). */
export async function resetLane(path: string, commit: string, dir: string, name: string) {
  await resetTo(path, commit);
  await copySupport(runInputs(dir), path, name);
}
/** Run the spec's setup command in a copy; its output goes to `log`. Throws a SetupFailure. */
export async function runSetup(
  spec: Spec,
  sandbox: SandboxConfig,
  log: string,
  signal: AbortSignal,
  label: string,
  timeout = 30 * 60_000,
): Promise<RunResult | null> {
  if (!spec.setup) return null;
  const setup = await runIsolated({ ...sandbox, network: true }, spec.setup, { timeout, signal });
  await writeFile(log, `${setup.stdout}\n${setup.stderr}`, { mode: 0o600 });
  if (setup.code !== 0)
    throw new SetupFailure(
      `Setup command failed in ${label} (exit ${setup.code}). See ${log.split('/').pop()}.`,
      setup,
      log,
    );
  return setup;
}
/**
 * A run that failed before its first experiment starts again from scratch: the edited spec, the
 * repository's current commit, new copies and a new baseline. Nothing of value is lost.
 */
export async function restartRun(
  store: TaskStore,
  db: DatabaseSync,
  task: TaskRecord,
  spec: Spec,
  specHash: string,
  worktrees: string,
) {
  const folder = join(worktrees, task.id);
  const leftover = existsSync(folder) ? await readdir(folder) : [];
  for (const path of [...task.lanes.map((l) => l.path), ...leftover.map((e) => join(folder, e))])
    await removeWorktree(task.repo, path);
  await removeFolder(folder);
  await git(task.repo, 'worktree', 'prune').catch(() => {});
  new Measurements(db).clear(task.id);
  store.update(task.id, {
    spec,
    specHash,
    baseCommit: null,
    bestCommit: null,
    baseline: null,
    best: null,
    bestRuns: [],
    calibration: null,
    noise: null,
    confirmation: null,
    review: [],
    lanes: [],
    worktree: null,
  });
}
