import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { readdir, readFile, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  Board,
  bwrapAvailable,
  checkCopy,
  createSample,
  describeProblem,
  findGoals,
  GoalFinder,
  git,
  Ideas,
  Inbox,
  listHosts,
  needsDaemon,
  parseSpec,
  questionSpec,
  removeWorktree,
  repoRoot,
  restartRun,
  runInputs,
  TaskStore,
  type RequestTest,
  type TaskRecord,
  setupPrompt,
  writeDirections,
  writeRequestTest,
} from '@mypi/research';
import { agentModel, detect } from '@mypi/harness';
import {
  ACTIVE_STATES,
  AGENT_LABEL,
  AUTONOMY,
  isOtherAgent,
  sha256,
  UserError,
  type Autonomy,
} from '@mypi/shared';
import { COMMAND } from '../version.js';
import { controlRoutes, specName } from './research-control.js';
import { readRoutes, view, viewWithRecall } from './research-read.js';
import { bool, int, optStr, str } from './body.js';
import type { DaemonContext } from './main.js';
import { pullRoutes, PullRequests } from './pull-requests.js';
import { watchPlugin, type WatchDeps } from './watches.js';

const STALE_MS = Number(process.env.MYPI_STALE_MS ?? 180_000);
const WATCH_MS = Number(process.env.MYPI_WATCHDOG_MS ?? 30_000);
const active = (task: TaskRecord) => ACTIVE_STATES.includes(task.state);
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
/** Find .mypi/research/<name>.md (or the only spec) in the repo containing cwd. */
export async function findSpec(cwd: string, name?: string) {
  const repo = await repoRoot(cwd);
  const dir = join(repo, '.mypi', 'research');
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.md'));
  if (!files.length)
    throw new UserError(
      'No research spec in this repo.',
      `Create one with \`${COMMAND} research setup\` (agent-assisted) or \`${COMMAND} research init NAME\`.`,
    );
  const file = name
    ? files.find((f) => f === `${name}.md` || f === name)
    : files.length === 1
      ? files[0]
      : undefined;
  if (!file)
    throw new UserError(
      name
        ? `No spec named "${name}" in ${relative(cwd, dir) || dir}.`
        : `Several specs found: ${files.join(', ')}.`,
      `Pick one: \`${COMMAND} research run NAME\`.`,
    );
  const path = join(dir, file);
  const text = await readFile(path, 'utf8');
  return { repo, path, text, spec: parseSpec(text, path) };
}
export function researchPlugin(
  d: DaemonContext,
  /** Tests start no watch worker and no run's worker: they count the starts. */
  options: { spawnWatch?: WatchDeps['spawn']; spawnRun?: (task: TaskRecord) => void } = {},
) {
  const { memory, routes, events, context, log } = d;
  const artifacts = context.dirs.research;
  const store = new TaskStore(memory.db, (id) =>
    existsSync(join(artifacts, id, 'report.md')) ? join(artifacts, id, 'report.md') : null,
  );
  const board = new Board(memory.db);
  const inbox = new Inbox(memory.db);
  const ideas = new Ideas(memory.db);
  const restarts = new Map<string, number[]>();
  // Runs keep the daemon alive (for notifications), but never block replacing it.
  d.addAlive(() => store.list(200).some(needsDaemon));

  /** Start the detached coordinator for a run. It owns the run until it exits. */
  const spawnCoordinator = (task: TaskRecord) => {
    if (options.spawnRun) return options.spawnRun(task);
    if (task.pid && alive(task.pid) && task.heartbeat && Date.now() - task.heartbeat < STALE_MS)
      return;
    const dir = join(artifacts, task.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const out = openSync(join(dir, 'coordinator.log'), 'a', 0o600);
    const child = spawn(
      process.execPath,
      [
        ...process.execArgv,
        process.argv[1]!,
        'research',
        'worker',
        '--task',
        task.id,
        '--context',
        context.id,
      ],
      {
        cwd: existsSync(task.repo) ? task.repo : context.dirs.state,
        detached: true,
        stdio: ['ignore', out, out],
        env: { ...process.env, MYPI_SOCKET: context.dirs.socket },
      },
    );
    child.unref();
    closeSync(out);
    store.update(task.id, { pid: child.pid ?? null, heartbeat: Date.now() });
  };
  /** Restart silent coordinators; resume paused runs whose wait is over. */
  const watchdog = () => {
    const now = Date.now();
    for (const task of store.list(200)) {
      const due = task.state === 'paused' && task.resumeAt !== null && task.resumeAt <= now;
      if (!active(task) && !due) continue;
      const fresh = task.heartbeat !== null && now - task.heartbeat < STALE_MS;
      if (task.pid && alive(task.pid) && fresh) continue;
      if (task.pid && alive(task.pid))
        try {
          process.kill(-task.pid, 'SIGKILL');
        } catch {
          /* gone */
        }
      const recent = (restarts.get(task.id) ?? []).filter((t) => now - t < 3_600_000);
      if (recent.length >= 3) {
        store.update(task.id, {
          state: 'failed',
          error: `The research coordinator keeps crashing. See ${join(artifacts, task.id, 'coordinator.log')}.`,
          ended: now,
          pid: null,
        });
        board.event(task.id, 'research.failed', { name: task.name, error: 'keeps crashing' });
        continue;
      }
      restarts.set(task.id, [...recent, now]);
      if (due) store.update(task.id, { state: 'running', resumeAt: null });
      log(`${due ? 'resuming' : 'restarting'} research ${task.name}`);
      spawnCoordinator(store.get(task.id)!);
    }
    // Watches (0.31): start one that is due, and alert a trip or a failure once.
    try {
      watching.startDue(now);
      watching.alertNew();
    } catch (error) {
      log(`watches: ${String(error)}`);
    }
  };
  // Only the daemon that leads the memory restarts coordinators and pumps their events.
  d.lead(() => {
    setInterval(watchdog, WATCH_MS).unref();
    setTimeout(watchdog, 2000).unref();
    // Event pump: durable rows from coordinators → live listeners (TUI, browser, notifier).
    let seq = board.latestSeq();
    let agentsAt = Date.now();
    setInterval(() => {
      try {
        for (const e of board.since(seq, 500)) {
          seq = e.seq;
          events.emit(e.type, { ...e.data, task: e.task, seq: e.seq, at: e.at });
        }
        for (const a of board.updatedSince(agentsAt)) {
          agentsAt = Math.max(agentsAt, a.updated);
          events.emit('research.activity', { ...a, agent: a.id });
        }
      } catch (error) {
        log(`event pump: ${String(error)}`);
      }
    }, 1000).unref();
    setInterval(() => board.prune(), 6 * 3_600_000).unref();
  });

  const require = (ref: string) => {
    const task = store.find(ref);
    if (!task)
      throw new UserError(
        `No run "${ref}".`,
        `List them with \`${COMMAND} research status\`.`,
        'NOT_FOUND',
      );
    return task;
  };
  const record = (task: TaskRecord, type: string, data: Record<string, unknown>) =>
    board.event(task.id, type, { name: task.name, ...data });
  readRoutes({ routes, db: memory.db, store, board, inbox, ideas, require, artifacts });
  const told = (task: TaskRecord) => viewWithRecall(memory.db, task);
  const startTask = async (input: {
    repo: string;
    path: string;
    text: string;
    fresh?: boolean;
    worktreeOnly?: boolean;
    autonomy?: Autonomy | undefined;
    agents?: number | undefined;
    lead?: boolean | undefined;
    host?: string | undefined;
    private?: boolean;
    /** The model for this run (an agent's or Pi's, as sent); undefined: research-model. */
    model?: unknown;
    /** Its second opinion (0.31), as sent: an agent, a model or `off`; undefined: the setting. */
    checker?: unknown;
    /**
     * For a teammate's request (0.35, requests.ts): its thread, the commit it starts from, the test its
     * check runs, and what the person told the agents alone. The last two are kept with the run, never
     * in the repository.
     */
    request?: {
      thread: string;
      base: string;
      test: RequestTest | null;
      directions: string[];
      /**
       * The title of its pull request. `auto`: its person ticked that it opens once the work passes, with the
       * asker's last words then.
       */
      pull: { title: string; auto?: true; asked?: string };
    };
  }) => {
    const spec = parseSpec(input.text, input.path);
    const model = await runModel({ model: input.model });
    const checker = await runChecker({ checker: input.checker });
    const host = input.host && input.host !== 'local' ? input.host : 'local';
    if (host !== 'local' && !listHosts(memory.db).some((h) => h.id === host))
      throw new UserError(
        `No machine "${host}".`,
        `Add it with \`${COMMAND} research hosts add ${host} user@host\`.`,
      );
    const hash = sha256(input.text);
    const previous = store.list(200).find(
      (t) =>
        t.repo === input.repo &&
        t.specPath === relative(input.repo, input.path) &&
        t.specHash === hash &&
        !['done', 'failed'].includes(t.state) &&
        // A private run is a new one: the one that is there read, and told, as the team's (0.35).
        (!input.private || !!t.private),
    );
    const failed = store
      .list(200)
      .find(
        (t) =>
          t.repo === input.repo &&
          t.specPath === relative(input.repo, input.path) &&
          t.state === 'failed',
      );
    const resumable = failed ? { id: failed.id.slice(0, 8), error: failed.error } : undefined;
    if (previous && !input.fresh) {
      store.update(previous.id, {
        stopRequested: false,
        pauseRequested: false,
        resumeAt: null,
        ...(model ? { model } : {}),
        // A resumed run keeps its checker, unless this start names one (or off).
        ...(checker !== undefined ? { checker } : {}),
        state:
          previous.state === 'stopped' || previous.state === 'paused' ? 'running' : previous.state,
      });
      spawnCoordinator(store.get(previous.id)!);
      return { task: told(store.get(previous.id)!), resumed: true };
    }
    const isolation = input.worktreeOnly || !bwrapAvailable() ? 'worktree' : 'bwrap';
    const id = randomUUID();
    const { request } = input;
    if (request) {
      const dir = join(artifacts, id);
      await writeDirections(dir, request.directions);
      if (request.test) await writeRequestTest(runInputs(dir), spec.name, request.test);
    }
    const task = store.create({
      id,
      name: spec.name,
      project: memory.project(input.repo).id,
      repo: input.repo,
      specPath: relative(input.repo, input.path),
      specHash: hash,
      spec,
      kind: spec.kind ?? 'optimize',
      isolation,
      autonomy: input.autonomy ?? 'auto',
      agents: input.agents ?? spec.budget.agents,
      lead: input.lead ?? (input.agents ?? spec.budget.agents) > 1,
      direction: spec.kind === 'optimize' ? spec.metric.direction : null,
      host,
      model: model ?? null,
      checker: checker === undefined ? settingChecker() : checker,
      ...(request ? { request: request.thread, base: request.base, pull: request.pull } : {}),
      private: input.private ?? false,
    });
    record(task, 'research.state', { state: 'created' });
    spawnCoordinator(task);
    return {
      task: told(task),
      resumed: false,
      sandboxed: isolation === 'bwrap',
      ...(resumable && !input.fresh ? { resumable } : {}),
    };
  };
  /**
   * The model a run is started with (0.23): `claude-code/opus`, `codex/default`, a Pi model, or a
   * bare agent (`claude-code`, its own default model). Undefined: the research-model setting.
   */
  const runModel = async (b: Record<string, unknown>) => {
    const raw = optStr(b, 'model', 120);
    if (!raw || raw === 'pi') return undefined;
    return agentRef(raw);
  };
  /**
   * A run's checker (0.31), resolved as its model is; `pi` is Pi's model. `off` is null, none.
   * Undefined (not sent, or empty): the checker-model setting decides.
   */
  const runChecker = async (b: Record<string, unknown>) => {
    const raw = optStr(b, 'checker', 120);
    if (raw === undefined) return undefined;
    if (raw === 'off') return null;
    return raw === 'pi' ? raw : agentRef(raw);
  };
  /** The checker-model setting: what a run gets when it names none (0.31). */
  const settingChecker = () =>
    (memory.settings() as { researchCheckerModel?: string | null }).researchCheckerModel ?? null;
  /** An agent or a model as a run stores it, refused with the one thing to do if it cannot run. */
  const agentRef = async (raw: string) => {
    const ref = isOtherAgent(raw) ? `${raw}/default` : raw;
    if (!/^[\w.-]+\/[\w.:[\]-]+$/.test(ref))
      throw new UserError(
        `"${raw}" is not a model.`,
        'Use provider/model, like claude-code/opus.',
        'BAD_REQUEST',
      );
    const agent = agentModel(ref);
    if (agent) {
      const status = await detect(agent.agent);
      if (!status.can.run)
        throw new UserError(
          status.why ?? `${AGENT_LABEL[agent.agent]} cannot run here.`,
          undefined,
          'BAD_REQUEST',
        );
    }
    return ref;
  };
  const autonomy = (b: Record<string, unknown>) => {
    const value = optStr(b, 'autonomy') ?? optStr(b, 'mode');
    if (value === undefined) return undefined;
    if (!AUTONOMY.includes(value as Autonomy))
      throw new UserError(`Mode must be one of: ${AUTONOMY.join(', ')}.`, undefined, 'BAD_REQUEST');
    return value as Autonomy;
  };
  /**
   * A spec typed in the new-run form and not saved yet (0.29): the folder and the name pass what
   * `research/launch` asks of them, and nothing is written to the repository.
   */
  const typedSpec = async (b: Record<string, unknown>, text: string) => {
    const allowed = routes.get('/research/specs')!;
    const { repo } = (await allowed({ repo: str(b, 'cwd', 4096) })) as { repo: string };
    return { repo, text, path: join(repo, '.mypi', 'research', `${specName(b)}.md`) };
  };
  // Check a spec in a copy of the repository, the way a run will (Pi calls it before starting, and
  // so does the new-run form). With `text` it checks that text, else the saved spec.
  routes.set('/research/check', async (b) => {
    const typed = optStr(b, 'text', 50_000);
    const { repo, text, path } =
      typed === undefined
        ? await findSpec(str(b, 'cwd'), optStr(b, 'name'))
        : await typedSpec(b, typed);
    const spec = parseSpec(text, path);
    const id = randomUUID().slice(0, 8);
    const common = resolve(repo, await git(repo, 'rev-parse', '--git-common-dir'));
    const scratch = ['logs', 'cache'].map((k) => join(context.dirs.worktrees, `check-${id}-${k}`));
    const check = await checkCopy({
      repo,
      spec,
      path: join(context.dirs.worktrees, `check-${id}`),
      logDir: join(context.dirs.worktrees, `check-${id}-logs`),
      capMs: 8 * 60_000,
      setupCapMs: 8 * 60_000,
      sandbox: (copy) => ({
        isolation: bwrapAvailable() ? 'bwrap' : 'worktree',
        worktree: copy,
        readOnly: [],
        data: spec.scope.data,
        path: spec.scope.path,
        network: spec.scope.network,
        cache: join(context.dirs.worktrees, `check-${id}-cache`),
        protect: [context.vault, context.paths.config, context.paths.data, context.dirs.agent],
        gitCommonDir: common,
        linksOf: repo,
      }),
    }).finally(() => Promise.all(scratch.map((p) => rm(p, { recursive: true, force: true }))));
    return {
      ok: check.ok,
      line: check.line,
      problems: check.problems.map(describeProblem),
      notes: check.notes.map((n) => `${n.severity}: ${n.text}`),
      // 0.29, for a page: each problem and note in its parts, so it can lay them out.
      details: {
        problems: check.problems.map(({ step, message, fix, tail }) => ({
          step,
          message,
          fix,
          tail,
        })),
        notes: check.notes.map(({ severity, text: note }) => ({ severity, text: note })),
      },
    };
  });
  // Goals MyPi can measure in a repository (0.32): read from its own tooling, measured three times
  // in a copy, at most three back with ready specs. `mypi try` and the first-run page call it.
  const goals = new GoalFinder({
    file: join(context.dirs.state, 'goals.json'),
    find: async (repo, onProgress) => {
      const id = randomUUID().slice(0, 8);
      const common = resolve(
        repo,
        await git(repo, 'rev-parse', '--git-common-dir').catch(() => '.git'),
      );
      const cache = join(context.dirs.worktrees, `goals-${id}-cache`);
      try {
        return await findGoals({
          repo,
          worktrees: context.dirs.worktrees,
          onProgress,
          sandbox: (copy, spec) => ({
            isolation: bwrapAvailable() ? 'bwrap' : 'worktree',
            worktree: copy,
            readOnly: [],
            data: spec.scope.data,
            path: spec.scope.path,
            network: spec.scope.network,
            cache,
            protect: [context.vault, context.paths.config, context.paths.data, context.dirs.agent],
            gitCommonDir: common,
            linksOf: repo,
          }),
        });
      } finally {
        await rm(cache, { recursive: true, force: true });
      }
    },
  });
  // Optional (0.32): `fresh` measures again rather than use the report kept for this commit;
  // `wait: false` answers at once, with `measuring` until done; `job` asks about that one again.
  routes.set('/research/goals', async (b) => {
    const allowed = routes.get('/research/specs')!;
    const { repo } = (await allowed({ repo: str(b, 'repo', 4096) })) as { repo: string };
    const job = optStr(b, 'job', 100);
    return goals.ask(repo, {
      fresh: bool(b, 'fresh'),
      wait: b.wait !== false,
      ...(job ? { job } : {}),
    });
  });
  // The sample project (0.32, STEP6 R8) for the first-run page's "Try a sample instead": made in
  // ~/mypi-sample once, then used again. It takes no folder: a browser cannot name where it goes.
  routes.set('/research/sample', async () => {
    const made = await createSample(join(process.env.HOME || homedir(), 'mypi-sample'));
    // A project this memory knows, so a paired browser may measure and start it there.
    memory.project(made.dir);
    return { repo: made.dir, created: made.created };
  });
  routes.set('/research/start', async (b) => {
    const { repo, path, text } = await findSpec(str(b, 'cwd'), optStr(b, 'name'));
    // `via` (0.35): an agent starts it, not the person.
    if (typeof b.via === 'string' && !bool(b, 'private')) d.runReads?.start(repo, text);
    memory.workIn(repo);
    return startTask({
      repo,
      path,
      text,
      fresh: bool(b, 'fresh'),
      worktreeOnly: bool(b, 'worktreeOnly'),
      autonomy: autonomy(b),
      agents: b.agents === undefined ? undefined : int(b, 'agents'),
      lead: typeof b.lead === 'boolean' ? b.lead : undefined,
      host: optStr(b, 'host', 40),
      private: bool(b, 'private'),
      model: b.model ?? b.agent,
      checker: b.checker,
    });
  });
  /** Socket only: Pi's /research setup asks for the shared setup prompt. */
  routes.set('/research/setup-prompt', (b) => ({
    prompt: setupPrompt('pi', optStr(b, 'goal', 2000)),
  }));
  routes.set('/research/ask', async (b) => {
    const question = str(b, 'question', 4000);
    const cwd = str(b, 'cwd');
    const repo = await repoRoot(cwd).catch(() => cwd);
    const slug =
      question
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .split('-')
        .filter(Boolean)
        .slice(0, 4)
        .join('-') || 'ask';
    const checker = await runChecker(b);
    const task = store.create({
      id: randomUUID(),
      name: `ask-${slug}`,
      project: memory.project(repo).id,
      repo,
      specPath: '',
      specHash: sha256(question),
      spec: questionSpec(question, `ask-${slug}`),
      kind: 'explore',
      isolation: bwrapAvailable() ? 'bwrap' : 'worktree',
      direction: null,
      checker: checker === undefined ? settingChecker() : checker,
      private: bool(b, 'private'),
    });
    spawnCoordinator(task);
    return { task: told(task) };
  });
  routes.set('/research/stop', (b) => {
    const task = require(str(b, 'task'));
    store.update(task.id, { stopRequested: true, resumeAt: null });
    record(task, 'research.stop', { now: bool(b, 'now') });
    const running = task.pid && alive(task.pid);
    if (running && bool(b, 'now')) process.kill(task.pid!, 'SIGTERM');
    if (!running && (active(task) || task.state === 'paused')) {
      store.update(task.id, {
        state: 'stopped',
        stopReason: 'stopped by you',
        ended: Date.now(),
        agentsBusy: 0,
      });
      record(task, 'research.state', { state: 'stopped' });
    }
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/pause', (b) => {
    const task = require(str(b, 'task'));
    if (!active(task)) throw new UserError(`"${task.name}" is not running.`);
    store.update(task.id, { pauseRequested: true });
    record(task, 'research.pause', {});
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/resume', async (b) => {
    const task = require(str(b, 'task'));
    if (task.state === 'done')
      throw new UserError(
        `"${task.name}" already finished.`,
        `Start a fresh run with \`${COMMAND} research run ${task.name} --fresh\`.`,
      );
    // 0.35: work for a teammate begins with its person's Start on its plan, each time anew.
    if (task.request && task.state !== 'paused')
      throw new UserError(
        'A teammate asked for this work, so it starts from their request.',
        `Read its plan and start it again: \`${COMMAND} team start ${task.request.slice(0, 11)}\`.`,
        'CONFLICT',
      );
    // A run that failed before its first experiment starts again when its spec or the
    // repository changed (the fix): new copies, new baseline, the edited spec.
    if (task.state === 'failed' && !store.experiments(task.id).length) {
      const path = join(task.repo, task.specPath);
      const text = existsSync(path) ? await readFile(path, 'utf8') : null;
      const head = await git(task.repo, 'rev-parse', 'HEAD').catch(() => null);
      const hash = text === null ? task.specHash : sha256(text);
      if (hash !== task.specHash || (head && head !== task.baseCommit)) {
        const spec = text === null ? task.spec! : parseSpec(text, path);
        if ((spec.kind ?? 'optimize') !== task.kind)
          throw new UserError(
            `The spec of "${task.name}" changed its kind.`,
            `Start a fresh run with \`${COMMAND} research run ${task.name} --fresh\`.`,
          );
        await restartRun(store, memory.db, task, spec, hash, context.dirs.worktrees);
        record(task, 'research.restarted', { spec: hash !== task.specHash, commit: head });
      }
    }
    // A failed run continues where it stopped: baseline runs, experiments and branch are kept.
    store.update(task.id, {
      stopRequested: false,
      pauseRequested: false,
      resumeAt: null,
      state: 'running',
      ended: null,
      error: null,
    });
    restarts.delete(task.id);
    record(task, 'research.state', { state: 'running' });
    spawnCoordinator(store.get(task.id)!);
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/note', (b) => {
    const task = require(str(b, 'task'));
    let target = optStr(b, 'target', 200) ?? 'task';
    // `agent:2` means the agent working in lane 2 now (what research status shows).
    const lane = /^agent:(\d+)$/.exec(target);
    if (lane) {
      const working = board.agents(task.id).filter((a) => a.ended === null && a.role !== 'lead');
      const agent = working.find((a) => a.lane === Number(lane[1]));
      if (!agent)
        throw new UserError(
          `No agent ${lane[1]} is working now.`,
          working.length
            ? `Working: ${working.map((a) => `agent ${a.lane}`).join(', ')}.`
            : 'No agents are working; send it to the team instead.',
        );
      target = `agent:${agent.id}`;
    }
    if (!/^(task|lead|idea:\d+|agent:[\w-]+)$/.test(target))
      throw new UserError(
        'A note goes to the team, the lead, an idea or an agent.',
        undefined,
        'BAD_REQUEST',
      );
    const note = board.addNote({
      task: task.id,
      target,
      text: str(b, 'text', 2000),
      author: 'owner',
      sticky: target === 'task' ? b.sticky !== false : false,
    });
    // A note that should not reach running agents now is marked delivered right away.
    if (target === 'task' && b.now === false) board.delivered(note.id);
    record(task, 'research.note', { id: note.id, target, text: note.text, author: 'owner' });
    return { note };
  });
  routes.set('/research/note/retire', (b) => {
    const id = int(b, 'id');
    const row = memory.db.prepare('SELECT task FROM notes WHERE id = ?').get(id) as
      | { task?: string }
      | undefined;
    if (!row?.task) throw new UserError(`No note ${id}.`, undefined, 'NOT_FOUND');
    board.retireNote(id);
    board.event(row.task, 'research.note.retired', { id });
    return { ok: true };
  });
  routes.set('/research/mode', (b) => {
    const task = require(str(b, 'task'));
    const mode = autonomy(b);
    if (!mode) throw new UserError('Missing "autonomy".', undefined, 'BAD_REQUEST');
    store.update(task.id, { autonomy: mode });
    record(task, 'research.mode', { autonomy: mode });
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/lead', (b) => {
    const task = require(str(b, 'task'));
    const on = b.on !== false;
    store.update(task.id, {
      lead: on,
      leadState: { ...task.leadState, disabledUntil: 0, errors: 0 },
    });
    record(task, 'research.lead', { state: on ? 'on' : 'off' });
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/agents', (b) => {
    const task = require(str(b, 'task'));
    const count = Math.max(1, Math.min(16, int(b, 'count')));
    store.update(task.id, { agentsTarget: count });
    record(task, 'research.agents', { count });
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/budget', (b) => {
    const task = require(str(b, 'task'));
    const extra = { ...task.budgetExtra };
    if (b.experiments !== undefined) extra.experiments = Math.max(0, int(b, 'experiments'));
    if (b.hours !== undefined) extra.hours = Math.max(0, Number(b.hours) || 0);
    store.update(task.id, { budgetExtra: extra });
    record(task, 'research.budget', extra);
    return { task: view(store.get(task.id)!) };
  });
  routes.set('/research/agent-stop', (b) => {
    const id = str(b, 'agent', 100);
    const agent = board.agent(id);
    if (!agent) throw new UserError(`No agent ${id}.`, undefined, 'NOT_FOUND');
    board.requestAgentStop(id);
    board.event(agent.task, 'research.agent.stop', { agent: id });
    return { ok: true };
  });
  routes.set('/research/remove', async (b) => {
    const task = require(str(b, 'task'));
    if (active(task) && task.pid && alive(task.pid))
      throw new UserError(
        `"${task.name}" is running.`,
        `Stop it first: \`${COMMAND} research stop ${task.name}\`.`,
      );
    for (const lane of task.lanes) await removeWorktree(task.repo, lane.path);
    if (task.worktree) await removeWorktree(task.repo, task.worktree);
    await rmdir(join(context.dirs.worktrees, task.id)).catch(() => {});
    // The project's record of what was tried keeps the run's measured attempts (0.30).
    const { tried } = memory.db
      .prepare(`SELECT count(*) AS tried FROM tried WHERE task = ? AND origin = ''`)
      .get(task.id) as { tried: number };
    store.remove(task.id);
    events.emit('research.removed', { task: task.id });
    return { removed: task.id, branch: task.branch, tried };
  });
  const watching = watchPlugin(d, { store, view, startTask, spawn: options.spawnWatch });
  controlRoutes({
    d,
    store,
    board,
    inbox,
    ideas,
    record,
    require,
    startTask,
    autonomy,
    spawn: spawnCoordinator,
  });
  const pulls = new PullRequests({ d, store, board });
  pullRoutes(d, pulls, store);
  return {
    store,
    board,
    inbox,
    spawnCoordinator,
    startTask,
    artifactsDir: resolve(artifacts),
    pulls,
  };
}
