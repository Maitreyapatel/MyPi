import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { projectLabelMap, resolveProject } from '@mypi/memory';
import {
  git,
  investigateSpec,
  MAX_WATCHES,
  Measurements,
  nextAt,
  parseAt,
  parseEvery,
  parseSpec,
  readRef,
  repoRoot,
  shortSha,
  watchHeadline,
  WatchStore,
  watchView,
  type Spec,
  type TaskRecord,
  type TaskStore,
  type WatchPatch,
  type WatchRecord,
} from '@mypi/research';
import {
  ACTIVE_STATES,
  UserError,
  type TaskView,
  type WatchCommit,
  type WatchesView,
  type WatchMeasurement,
  type WatchView,
} from '@mypi/shared';
import { contextDefaultModel, readSettings } from '../models.js';
import { COMMAND } from '../version.js';
import { optStr, str } from './body.js';
import type { DaemonContext } from './main.js';

/** A run that waits in a repository holds its watches back this long. */
const RUN_WAIT_MS = 10 * 60_000;
/** A watch's page charts at most this many measurements, and lists this many commits. */
const HISTORY = 300;
const COMMITS = 20;
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
/**
 * The process is this watch's worker. A pid saved before a crash may name another program by the
 * time the watch is due again, hours later, so nothing is ended on the pid alone.
 */
function isWorker(pid: number, id: string): boolean {
  try {
    const command = existsSync(`/proc/${pid}/cmdline`)
      ? readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ')
      : execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    return command.includes('watch-worker') && command.includes(id);
  } catch {
    return false;
  }
}
/** End this watch's worker and the commands it started (its process group), if it is one. */
function endWorker(pid: number | null, id: string, signal: NodeJS.Signals) {
  if (pid === null || !alive(pid) || !isWorker(pid, id)) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}
const ended = (task: TaskRecord | undefined) =>
  !task || ['done', 'failed', 'stopped'].includes(task.state);
/** The spec a watch measures: in the repository's folder, else as committed on the branch. */
async function readSpec(repo: string, name: string, branch: string): Promise<Spec> {
  const file = join('.mypi', 'research', `${name}.md`);
  const text = existsSync(join(repo, file))
    ? readFileSync(join(repo, file), 'utf8')
    : await git(repo, 'show', `${branch}:${file}`).catch(() => null);
  if (text === null)
    throw new UserError(
      `No spec named "${name}" in ${repo}.`,
      `See the specs with \`${COMMAND} research run\`, or write one with \`${COMMAND} research setup\`.`,
      'NOT_FOUND',
    );
  return parseSpec(text, join(repo, file));
}
export interface WatchDeps {
  store: TaskStore;
  view: (task: TaskRecord) => TaskView;
  startTask: (input: {
    repo: string;
    path: string;
    text: string;
    model?: unknown;
  }) => Promise<{ task: TaskView; resumed: boolean }>;
  /** Start a watch's worker (tests count them instead); returns its pid. */
  spawn?: ((watch: WatchRecord) => number | null) | undefined;
}
/**
 * Watches (0.31, ADR 0010): their routes, and what the research watchdog asks of them each time it
 * runs in the leading service: start one that is due, and alert trips and failures once.
 */
