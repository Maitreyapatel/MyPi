// A goal of a team's board as work on this computer (0.36, STEP4 A3): the run that tries it, the check seen in a session,
// and the card that a run gets by itself.
//
// What goes to the server is whether this one check passed, when, on which branch and commit, and the number if it is one
// (`Goals.say`). No other command is ever told, and nothing that a command printed.
//
// A goal is often a teammate's: its words and its command are theirs. Nothing of it runs before the person who took it
// pressed Start, with the command in front of them: they send the one they saw, and another one does not run. It runs in
// the sandbox every run has. On a computer without one, they say yes to that too when a teammate wrote the command.
import { existsSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { repositoryOf, sessionPaused, type Memory, type Row } from '@mypi/memory';
import {
  bwrapAvailable,
  codeNow,
  currentBranch,
  detectGoals,
  filesOfCheck,
  git,
  goalLine,
  repoRoot,
  tryCheck,
  workSpec,
  type CodeNow,
  type Detected,
  type SandboxConfig,
  type Spec,
  type TaskRecord,
  type TaskStore,
} from '@mypi/research';
import {
  ACTIVE_STATES,
  columnOf,
  errorMessage,
  GOAL_LIMITS,
  canTry,
  checkProblem,
  forTeam,
  goalRunNow,
  resultOf,
  UserError,
  type Goal,
  type GoalCheck,
  type PrintedCode,
  type ResearchSnapshot,
  type TaskView,
} from '@mypi/shared';
import { goalIdOfRun, type Goals, type LocalGoalPage } from '@mypi/team';
import { pickAgent, type AgentReady } from '../commands/try.js';
import { COMMAND } from '../version.js';
import { knowCommands, onRecordedChecks, type RecordedCheck } from './evidence.js';
import type { DaemonContext } from './main.js';

const bad = (message: string, fix?: string, code = 'BAD_REQUEST') =>
  new UserError(message, fix, code);
/** What a goal's run may take: as a first run does (`mypi try`). */
export const GOAL_RUN = { attempts: 10, minutes: 30, agents: 2 } as const;
/** A card hears of its run at most this often. What ends it, or a better number, goes at once. */
const EVERY_MS = 30_000;

export interface GoalWorkDeps {
  goals: Goals;
  memory: Memory;
  store: Pick<TaskStore, 'get'>;
  routes: DaemonContext['routes'];
  startTask: (input: {
    repo: string;
    path: string;
    text: string;
    fresh: boolean;
    autonomy: 'auto';
    agents: number;
    model?: string | undefined;
  }) => Promise<{ task: TaskView }>;
  worktrees: string;
  /** What no command may ever see: MyPi's own folders and Pi's. */
  protect: string[];
  log?: (line: string) => void;
  /** In place of the repository's own look at itself, of git, and of a trial. */
  detect?: (repo: string) => Promise<Detected>;
  code?: (cwd: string, base?: string | null) => Promise<CodeNow | null>;
  sandbox?: boolean;
}

/** What a check that its person asked for came to. */
export interface GoalChecked {
  passed: boolean;
  /** The commit it ran on. */
  commit: string;
  /** There are changes that no commit holds: the check did not see them. */
  left: boolean;
  /** Its last lines when it failed, for this person alone. */
  printed: string;
}
/** Whether a number is what the goal asks for. */
export function reached(check: GoalCheck, value: number | null | undefined): boolean {
  if (check.kind !== 'number' || value === null || value === undefined) return false;
  const than = check.target ?? check.now;
  if (than === null) return true;
  const better = check.direction === 'lower' ? value < than : value > than;
  return better || (check.target !== null && value === than);
}

export class GoalWork {
  private readonly told = new Map<string, { at: number; best: number | null }>();
  /** Goals being started by this very process. */
  private readonly starting = new Set<string>();
  /** Runs whose card was asked for, and when: one that the server did not take is not asked for at every step. */
  private readonly asked = new Map<string, number>();
  constructor(private readonly deps: GoalWorkDeps) {
    deps.goals.sandbox = () => deps.sandbox ?? bwrapAvailable();
  }
  private get goals() {
    return this.deps.goals;
  }
  private log(line: string) {
    this.deps.log?.(`goals: ${line}`);
  }

  // ─── Let my MyPi try it ─────────────────────────────────────────────────────────────────────────

  /** The folder of a goal's project on this computer, while it still holds that repository. */
  folder(goal: Goal): string | null {
    const project = this.goals.projectHere(goal);
    if (!project) return null;
    const row = this.deps.memory.db
      .prepare('SELECT root FROM projects WHERE id = ?')
      .get(project) as Row | undefined;
    const root = typeof row?.root === 'string' ? row.root : null;
    return root && existsSync(root) && this.deps.memory.project(root).id === project ? root : null;
  }

  /**
   * Take a goal and start a run for it. The number of a goal that MyPi found is measured here, as this MyPi finds it in
   * this copy: no instructions come from the computer that found it.
   */
  async start(
    goal: Goal,
    options: { model?: string | undefined; saw?: string | undefined; unsandboxed?: boolean } = {},
  ): Promise<{ task: string }> {
    const { goals } = this;
    if (!canTry(goal))
      throw bad(
        goal.check.kind === 'look'
          ? 'Someone looks at this goal, so no run can tell that it is done.'
          : 'MyPi does not know how to measure this number by itself.',
        'Take it, and do it with your agent.',
      );
    const mine = goal.owner === goals.sync.me;
    const card = goals.card(goal);
    if (!mine && !card.can.includes('take'))
      throw bad(
        card.ownerName ? `${card.ownerName} has this goal.` : 'This goal cannot be taken now.',
      );
    if (goal.done || goal.aside) throw bad('This goal is not open any more.');
    this.allowed(goal, options);
    const last = goals.taskOf(goal.id);
    const running = last ? this.deps.store.get(last) : undefined;
    if (this.starting.has(goal.id) || (running && active(running)))
      throw bad(
        'A run works on this goal already.',
        `See it with \`${COMMAND} research status\`.`,
        'CONFLICT',
      );
    const repo = this.folder(goal);
    if (!repo) throw this.notHere(goal);
    this.starting.add(goal.id);
    try {
      const model = await this.model(options.model);
      const name = `goal-${goal.n}`;
      const { text, spec } =
        goal.check.kind === 'number'
          ? await this.measured(goal, repo)
          : await this.tests(goal, repo, name);
      if (goal.check.kind === 'command') await this.failsToday(goal, repo, spec, mine);
      if (!mine) await this.take(goal);
      const { task } = await this.deps.startTask({
        repo,
        path: join(repo, '.mypi', 'research', `${name}.md`),
        text,
        fresh: true,
        autonomy: 'auto',
        agents: GOAL_RUN.agents,
        ...(model ? { model } : {}),
      });
      goals.work(goal.id, task.id);
      if (this.tells) goals.say(goal.id, { run: { uid: this.uid(task.id) }, failed: null });
      return { task: task.id };
    } finally {
      this.starting.delete(goal.id);
    }
  }
  private uid = (task: string) => `${this.goals.sync.me}:${task}`;
  /** Whether results of runs go to the team at all (`team-share-runs`). */
  private get tells() {
    return this.goals.sync.tellsRuns?.() !== false;
  }
  /** Take it, as it was when its command was read: who wrote it can change it until somebody has it. */
  private async take(goal: Goal) {
    const now = await this.goals.act(goal.id, { act: 'take' });
    if (JSON.stringify(now.check) === JSON.stringify(goal.check) && now.text === goal.text) return;
    await this.goals.act(goal.id, { act: 'free' });
    throw changed();
  }
  /** Who does the work: the one asked for, the setting's, or the first of your agents that is ready. */
  private async model(asked: string | undefined): Promise<string | undefined> {
    const route = this.deps.routes.get('/sessions/models');
    if (!route) return asked;
    const { agents } = (await route({})) as { agents: AgentReady[] };
    const { researchModel } = this.deps.memory.settings() as { researchModel?: string };
    const pick = pickAgent(agents, researchModel, undefined, asked);
    if (!pick.ok) throw bad(pick.lines.join(' '), 'Sign one of them in, then try again.');
    return pick.send;
  }
  /** The spec of a goal with a command: any file may change but those that the command names. */
  private async tests(
    goal: Goal,
    repo: string,
    name: string,
  ): Promise<{ text: string; spec: Spec }> {
    const { command } = goal.check as Extract<GoalCheck, { kind: 'command' }>;
    const tracked = (await git(repo, 'ls-files').catch(() => '')).split('\n').filter(Boolean);
    const words = goalLine([goal.text, goal.why].filter(Boolean).join('. '));
    return workSpec({
      name,
      goal: words,
      check: command,
      files: ['**'],
      tests: null,
      keep: filesOfCheck(command, [], tracked),
      network: true,
      limits: GOAL_RUN,
    });
  }
  /** The spec that this MyPi writes for a number it finds in this repository, with the goal's target. */
  private async measured(goal: Goal, repo: string): Promise<{ text: string; spec: Spec | null }> {
    const check = goal.check as Extract<GoalCheck, { kind: 'number' }>;
    const found = await (this.deps.detect ?? detectGoals)(repo).catch(() => null);
    const own = found?.candidates.find((one) => one.name === check.key && one.kind === 'optimize');
    const same =
      own && (own.metric.direction === 'minimize' ? 'lower' : 'higher') === check.direction;
    if (!same)
      throw bad(
        `Your MyPi does not find this number in ${goalsName(this.goals, goal)} on this computer.`,
        'Pull the newest version of the project, then try again.',
      );
    const text =
      check.target === null
        ? own.text
        : own.text.replace(/^(# Metric\n(?:.+\n)+)/m, `$1target: ${check.target}\n`);
    return { text, spec: null };
  }
  /** A check that passes today leaves nothing to try. The card then says so. */
  private async failsToday(goal: Goal, repo: string, spec: Spec | null, mine: boolean) {
    const commit = await git(repo, 'rev-parse', 'HEAD').catch(() => '');
    if (!commit) throw bad('The project has no commit yet.', 'Commit your files, then try again.');
    const path = join(this.deps.worktrees, `goal-${randomUUID().slice(0, 8)}`);
    const said = await tryCheck({
      repo,
      commit,
      spec: spec!,
      test: null,
      path,
      sandbox: await this.sandbox(repo, spec!),
    });
    if (said.state === 'fails') return;
    if (said.state === 'cannot')
      throw bad(said.text, 'Change the check, or do it with your agent.');
    if (!mine) await this.take(goal);
    this.goals.work(goal.id, '');
    if (this.tells)
      this.goals.say(goal.id, { passed: { how: 'fresh', at: Date.now(), commit, of: [1, 1] } });
    throw bad(
      'Its check passes already, so there is nothing to try.',
      this.tells ? 'The card is in Checked now. Press Done when you agree.' : 'Press Done.',
      'CONFLICT',
    );
  }
  /**
   * Its person asks whether the check passes now: once, in a fresh copy of the last commit where they work. For a check that
   * no session showed, since its result was hidden behind a pipe, or that nobody ran.
   */
  async checkNow(
    goal: Goal,
    options: { saw?: string | undefined; unsandboxed?: boolean; cwd?: string | undefined } = {},
  ): Promise<GoalChecked> {
    const { goals, deps } = this;
    if (goal.check.kind !== 'command')
      throw bad(
        goal.check.kind === 'look'
          ? 'Someone looks at this goal.'
          : 'A run measures this number: `mypi board take N --run`.',
      );
    if (goal.owner !== goals.sync.me) throw bad('Take it first. Then you can check it here.');
    if (goal.done || goal.aside) throw bad('This goal is not open any more.');
    this.allowed(goal, options);
    const top = options.cwd ? await repoRoot(options.cwd).catch(() => null) : null;
    const repo =
      top && deps.memory.project(top).id === goals.projectHere(goal) ? top : this.folder(goal);
    if (!repo) throw this.notHere(goal);
    const commit = await git(repo, 'rev-parse', 'HEAD').catch(() => '');
    if (!commit) throw bad('The project has no commit yet.', 'Commit your files, then try again.');
    const branch = await currentBranch(repo);
    if (goal.pull?.state === 'open' && branch !== goal.branch)
      throw bad(
        `The goal's pull request is on ${goal.branch}, and this folder is on ${branch ?? 'no branch'}.`,
        `Switch to ${goal.branch}, then check it.`,
      );
    const { spec } = await this.tests(goal, repo, `goal-${goal.n}`);
    const said = await tryCheck({
      repo,
      commit,
      spec,
      test: null,
      path: join(deps.worktrees, `goal-${randomUUID().slice(0, 8)}`),
      sandbox: await this.sandbox(repo, spec),
    });
    if (said.state === 'cannot') throw bad(said.text);
    const passed = said.state === 'passes';
    const at = Date.now();
    goals.say(goal.id, {
      ...(branch ? { branch } : {}),
      ...(passed ? { passed: { how: 'fresh', at, commit, of: [1, 1] } } : { failed: { at } }),
    });
    const left = (await git(repo, 'status', '--porcelain').catch(() => '')) !== '';
    return { passed, commit, left, printed: passed ? '' : said.tail };
  }
  /** What has to be so before a goal's command runs here: it is the one they saw, and they know where it runs. */
  private allowed(goal: Goal, said: { saw?: string | undefined; unsandboxed?: boolean }) {
    if (goal.check.kind === 'command' && said.saw !== goal.check.command) throw changed();
    if (this.goals.bare(goal) && said.unsandboxed !== true)
      throw bad(
        'A teammate wrote this command, and this computer cannot isolate it. It would run as you.',
        'Say yes to that first. On Linux, installing bubblewrap isolates it.',
        'UNSANDBOXED',
      );
  }
  private notHere = (goal: Goal) =>
    bad(
      `${this.goals.placeOf(goal).name} is not on this computer.`,
      'Open it once with your agent, or run `mypi team link` in its folder.',
    );
  private async sandbox(repo: string, spec: Spec): Promise<(copy: string) => SandboxConfig> {
    const common = resolve(repo, await git(repo, 'rev-parse', '--git-common-dir'));
    const isolation =
      (this.deps.sandbox ?? bwrapAvailable()) ? ('bwrap' as const) : ('worktree' as const);
    return (copy) => ({
      isolation,
      worktree: copy,
      readOnly: [],
      data: spec.scope.data,
      path: spec.scope.path,
      network: spec.scope.network,
      cache: `${copy}-cache`,
      protect: this.deps.protect,
      gitCommonDir: common,
      linksOf: repo,
    });
  }

  // ─── The card follows the run ───────────────────────────────────────────────────────────────────

  /**
   * Something happened to a run. `shares`: its result goes to the team that has the project (runs.ts). A card that a run got
   * by itself says something of it only while that holds. A goal that its person started a run for says so on their word,
   * unless they switched results of runs off.
   */
  async follow({ task, experiments }: ResearchSnapshot, shares: boolean) {
    const id = this.goals.goalOfTask(task.id) ?? (shares ? await this.cardFor(task) : null);
    const goal = id ? this.goals.get(id) : null;
    if (!goal || goal.owner !== this.goals.sync.me || goal.done) return;
    const now = goalRunNow(goal);
    // It was given back meanwhile, and has another check now: this run tries the one before.
    const other = goal.check.kind === 'command' && !this.tried(goal.check.command, task);
    if (!this.tells || (goal.from === 'run' && !shares) || other) {
      this.told.delete(task.id);
      if (now?.uid === this.uid(task.id)) this.goals.say(goal.id, { run: null });
      return;
    }
    const last = this.told.get(task.id);
    const best = task.best ?? null;
    const ended = !active(task);
    // Another run took its place: this one says nothing more.
    if (now && now.uid !== this.uid(task.id) && !ended) return;
    if (ended) {
      if (now?.uid !== this.uid(task.id)) return;
      this.told.delete(task.id);
      return this.goals.say(goal.id, {
        run: { uid: this.uid(task.id), ended: true },
        ...branchOf(task),
        ...this.outcome(goal, task),
      });
    }
    const better = best !== null && best !== task.baseline && best !== last?.best;
    if (last && !better && Date.now() - last.at < EVERY_MS) return;
    this.told.set(task.id, { at: Date.now(), best });
    const attempt = Math.max(task.experiments, experiments.length);
    this.goals.say(goal.id, {
      run: {
        uid: this.uid(task.id),
        ...(attempt ? { attempt } : {}),
        ...(task.maxExperiments ? { of: Math.max(task.maxExperiments, attempt) } : {}),
      },
      ...branchOf(task),
      ...(better && goal.check.kind === 'number'
        ? { failed: { at: Date.now(), value: best } }
        : {}),
    });
  }
  /** What a run that ended says of the goal's check: only what the check at its end confirmed. */
  private outcome(goal: Goal, task: TaskView) {
    const at = Date.now();
    const said = task.confirmation;
    const confirmed = said?.verdict === 'confirmed';
    const commit = said?.commit ? { commit: said.commit } : {};
    // It broke off, or its person stopped it: nobody knows whether the check would pass.
    if (!confirmed && task.state !== 'done') return {};
    if (goal.check.kind === 'command')
      return confirmed && task.kind === 'build'
        ? { passed: { how: 'fresh' as const, at, of: [3, 3] as [number, number], ...commit } }
        : { failed: { at } };
    if (goal.check.kind !== 'number' || task.best === null) return {};
    // What counts is what was measured at the end, several times, not the one lucky try before.
    const again = (said?.pairs ?? []).map(([, value]) => value);
    const value = again.length
      ? again.reduce((sum, one) => sum + one, 0) / again.length
      : task.best;
    return confirmed && reached(goal.check, value)
      ? { passed: { how: 'fresh' as const, at, value, ...commit } }
      : value === task.baseline
        ? {}
        : { failed: { at, value } };
  }
  private tried(command: string, task: TaskView): boolean {
    const own = this.deps.store.get(task.id)?.spec?.metric.command;
    return own === undefined || own === command || forTeam(own) === command;
  }
  /**
   * Runs that ended while the service was off: nothing told of that, and their card says still that a run works on it.
   */
  async caughtUp(read: (task: string) => Promise<ResearchSnapshot | null>) {
    for (const goal of this.goals.running()) {
      const [who, id] = goalRunNow(goal)!.uid.split(':') as [string, string | undefined];
      if (who !== this.goals.sync.me || !id || this.goals.goalOfTask(id) !== goal.id) continue;
      const task = this.deps.store.get(id);
      if (task && active(task)) continue;
      const snap = task ? await read(id) : null;
      if (!snap?.task) this.goals.say(goal.id, { run: null });
      else await this.follow(snap, this.goals.sync.sharesRun?.(snap.task) ?? false);
    }
  }
  /**
   * The card a run in a team's project gets by itself, once: with the words its team hears of it (`runWords`), never who
   * asked for it. An investigation is a question and gets none.
   */
  private async cardFor(task: TaskView): Promise<string | null> {
    const { goals, deps } = this;
    if (!active(task) || task.kind === 'explore' || !task.project || !goals.offered()) return null;
    const place = goals.placeOfProject(task.project);
    // The same id each time: after a lost answer the server has the card already, and one that was deleted stays away.
    const id = goalIdOfRun(this.uid(task.id));
    if (goals.get(id)) {
      goals.work(id, task.id);
      return id;
    }
    if (!place || Date.now() - (this.asked.get(task.id) ?? 0) < EVERY_MS) return null;
    const check = this.checkOfRun(task);
    if (!check) return null;
    this.asked.set(task.id, Date.now());
    try {
      const said = goals.sync.runWords(this.uid(task.id), place.id, { goal: task.goal }) as {
        goal?: unknown;
      };
      const text = goalLine(String(said.goal ?? '')).slice(0, GOAL_LIMITS.text) || task.name;
      const made = await goals.add(place.id, { text, check, from: 'run', take: true }, id);
      goals.work(made.id, task.id);
      return made.id;
    } catch (error) {
      deps.log?.(`goals: no card for a run: ${errorMessage(error)}`);
      return null;
    }
  }
  /** When such a run is done, as a goal says it. Null: its baseline is not measured yet, or it cannot be said. */
  private checkOfRun(task: TaskView): GoalCheck | null {
    const spec = this.deps.store.get(task.id)?.spec;
    if (!spec) return null;
    const check: GoalCheck =
      task.kind === 'build'
        ? { kind: 'command', command: spec.metric.command }
        : {
            kind: 'number',
            name: (task.metricName ?? 'the number').slice(0, GOAL_LIMITS.name),
            unit: '',
            direction: task.direction === 'maximize' ? 'higher' : 'lower',
            target: spec.metric.target ?? null,
            now: task.baseline,
            noise: null,
          };
    if (check.kind === 'number' && check.now === null) return null;
    return checkProblem(check) ? { kind: 'look' } : check;
  }
  /** A run was removed from this computer. */
  removed(task: string) {
    const goal = this.goals.goalOfTask(task);
    if (goal && this.goals.get(goal)?.run?.uid === this.uid(task))
      this.goals.say(goal, { run: null });
  }

  // ─── The check, seen in a session ───────────────────────────────────────────────────────────────

  /** Goals of this person that are at work in the project of a folder, and that a command decides. */
  private here(cwd: string): Goal[] {
    const { goals, memory } = { goals: this.goals, memory: this.deps.memory };
    const mine = goals.mine().filter((goal) => goal.check.kind === 'command');
    if (!mine.length) return [];
    const project = memory.project(cwd).id;
    return mine.filter((goal) => goals.projectHere(goal) === project);
  }
  /** The commands that decide about them: each is a check here, whatever it runs. */
  commands = (cwd: string): string[] => {
    try {
      return this.here(cwd).map((goal) => (goal.check as { command: string }).command);
    } catch {
      return [];
    }
  };
  private inCopy(cwd: string): boolean {
    let folder = resolve(this.deps.worktrees);
    try {
      folder = realpathSync(folder);
    } catch {
      // Not made yet: nothing is in it.
    }
    return `${resolve(cwd)}${sep}`.startsWith(`${folder}${sep}`);
  }
  /** Checks of sessions that just ended: does one of them decide about a goal? */
  heard(checks: RecordedCheck[]) {
    for (const { id, cwd, seen, branch: on } of checks) {
      // In a copy that MyPi made for a run, the run itself says how it went, or nothing when it is private.
      if (!cwd || this.inCopy(cwd)) continue;
      const goals = this.here(cwd);
      if (!goals.length) continue;
      const row = this.deps.memory.db
        .prepare('SELECT * FROM session_checks WHERE id = ?')
        .get(id) as Row | undefined;
      if (!row) continue;
      // Hidden, refused or stopped: neither passed nor failed, unless the line printed the command's own exit code.
      const codes =
        typeof row.codes === 'string' ? (JSON.parse(row.codes) as PrintedCode[]) : undefined;
      const exit = row.ok === null || row.ok === undefined ? null : !!row.ok;
      if (exit === null && !codes) continue;
      // Nothing of a session whose person said since that it keeps nothing.
      if (sessionPaused(this.deps.memory.db, String(row.session))) continue;
      const place = { cwd, root: repositoryOf(cwd) };
      for (const goal of goals) {
        const { command } = goal.check as { command: string };
        // The line's one exit code: what does it say of this command, and not of another one beside it?
        const ok = resultOf(String(row.cmd ?? ''), command, exit, place, codes);
        if (ok === null) continue;
        // While its pull request is open, a check on another branch is about other work.
        if (goal.pull?.state === 'open' && !(seen && on === goal.branch)) continue;
        // Only the branch that git named there: the session's own may be that of another project.
        const branch = seen && on ? { branch: on } : {};
        const at = Number(row.at);
        const held = !!row.clean && typeof row.head === 'string';
        this.goals.say(goal.id, {
          ...branch,
          ...(ok
            ? {
                passed: {
                  how: 'session' as const,
                  at,
                  ...(held ? { commit: String(row.head) } : {}),
                },
              }
            : { failed: { at } }),
        });
        this.goals.seen(goal.id, ok && !held ? id : null);
      }
    }
  }
  /**
   * A check often passes before the commit. Once a commit holds exactly the files it saw, that is the commit that passed,
   * and a pull request with it stays checked.
   */
  async settle() {
    for (const { goal, check } of this.goals.uncommitted()) {
      const row = this.deps.memory.db
        .prepare('SELECT * FROM session_checks WHERE id = ?')
        .get(check) as Row | undefined;
      const cwd = typeof row?.cwd === 'string' ? row.cwd : null;
      const base = typeof row?.base === 'string' ? row.base : null;
      const files = typeof row?.files === 'string' ? (JSON.parse(row.files) as unknown[]) : [];
      if (
        !row ||
        !cwd ||
        columnOf(goal) === 'take' ||
        // What it saw is not known whole: no commit that all branches come from, or more files than are kept.
        !base ||
        files.length !== Number(row.total) ||
        // Its session keeps nothing now.
        sessionPaused(this.deps.memory.db, String(row.session)) ||
        Date.now() - Number(row.at) > 7 * 86_400_000
      ) {
        this.goals.seen(goal.id, null);
        continue;
      }
      const now = await (
        this.deps.code ? this.deps.code(cwd, base) : codeNow(cwd, 200, base)
      ).catch(() => null);
      if (!now?.clean || !now.head || now.branch !== row.branch) continue;
      if (now.base !== base || now.total !== files.length) continue;
      if (JSON.stringify(now.files) !== row.files) continue;
      this.goals.say(goal.id, {
        ...(now.branch ? { branch: now.branch } : {}),
        passed: { how: 'session', at: Number(row.at), commit: now.head },
      });
      this.goals.seen(goal.id, null);
    }
  }
}
const changed = () =>
  bad(
    'This goal is not as you saw it any more, so nothing started.',
    'Read it again, then start it.',
    'CONFLICT',
  );
const goalsName = (goals: Goals, goal: Goal) => goals.placeOf(goal).name;
const active = (task: Pick<TaskRecord | TaskView, 'state'>) =>
  ACTIVE_STATES.includes(task.state) || task.state === 'paused';
const branchOf = ({ branch }: Pick<TaskView, 'branch'>) => (branch ? { branch } : {});

/** On the background service. */
export function goalWorkPlugin(
  d: DaemonContext,
  deps: Pick<GoalWorkDeps, 'goals' | 'startTask'> & { store: TaskStore },
): GoalWork {
  const { memory, routes } = d;
  const { goals } = deps;
  const work = new GoalWork({
    ...deps,
    memory,
    routes,
    worktrees: d.context.dirs.worktrees,
    protect: [d.context.vault, d.context.paths.config, d.context.paths.data, d.context.dirs.agent],
    log: d.log,
  });
  routes.set('/goals/start', async (b): Promise<LocalGoalPage> => {
    if (b.agent !== undefined && b.agent !== null)
      throw bad(
        'Only you start this.',
        `Use the board in \`${COMMAND} ui\`, or \`${COMMAND} board take\`.`,
      );
    const { id } = (await routes.get('/goals/get')!({ id: b.id, cwd: b.cwd })) as LocalGoalPage;
    const goal = goals.get(id)!;
    const word = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
    await work.start(goal, {
      model: word(b.model),
      saw: word(b.saw),
      unsandboxed: b.unsandboxed === true,
    });
    return (await routes.get('/goals/get')!({ id })) as LocalGoalPage;
  });
  routes.set('/goals/check', async (b): Promise<LocalGoalPage & { checked: GoalChecked }> => {
    if (b.agent !== undefined && b.agent !== null)
      throw bad(
        'Only you ask for this check.',
        'An agent runs the command itself, alone on its line: MyPi sees that.',
      );
    const { id } = (await routes.get('/goals/get')!({ id: b.id, cwd: b.cwd })) as LocalGoalPage;
    const checked = await work.checkNow(goals.get(id)!, {
      saw: typeof b.saw === 'string' ? b.saw : undefined,
      unsandboxed: b.unsandboxed === true,
      cwd: typeof b.cwd === 'string' && b.cwd ? b.cwd : undefined,
    });
    await goals.flush();
    return { ...((await routes.get('/goals/get')!({ id })) as LocalGoalPage), checked };
  });
  knowCommands(work.commands);
  const call = <T>(path: string, body: Record<string, unknown>) =>
    Promise.resolve(routes.get(path)!(body) as T);
  d.lead(() => {
    const quiet = (what: Promise<unknown>) =>
      void what.catch((error: unknown) => d.log(`goals: ${errorMessage(error)}`));
    d.events.on((event) => {
      if (!event.type.startsWith('research.') || typeof event.task !== 'string' || !goals.offered())
        return;
      if (event.type === 'research.removed') return work.removed(event.task);
      const task = event.task;
      quiet(
        (async () => {
          const snap = await read(task);
          if (snap?.task) await work.follow(snap, goals.sync.sharesRun?.(snap.task) ?? false);
        })(),
      );
    });
    onRecordedChecks((checks) => work.heard(checks));
    const read = (task: string) =>
      call<ResearchSnapshot>('/research/snapshot', { task }).catch(() => null);
    const look = async () => {
      if (!goals.offered()) return;
      await work.settle();
      await work.caughtUp(read);
    };
    const timer = setInterval(() => quiet(look()), 15_000);
    timer.unref();
    d.onStop(() => Promise.resolve(clearInterval(timer)));
  });
  return work;
}
