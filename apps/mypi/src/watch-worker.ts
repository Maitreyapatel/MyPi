import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openDb } from '@mypi/memory';
import {
  bwrapAvailable,
  failingPatch,
  git,
  nextAt,
  tickWatch,
  trackProcessGroups,
  WatchStore,
} from '@mypi/research';
import { agentHomes, errorMessage } from '@mypi/shared';
import type { ResolvedContext } from './context.js';
import { VERSION } from './version.js';

/**
 * One tick of one watch (0.31, ADR 0010), in a process of its own that the leading service starts
 * (`mypi research watch-worker`). It calls no model. It claims the watch, beats every 15 s,
 * measures, sets the next time and lets go.
 */
export async function watchWorker(context: ResolvedContext, id: string) {
  const db = openDb(join(context.vault, 'mypi.sqlite'), {
    backups: join(context.dirs.state, 'backups'),
    release: `MyPi ${VERSION}`,
  });
  const watches = new WatchStore(db);
  const watch = watches.get(id);
  if (!watch || !watches.claim(id, process.pid)) {
    if (watch) process.stderr.write(`Another worker measures ${watch.name}; exiting.\n`);
    db.close();
    return;
  }
  const say = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  const dir = join(context.dirs.research, 'watches', id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Commands a killed worker left running are ended; this one's are tracked the same way.
  trackProcessGroups(join(dir, 'pgids'));
  const controller = new AbortController();
  process.on('SIGTERM', () => controller.abort());
  process.on('SIGINT', () => controller.abort());
  const heartbeat = setInterval(() => watches.beat(id, process.pid), 15_000);
  try {
    say(`measuring ${watch.name} on ${watch.branch}`);
    const common = resolve(watch.repo, await git(watch.repo, 'rev-parse', '--git-common-dir'));
    // The sandbox the service builds for a spec check (/research/check), plus the agents' homes.
    const result = await tickWatch({
      db,
      id,
      dir,
      signal: controller.signal,
      sandbox: (copy, spec) => ({
        isolation: bwrapAvailable() ? 'bwrap' : 'worktree',
        worktree: copy,
        readOnly: [],
        data: spec.scope.data,
        path: spec.scope.path,
        network: spec.scope.network,
        cache: join(dir, 'cache'),
        protect: [
          context.vault,
          context.paths.config,
          context.paths.data,
          context.dirs.agent,
          ...Object.values(agentHomes()).map((h) => h.home),
        ],
        gitCommonDir: common,
        linksOf: watch.repo,
      }),
    });
    say(
      result.skipped
        ? 'no new commits: nothing measured'
        : `${result.watch.state}: ${result.watch.lastError ?? result.watch.reason ?? ''}`,
    );
  } catch (error) {
    const message = errorMessage(error);
    say(`could not measure: ${message}`);
    if (watches.get(id)) watches.apply(id, failingPatch(watch, null, Date.now(), message));
  } finally {
    clearInterval(heartbeat);
    // A missed tick is not replayed: the next one counts from now.
    const latest = watches.get(id);
    if (latest) watches.update(id, { nextAt: nextAt(latest, Date.now()) });
    watches.release(id, process.pid);
    db.close();
    // Removed while it measured: its folder goes too.
    if (!latest) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