export function watchPlugin(d: DaemonContext, deps: WatchDeps) {
  const { memory, routes, context, events } = d;
  const watches = new WatchStore(memory.db);
  let leading = false;
  d.lead(() => void (leading = true));
  // A watch keeps the service running, so it measures on time.
  d.addAlive(() => watches.list().some((w) => w.state !== 'paused'));
  const folder = join(context.dirs.research, 'watches');
  /** The detached worker for one tick: `mypi research watch-worker`, as a run's worker starts. */
  const spawnWorker = (watch: WatchRecord) => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const out = openSync(join(folder, `${watch.id}.log`), 'a', 0o600);
    const child = spawn(
      process.execPath,
      [
        ...process.execArgv,
        process.argv[1]!,
        'research',
        'watch-worker',
        '--watch',
        watch.id,
        '--context',
        context.id,
      ],
      {
        cwd: existsSync(watch.repo) ? watch.repo : context.dirs.state,
        detached: true,
        stdio: ['ignore', out, out],
        env: { ...process.env, MYPI_SOCKET: context.dirs.socket },
      },
    );
    child.unref();
    closeSync(out);
    return child.pid ?? null;
  };
  const start = deps.spawn ?? spawnWorker;
  const measuring = (w: WatchRecord) => w.measuring && w.pid !== null && alive(w.pid);
  /**
   * Start the watch that is due first. One measures at a time, and one waits while a run is
   * active in its repository. The next time is set at once, so a worker that dies is not
   * started again before then.
   */
  const startDue = (now = Date.now()): string | null => {
    const all = watches.list();
    if (all.some(measuring)) return null;
    const busy = new Set(
      deps.store
        .list(200)
        .filter((t) => ACTIVE_STATES.includes(t.state))
        .map((t) => t.repo),
    );
    for (const w of all.sort((a, b) => a.nextAt - b.nextAt)) {
      if (w.state === 'paused' || w.nextAt > now) continue;
      if (busy.has(w.repo)) {
        watches.update(w.id, { nextAt: now + RUN_WAIT_MS });
        continue;
      }
      // A worker that stopped beating: end it before another takes the watch.
      endWorker(w.pid, w.id, 'SIGKILL');
      const pid = start(w);
      watches.update(w.id, { pid, heartbeat: now, nextAt: nextAt(w, now) });
      d.log(`measuring the watch ${w.name} on ${w.branch}`);
      return w.id;
    }
    return null;
  };
  const projectName = (w: WatchRecord) =>
    w.project ? projectLabelMap(memory.db).get(resolveProject(memory.db, w.project)) : undefined;
  /** A trip, or a spell of "could not measure", alerted once (`research.watch`). */
  const alertNew = () => {
    for (const w of watches.list()) {
      if (w.alerted || (w.state !== 'tripped' && w.state !== 'failing')) continue;
      watches.update(w.id, { alerted: true });
      events.emit('research.watch', {
        watch: w.id,
        name: w.name,
        state: w.state,
        text: watchHeadline(w),
        branch: w.branch,
        project: projectName(w) ?? '',
      });
    }
  };
  const shown = (w: WatchRecord): WatchView => {
    const name = projectName(w);
    return { ...watchView(w), ...(name ? { projectName: name } : {}) };
  };
  const require = (b: Record<string, unknown>) => {
    const ref = str(b, 'id', 100);
    const watch = watches.find(ref);
    if (!watch)
      throw new UserError(
        `No watch "${ref}".`,
        `List them with \`${COMMAND} research watches\`.`,
        'NOT_FOUND',
      );
    return watch;
  };
  /** Measure soon: at once when this service leads, else at the leader's next look. */
  const kick = () => {
    if (leading) startDue();
  };

  /** A watch's measurements, newest last, as its page charts them. */
  const history = (id: string): WatchMeasurement[] =>
    new Measurements(memory.db)
      .list(id)
      .filter((m) => m.kind === 'watch')
      .slice(-HISTORY)
      .map((m) => ({ at: m.at, commit: m.commit, value: m.value, error: m.error }));
  /** The commits after the good one up to the branch head, newest first, then the good one. */
  const commits = async (w: WatchRecord): Promise<WatchCommit[]> => {
    if (!w.goodCommit) return [];
    const log = (...args: string[]) =>
      git(w.repo, 'log', '--format=%H %s', ...args).then((text) =>
        text
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const space = line.indexOf(' ');
            return space < 0
              ? { sha: line, subject: '' }
              : { sha: line.slice(0, space), subject: line.slice(space + 1) };
          }),
      );
    try {
      return [
        ...(await log('-n', String(COMMITS), `${w.goodCommit}..refs/heads/${w.branch}`)),
        ...(await log('-n', '1', w.goodCommit)),
      ];
    } catch {
      return [];
    }
  };

  // With `id` (0.31, the watch's page): that watch alone, its measurements and recent commits.
  routes.set('/research/watches', async (b): Promise<WatchesView> => {
    const repo = optStr(b, 'repo', 4096);
    const root = repo ? await repoRoot(resolve(repo)).catch(() => resolve(repo)) : undefined;
    const listed = watches.list({ repo: root, project: optStr(b, 'project', 200) });
    const id = optStr(b, 'id', 100);
    if (id === undefined) return { watches: listed.map(shown), max: MAX_WATCHES };
    const watch = listed.find((w) => w.id === id);
    if (!watch) return { watches: [], max: MAX_WATCHES, history: [], commits: [] };
    return {
      watches: [shown(watch)],
      max: MAX_WATCHES,
      history: history(watch.id),
      commits: await commits(watch),
    };
  });
  // Add a watch, or change its schedule or pause it: one per spec, repository and branch.
  routes.set('/research/watch', async (b) => {
    let repo: string;
    try {
      repo = await repoRoot(resolve(str(b, 'repo', 4096)));
    } catch {
      throw new UserError('Pick a folder inside a git repository.', undefined, 'BAD_REQUEST');
    }
    const name = str(b, 'name', 80).replace(/\.md$/, '');
    if (!/^[\w.-]+$/.test(name) || name.startsWith('.'))
      throw new UserError(`"${name}" is not a spec name.`, undefined, 'BAD_REQUEST');
    const branch =
      optStr(b, 'branch', 200) ??
      (await git(repo, 'symbolic-ref', '--short', 'HEAD').catch(() => null));
    if (!branch)
      throw new UserError(
        'This repository is not on a branch.',
        'Name the branch to watch with --branch.',
        'BAD_REQUEST',
      );
    await readRef(repo, branch).catch(() => {
      throw new UserError(`No branch "${branch}" in ${repo}.`, undefined, 'NOT_FOUND');
    });
    if (b.every !== undefined && b.at !== undefined)
      throw new UserError('Choose --every or --at, not both.', undefined, 'BAD_REQUEST');
    const every = b.every === undefined ? null : parseEvery(b.every);
    const at = b.at === undefined ? null : parseAt(b.at);
    const state = optStr(b, 'state', 20);
    if (state !== undefined && state !== 'paused' && state !== 'watching')
      throw new UserError('A watch can be paused or watching.', undefined, 'BAD_REQUEST');
    const now = Date.now();
    const existing = watches.of(repo, name, branch);
    if (!existing) {
      const spec = await readSpec(repo, name, branch);
      if (spec.kind === 'explore')
        throw new UserError(
          'An Investigate spec has nothing to measure. Watch an Improve or Build spec.',
          undefined,
          'BAD_REQUEST',
        );
      if (watches.count() >= MAX_WATCHES)
        throw new UserError(
          `This computer has ${MAX_WATCHES} watches, the most it keeps.`,
          `Remove one first: \`${COMMAND} research watch NAME --off\`.`,
          'CONFLICT',
        );
      const created = watches.create({
        id: randomUUID(),
        name,
        repo,
        project: memory.project(repo).id,
        branch,
        kind: spec.kind === 'build' ? 'build' : 'optimize',
        everyMs: at === null ? (every ?? 86_400_000) : null,
        atMinute: at,
        // The first tick is right away: it calibrates.
        nextAt: now,
      });
      if (state === 'paused') watches.update(created.id, { state: 'paused' });
      else kick();
      return { watch: shown(watches.get(created.id)!), created: true };
    }
    const patch: WatchPatch = {};
    if (every !== null || at !== null) {
      const schedule = { everyMs: at === null ? every : null, atMinute: at };
      Object.assign(patch, schedule, { nextAt: nextAt(schedule, now) });
    }
    if (state === 'paused') patch.state = 'paused';
    // Resumed, it decides afresh at its next time.
    if (state === 'watching' && existing.state === 'paused') patch.state = 'watching';
    watches.update(existing.id, patch);
    return { watch: shown(watches.get(existing.id)!), created: false };
  });
  routes.set('/research/watch/now', (b) => {
    const watch = require(b);
    if (watch.state === 'paused')
      throw new UserError(
        `The watch of ${watch.name} is paused.`,
        `Resume it first: \`${COMMAND} research watch ${watch.name} --resume\`.`,
        'CONFLICT',
      );
    if (!watch.measuring) watches.update(watch.id, { nextAt: Date.now() });
    kick();
    return { watch: shown(watches.get(watch.id)!) };
  });
  routes.set('/research/watch/remove', async (b) => {
    const watch = require(b);
    // A worker measuring it now stops and removes its copies itself.
    if (!endWorker(watch.pid, watch.id, 'SIGTERM'))
      await rm(join(folder, watch.id), { recursive: true, force: true }).catch(() => {});
    watches.remove(watch.id);
    return { removed: watch.id };
  });
  // "It's fine": the value it tripped on becomes the good one.
  routes.set('/research/watch/accept', (b) => {
    const watch = require(b);
    if (watch.state !== 'tripped' || !watch.trippedCommit)
      throw new UserError(`The watch of ${watch.name} has not got worse.`, undefined, 'CONFLICT');
    watches.update(watch.id, {
      state: 'watching',
      goodCommit: watch.trippedCommit,
      goodValue: watch.trippedValue,
      reason: `You said ${shortSha(watch.trippedCommit)} is fine: it is the good commit now`,
    });
    return { watch: shown(watches.get(watch.id)!) };
  });
  // "Investigate it": an Investigate run in the watch's repository that finds the commit (W6).
  routes.set('/research/watch/investigate', async (b) => {
    const watch = require(b);
    if (!watch.trippedCommit || !watch.goodCommit || watch.state !== 'tripped')
      throw new UserError(
        `The watch of ${watch.name} has not got worse.`,
        'There is nothing to look into.',
        'CONFLICT',
      );
    const running = watch.investigation ? deps.store.get(watch.investigation) : undefined;
    if (running && !ended(running))
      return { task: deps.view(running), watch: shown(watch), started: false };
    const model = (memory.settings() as { researchModel?: string }).researchModel;
    if (!model && !contextDefaultModel(readSettings(context.dirs.agent)))
      throw new UserError(
        'No model is chosen for research.',
        `Choose one: \`${COMMAND} settings research-model PROVIDER/MODEL\`, or /model in Pi.`,
        'BAD_REQUEST',
      );
    const range = `${watch.goodCommit}..${watch.trippedCommit}`;
    const log = (await git(watch.repo, 'log', '--oneline', '-n', '500', range).catch(() => ''))
      .split('\n')
      .filter(Boolean);
    const spec = await readSpec(watch.repo, watch.name, watch.trippedCommit).catch(() => null);
    const name = `${watch.name}-why-${shortSha(watch.trippedCommit)}`;
    const result = await deps.startTask({
      repo: watch.repo,
      // Never written: the run keeps its spec, as `research ask` does.
      path: join(watch.repo, '.mypi', 'research', `${name}.md`),
      text: investigateSpec(watch, log, spec?.metric.command ?? 'the metric command of the spec'),
      ...(model ? { model } : {}),
    });
    watches.update(watch.id, { investigation: result.task.id });
    return { task: result.task, watch: shown(watches.get(watch.id)!), started: true };
  });
  return { watches, startDue, alertNew };
}
