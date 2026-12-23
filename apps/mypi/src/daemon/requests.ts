// A teammate's request as work on this computer (0.35, STEP3 A9): its plan for the person to read and
// change, Start, "Not now", and the thread that follows the run.
//
// Nothing starts without its person (T22). `threads/start` is the only way a request becomes a run. It
// takes the print of the plan the person read, and refuses any other. No agent may call it, no browser
// that was paired, and nothing calls it when MyPi starts again: a Start that was broken off is undone.
//
// Until then a teammate's words reach a model that only reads, and one command of the plan is tried in a
// sandbox with no network. After it, a run gets the text that `workSpec` made, and nothing else of them.
import { join } from 'node:path';
import {
  remoteBase,
  repeats,
  REQUEST_LIMITS,
  type RequestTest,
  type TaskRecord,
  type TaskStore,
} from '@mypi/research';
import {
  ACTIVE_STATES,
  agentLine,
  agentRefLabel,
  errorMessage,
  serverText,
  sha256,
  THREAD_CODES,
  truncate,
  UserError,
  workTitle,
  type PlanView,
  type RequestRun,
  type RequestView,
  type StartAnswer,
  type TaskView,
  type ThreadDetail,
  type ThreadState,
} from '@mypi/shared';
import {
  changePlan,
  forgetDraft,
  knownTeams,
  lastAsked,
  MAY_START,
  oneAtATime,
  pageOf,
  passesByItself,
  planOf,
  planStarted,
  planStarts,
  rulesFor,
  TeamError,
  teamProject,
  usedSource,
  wantPlan,
  wereStarting,
  type KeptPlan,
  type TeamSync,
  type Threads,
} from '@mypi/team';
import { contextDefaultModel, readSettings } from '../models.js';
import { COMMAND } from '../version.js';
import { standardsOf } from './agent-draft.js';
import type { DaemonContext } from './main.js';
import { passed, type PullRequests } from './pull-requests.js';
import { chooseChecker } from './second-opinion.js';
import {
  folderOf,
  newRequestName,
  isSandboxed,
  planFields,
  planProblem,
  projectsHere,
  settlePlan,
  specOf,
  trial,
  tried,
  type PlanDeps,
} from './work-plan.js';

type Body = Record<string, unknown>;
const bad = (message: string, fix?: string, code = 'BAD_REQUEST') =>
  new UserError(message, fix, code);
const CHANGED = 'The plan changed since you read it, so nothing started.';

export interface RequestDeps {
  threads: Threads;
  plan: PlanDeps;
  store: Pick<TaskStore, 'forRequest' | 'patchPull'>;
  /** Start a run (`researchPlugin`). */
  startTask: (input: {
    repo: string;
    path: string;
    text: string;
    fresh: boolean;
    worktreeOnly: boolean;
    autonomy: 'auto';
    agents: number;
    lead: boolean;
    checker: string;
    request: {
      thread: string;
      base: string;
      test: RequestTest | null;
      directions: string[];
      pull: { title: string; auto?: true; asked?: string };
    };
  }) => Promise<{ task: TaskView }>;
  pulls: PullRequests;
  /** Tell the person at once (`team.work`): an alert, on this computer only. */
  tell: (event: { thread: string; message: string; detail: string }) => void;
  /** Who gives the second opinion on a run, or `off`. Tests say it. */
  checker?: () => Promise<string>;
}
/** The title of the work, as its person reads it in the plan. */
const titleOf = (plan: Pick<KeptPlan, 'goal' | 'title'>) => plan.title || workTitle(plan.goal);
const active = (task: TaskRecord) => ACTIVE_STATES.includes(task.state) || task.state === 'paused';
/** What a run that ended makes of its thread. One the person stopped is "Not now". */
export const outcomeOf = (task: TaskRecord): ThreadState =>
  task.state === 'stopped' ? 'declined' : passed(task) ? 'checked' : 'failed';
/** Where a request's run is or how it ended, in one plain line for its person. */
export function runLine(task: TaskRecord): string {
  if (task.state === 'paused') return 'The work is paused.';
  if (active(task))
    return task.experiments
      ? `The work goes on: ${task.experiments} of ${task.maxExperiments} attempts are done.`
      : 'The work has begun.';
  if (task.state === 'stopped') return 'You stopped the work.';
  if (task.error) return `The work could not go on. ${truncate(agentLine(task.error), 300)}`;
  const said = task.opinion?.at(-1);
  if (passed(task))
    return [
      'The check passed 3 of 3 times.',
      said?.verdict === 'pass' && 'A second opinion agrees.',
      said?.verdict === 'fail' &&
        `A second opinion says it misses the goal: ${agentLine(said.reasons[0] ?? 'it gave no reason.')}`,
      said?.verdict === 'error' && 'The second opinion could not be had.',
    ]
      .filter(Boolean)
      .join(' ');
  if (task.kept) return task.confirmation?.line ?? 'The result could not be checked again.';
  if (task.stopReason?.includes('time limit'))
    return `The ${REQUEST_LIMITS.minutes} minutes ran out before an attempt passed the check.`;
  return task.experiments === 1
    ? 'One attempt was made, and it did not pass the check.'
    : `None of ${task.experiments} attempts passed the check.`;
}

/**
 * Why MyPi leaves the pull request to its person though they ticked it in advance, or null: it opens by
 * itself only what the check and the second opinion agree on, for the request as they read it.
 */
export function leavesToPerson(task: TaskRecord, t: ThreadDetail): string | null {
  const said = task.opinion?.at(-1);
  if (said?.verdict === 'fail') return 'A second opinion says that it misses the goal.';
  if (task.checker && (!said || said.verdict === 'error'))
    return 'The second opinion could not read it.';
  if (task.pull?.noTest) return 'The change brings no test of the project’s own.';
  if (lastAsked(t)?.id !== task.pull?.asked)
    return `${serverText(t.askerName) || 'Your teammate'} wrote more since you started it.`;
  return null;
}

/** Why the asker has not heard of a pull request, for the person who opened it, and what to do. */
export function unheardWhy(
  t: ThreadDetail,
  team: string,
  refusal: Pick<TeamError, 'status' | 'code' | 'message'>,
) {
  const name = serverText(t.askerName) || 'Your teammate';
  const why = (text: string, fix: string) => ({
    text: `${name} has not heard of it yet: ${text}`,
    fix,
  });
  if (refusal.code === THREAD_CODES.off)
    return why(`your MyPi is off in ${team}.`, 'Turn it on again, and MyPi tells them.');
  if (refusal.code === THREAD_CODES.movedOn)
    return {
      text: `${name} has not heard of it: the thread is closed, or went on meanwhile.`,
      fix: 'Tell them yourself.',
    };
  if (refusal.status === 400)
    return why(
      'your server knows no project of this team at that address.',
      'Look at the project under Team. MyPi tries again by itself.',
    );
  return why(`your server said: ${refusal.message}`, 'MyPi tries again by itself.');
}
/** How long the next try waits after the server refused an address, and at most after many. */
const AGAIN_MS = 5 * 60_000;
const AGAIN_AT_MOST_MS = 3_600_000;

export class Requests {
  /** Runs whose address the server refused: when it goes again, and after how many tries. */
  private readonly later = new Map<string, { at: number; tries: number; off: boolean }>();
  /** Who would give a second opinion, as the plan last said it. */
  private said: { at: number; by: string | null } | null = null;
  /** Requests being started by this very process. */
  private readonly at = new Set<string>();
  /** Requests whose Start was broken off, until it is known whether the server heard of it. */
  private readonly brokenOff = new Set<string>();
  readonly follow = oneAtATime(() => this.followAll());
  constructor(private readonly deps: RequestDeps) {
    deps.threads.onUnheard = (thread, refusal) => this.unheard(thread, refusal);
  }
  private get sync(): TeamSync {
    return this.deps.threads.sync;
  }

  // ─── What the person reads ──────────────────────────────────────────────────────────────────────

  /** Your standards, as the agents of a request get them, and nobody else. */
  private standards = () => standardsOf(pageOf(this.sync)?.text);
  /** Stands for the whole plan, for the request it answers, and for what goes with it. */
  private print(t: ThreadDetail, plan: KeptPlan): string {
    const { goal, check, test, files, tests, condition, network, pr, project, keeps } = plan;
    return sha256(
      JSON.stringify([
        [t.id, lastAsked(t)?.id, project, this.standards()],
        [goal, titleOf(plan), check, test && [test.name, test.text], files, tests, keeps],
        [condition, network, pr],
      ]),
    ).slice(0, 32);
  }
  /** The asker's own sentence is in a text: eight of their words in a row. */
  private saysAgain = (t: ThreadDetail, text: string) =>
    t.messages.some((m) => m.author === t.asker && repeats(text, m.text, 8));
  /**
   * Why a plan cannot go out as it is: each part of it ends in a commit, the report or the pull request,
   * and those hold neither the asker's name nor their words (STEP3 A9).
   */
  private askerIn(t: ThreadDetail, plan: KeptPlan): string | null {
    const name = serverText(t.askerName) || 'your teammate';
    const { goal, title, check, test, tests, files } = plan;
    const again = [goal, title ?? '', check, test?.text ?? '', tests ?? '', ...files];
    if (again.some((text) => this.saysAgain(t, text)))
      return `Say it in your own words first. The plan has a sentence of ${name}’s request in it, and others will read it.`;
    return plan.names
      ? `Take ${name}’s name out of the plan first. The project’s people will read it.`
      : null;
  }
  private planView(t: ThreadDetail, plan: KeptPlan, at: number): PlanView {
    const { marks, used, project, name: _name, names: _names, ...rest } = plan;
    const source = (one: { kind: 'note' | 'summary'; id: number; private: boolean }) =>
      usedSource(this.sync, { ...one, cited: true });
    const sandbox = isSandboxed(this.deps.plan);
    return {
      ...rest,
      title: plan.title ?? '',
      at,
      print: this.print(t, plan),
      project: teamProject(this.sync, t.team, project) ?? { key: project, name: project },
      stops:
        planProblem(plan) ??
        this.askerIn(t, plan) ??
        (!plan.trial
          ? 'The check was not tried yet.'
          : plan.trial.state === 'passes' || plan.trial.state === 'cannot'
            ? `Change the check first. ${plan.trial.text}`
            : plan.trial.state === 'later' && sandbox && !plan.network
              ? 'The check was not tried yet.'
              : null),
      marks: marks.flatMap(({ part, kind, id }) => {
        const found = source({ kind, id, private: true });
        return found ? [{ part, source: found }] : [];
      }),
      repeatsRequest: this.saysAgain(t, plan.goal),
      used: used.flatMap((one) => source(one) ?? []),
    };
  }
  async view(t: ThreadDetail): Promise<RequestView> {
    const { plan: deps, store } = this.deps;
    const row = planOf(this.sync, t);
    const task = store.forRequest(t.id);
    const run: RequestRun | null = task
      ? {
          id: task.id,
          name: task.name,
          line: runLine(task),
          ended: !active(task),
          passed: passed(task),
          pull: task.pull ?? null,
        }
      : null;
    const on = rulesFor(this.sync, t.team);
    const waits = MAY_START.includes(t.state);
    const state =
      t.state === 'working' || (run && !run.ended)
        ? 'started'
        : row?.state === 'starting'
          ? 'starting'
          : row?.state === 'wanted' && waits
            ? 'writing'
            : row?.plan
              ? 'ready'
              : 'none';
    return {
      state,
      plan: row?.plan ? this.planView(t, row.plan, row.at) : null,
      why:
        state !== 'none'
          ? null
          : !on.on || !on.work
            ? 'Your MyPi does not take on work in this team.'
            : (row?.none ??
              (waits
                ? 'There is no plan for this on this computer.'
                : 'Your MyPi has not looked at it yet.')),
      run,
      standards: this.standards(),
      limits: {
        attempts: REQUEST_LIMITS.attempts,
        minutes: REQUEST_LIMITS.minutes,
        attemptMinutes: REQUEST_LIMITS.attemptMinutes,
      },
      sandbox: isSandboxed(deps),
      opinion: waits ? await this.opinion() : null,
      projects: projectsHere(this.sync, t.team),
    };
  }

  // ─── What the person does ───────────────────────────────────────────────────────────────────────

  /** A request that waits for its person, and that nothing works on now. */
  private open(t: ThreadDetail): ThreadDetail {
    if (this.at.has(t.id)) throw bad('This work is being started already.', undefined, 'CONFLICT');
    const run = this.deps.store.forRequest(t.id);
    if (this.deps.pulls.busy(run?.id))
      throw bad(
        'Its pull request is being opened now.',
        'Look at it again in a moment.',
        'CONFLICT',
      );
    if (t.state === 'working' || (run && active(run)))
      throw bad(
        'This work goes on already.',
        run ? `See it with \`${COMMAND} research status ${run.name}\`.` : undefined,
        'CONFLICT',
      );
    if (!MAY_START.includes(t.state))
      throw bad(
        'This request does not wait for you.',
        `See it: \`${COMMAND} team thread ${t.id.slice(0, 11)}\`.`,
        'CONFLICT',
      );
    const { on, work } = rulesFor(this.sync, t.team);
    if (!on || !work)
      throw bad(
        'Your MyPi does not take on work in this team.',
        'Turn that on under Your MyPi, in your browser.',
      );
    return t;
  }
  /** Have a plan written: where none is, or a new one. */
  make(t: ThreadDetail, project?: string) {
    this.open(t);
    if (project && !folderOf(this.sync, t.team, project))
      throw bad('No folder of that project is on this computer.', 'Choose one that is here.');
    wantPlan(this.sync, t, project);
    this.deps.threads.tellHere(t.id);
    this.deps.threads.wake();
  }
  /** Keep the plan as its person changed it, then try its check again if that may say something else now. */
  async save(t: ThreadDetail, b: Body): Promise<RequestView> {
    const { sync } = this;
    this.open(t);
    const now = planOf(sync, t)?.plan ?? null;
    const print = now ? this.print(t, now) : '';
    if (now && b.print !== print)
      throw bad(
        'The plan changed since you read it.',
        'Look at it again, then change it.',
        'CONFLICT',
      );
    const key = typeof b.project === 'string' && b.project ? b.project : now?.project;
    const root = key ? folderOf(sync, t.team, key) : null;
    if (!key || !root)
      throw bad(
        'Say which project of this team it is in.',
        'Choose one with a folder on this computer.',
      );
    const same = now?.project === key;
    const base = same && now.base ? now.base : await remoteBase(root);
    const name = now?.name ?? newRequestName();
    const given = Object.fromEntries(
      ['goal', 'title', 'check', 'test', 'files', 'tests', 'condition', 'network', 'pr']
        .filter((part) => b[part] !== undefined)
        .map((part) => [part, b[part]]),
    );
    const plan: KeptPlan = {
      why: '',
      unsure: '',
      used: [],
      read: [],
      keeps: [],
      marks: [],
      ...now,
      ...planFields({ ...now, ...given }, name),
      project: key,
      name,
      base: base && { branch: base.branch, commit: base.commit, at: base.at },
      trial: null,
    };
    const next = await settlePlan(sync, t, plan, root);
    const judged = (one: KeptPlan) =>
      JSON.stringify([one.check, one.test, one.files, one.keeps, one.network, one.base?.commit]);
    if (now && judged(now) === judged(next)) next.trial = now.trial;
    const keep = (from: string, to: KeptPlan) =>
      changePlan(sync, t, (is) => ((is ? this.print(t, is) : '') === from ? to : null));
    if (!keep(print, next))
      throw bad(
        'The plan changed since you read it.',
        'Look at it again, then change it.',
        'CONFLICT',
      );
    if (!next.trial) {
      const said = await tried(this.deps.plan, next, root);
      // Not when it was changed again meanwhile: that one gets a trial of its own.
      if (said) keep(this.print(t, next), { ...next, trial: said });
    }
    this.deps.threads.tellHere(t.id);
    return this.view(this.deps.threads.get(t.id) ?? t);
  }

  /**
   * The person pressed Start on the plan with this print. All that can be refused is before the thread
   * moves; the server takes that move once, so two computers of theirs never do the same work.
   */
  async start(t: ThreadDetail, b: Body): Promise<StartAnswer> {
    const { threads, plan: deps } = this.deps;
    const { sync } = this;
    this.open(t);
    const plan = planOf(sync, t)?.plan;
    if (!plan) throw bad('There is no plan to start.', 'Make one first, or write it yourself.');
    if (typeof b.print !== 'string' || b.print !== this.print(t, plan))
      throw bad(CHANGED, 'Read it again, then start it.', 'CONFLICT');
    const view = this.planView(t, plan, 0);
    if (view.stops) throw bad(view.stops);
    if (view.marks.length && b.private !== true)
      throw bad(
        'A part of the plan has words of a private note, and the project’s people will read it.',
        'Change those words, or say that they may go.',
      );
    const sandbox = isSandboxed(deps);
    if (!sandbox && b.unsandboxed !== true)
      throw bad(
        'This computer cannot isolate the work. The agent’s commands run as you.',
        'Say yes to that for this request, or do not start it here.',
      );
    const root = folderOf(sync, t.team, plan.project);
    if (!root) throw bad('The project’s folder is not on this computer any more.');
    this.model();
    if (!planStarts(sync, t.id)) throw bad(CHANGED, 'Read it again, then start it.', 'CONFLICT');
    this.at.add(t.id);
    threads.tellHere(t.id);
    let undo = true;
    try {
      const base = await this.base(root, plan, b);
      if ('offer' in base) return { started: false, offer: base.offer };
      // The check, and the project's own tests, on the very code the work begins with.
      const said = await trial(deps, plan, { root, commit: base.commit, yes: true });
      if (said.state !== 'fails') {
        const at = { branch: base.branch, commit: base.commit, at: base.at };
        planStarted(sync, t.id);
        changePlan(sync, t, (is) => (is ? { ...is, base: at, trial: said } : null));
        throw bad(`Nothing started. ${said.text}`, 'Change the plan, then start it again.');
      }
      const checker = await this.checker();
      // What the person said yes to still holds: nobody wrote on, and no rule changed meanwhile.
      const now = await threads.read(t.id);
      if (!now)
        throw bad('Your server cannot be reached now, so nothing started.', 'Try again soon.');
      const still = MAY_START.includes(now.state) ? planOf(sync, now)?.plan : null;
      if (!still || this.print(now, still) !== b.print)
        throw bad(CHANGED, 'Read it again, then start it.', 'CONFLICT');
      const { text, spec } = specOf(still);
      this.brokenOff.add(t.id);
      await threads.moveNow(now, 'working').catch((error: unknown) => {
        const refused = error instanceof TeamError && !passesByItself(error.status);
        if (refused) this.brokenOff.delete(t.id);
        // Without an answer the thread may have moved all the same: `follow` finds out.
        else undo = false;
        throw bad(
          refused
            ? 'The request moved on meanwhile, so nothing started.'
            : 'Your server cannot be reached now, so nothing started.',
          'Look at it again.',
          'CONFLICT',
        );
      });
      const started = await this.deps
        .startTask({
          repo: root,
          // Never written: the run keeps its text, as "Investigate it" does.
          path: join(root, '.mypi', 'research', `${spec.name}.md`),
          text,
          fresh: true,
          worktreeOnly: !sandbox,
          autonomy: 'auto',
          agents: 1,
          lead: false,
          checker: checker ?? 'off',
          request: {
            thread: t.id,
            base: base.commit,
            test: still.test,
            directions: [
              ...still.condition.split('\n').map(agentLine).filter(Boolean),
              ...this.standards(),
            ],
            pull: {
              title: titleOf(still),
              // Their yes to the pull request in advance, for this one request (T22).
              ...(still.pr && { auto: true as const, asked: lastAsked(now)?.id ?? '' }),
            },
          },
        })
        .catch(async (error: unknown) => {
          await threads.move(threads.get(t.id) ?? now, 'failed').catch(() => {});
          throw error;
        });
      return { started: true, run: started.task.id };
    } finally {
      this.at.delete(t.id);
      if (undo) {
        this.brokenOff.delete(t.id);
        planStarted(sync, t.id);
      }
      threads.tellHere(t.id);
      void this.follow().catch(() => {});
    }
  }
  /** The commit the work begins with: the remote's default branch as it is now, or what the person chose. */
  private async base(root: string, plan: KeptPlan, b: Body) {
    const chosen = typeof b.base === 'string' ? b.base : null;
    const found = await remoteBase(root, { fetch: !chosen });
    if (!found)
      throw bad('The project has no main branch here, so the work has nothing to start from.');
    if (found.from === 'fetched') return found;
    // They chose the last one that is here, by its id: it is still that one.
    if (chosen && chosen === found.commit) return found;
    const why =
      found.from === 'own'
        ? 'This project has no remote called origin.'
        : 'The project’s remote could not be reached.';
    return { offer: { branch: found.branch, commit: found.commit, at: found.at, why } };
  }
  /** The model that does the work, as a run chooses it. */
  private model(): string {
    const { researchModel } = this.sync.options.memory.settings() as { researchModel?: string };
    const choice = contextDefaultModel(readSettings(this.deps.plan.agentDir));
    if (researchModel) return researchModel;
    if (!choice)
      throw bad(
        'No model is chosen for research.',
        `Choose one: \`${COMMAND} settings research-model PROVIDER/MODEL\`, or /model in Pi.`,
      );
    return `${choice.provider}/${choice.model}`;
  }
  /** Who gives the second opinion, or null when nobody here can (second-opinion.ts). */
  private async checker(): Promise<string | null> {
    if (this.deps.checker) {
      const given = await this.deps.checker();
      return given === 'off' ? null : given;
    }
    const { researchCheckerModel: set } = this.sync.options.memory.settings() as {
      researchCheckerModel?: string | null;
    };
    return chooseChecker({
      db: this.sync.db,
      agentDir: this.deps.plan.agentDir,
      doer: this.model(),
      set,
    });
  }
  /** The same for the plan, asked at most once a minute: the page reads it again with each change. */
  private async opinion(): Promise<string | null> {
    if (this.said && Date.now() - this.said.at < 60_000 && this.said.at <= Date.now())
      return this.said.by;
    // Without a model for the work there is none for this either, and Start says so.
    const ref = await this.checker().catch(() => null);
    this.said = { at: Date.now(), by: ref && agentRefLabel(ref) };
    return this.said.by;
  }

  /** "Not now", with why, when they say it. */
  async decline(t: ThreadDetail, why?: string): Promise<boolean> {
    const { threads } = this.deps;
    const last = this.deps.store.forRequest(t.id);
    if (this.deps.pulls.busy(last?.id))
      throw bad(
        'Its pull request is being opened now.',
        'Look at it again in a moment.',
        'CONFLICT',
      );
    if (this.at.has(t.id) || t.state === 'working') {
      const run = last;
      throw bad(
        'This work goes on already.',
        run ? `Stop it with \`${COMMAND} research stop ${run.name}\`.` : undefined,
        'CONFLICT',
      );
    }
    if (!['waiting', 'passed', 'checked'].includes(t.state))
      throw bad('This request does not wait for you.', undefined, 'CONFLICT');
    if (planOf(this.sync, t)?.state === 'wanted') forgetDraft(this.sync, t.id);
    const sent = await threads.move(t, 'declined');
    // After it: words before it would be an answer.
    return why ? (await threads.say(threads.get(t.id) ?? t, why)) && sent : sent;
  }

  // ─── The thread follows the run ─────────────────────────────────────────────────────────────────

  /** When MyPi starts: a Start that was broken off is no Start. */
  begin() {
    for (const thread of wereStarting(this.sync)) {
      this.brokenOff.add(thread);
      planStarted(this.sync, thread);
    }
    void this.follow().catch(() => {});
  }
  private async followAll() {
    const { threads, store } = this.deps;
    if (!this.sync.me) return;
    const waiting = new Set(
      threads
        .mine()
        .flatMap((row) => (row.op === 'state' || row.op === 'message' ? [row.thread] : [])),
    );
    for (const t of threads.all()) {
      if (t.kind !== 'work' || t.owner !== this.sync.me || waiting.has(t.id) || this.at.has(t.id))
        continue;
      const run = store.forRequest(t.id);
      const broken = this.brokenOff.has(t.id);
      // Whether the server moved it before the Start was broken off, only the server can say.
      const now = broken ? await threads.read(t.id) : t;
      if (!now) continue;
      const to = this.next(now, run, broken);
      if (to) await threads.move(now, to).catch(() => {});
      else if (run && t.state === 'checked') this.propose(t, run);
      if (broken) {
        this.brokenOff.delete(t.id);
        planStarted(this.sync, t.id);
        threads.tellHere(t.id);
      }
    }
  }
  /**
   * Work that passed its check, on a thread that says so. When its pull request is open the thread hears
   * where, once. When its person ticked in advance that it opens by itself, it is opened now, once: they
   * are told what came of it, and after a try that failed it is theirs to press. A push may take minutes, so
   * the other threads do not wait for it: `busy` holds this one.
   */
  private propose(t: ThreadDetail, run: TaskRecord) {
    const { pulls, threads } = this.deps;
    const pull = run.pull;
    if (!pull || !passed(run) || pulls.busy(run.id)) return;
    if (pull.url) return this.address(t, run, pull.url);
    if (!pull.auto || pull.problem) return;
    const name = serverText(t.askerName) || 'your teammate';
    const tell = (message: string, detail: string) =>
      this.deps.tell({ thread: t.id, message, detail });
    const why = leavesToPerson(run, t);
    if (why) {
      const text = `MyPi opened no pull request by itself. ${why}`;
      pulls.failed(run, { text, fix: 'Look at the result, then open it yourself.' });
      threads.tellHere(t.id);
      return tell(`The work for ${name} passed its check. Look at it before it goes out.`, why);
    }
    void pulls
      .open(run, { auto: true })
      .then(
        ({ url }) => tell(`MyPi opened the pull request for ${name}'s request, as you said.`, url),
        (error: unknown) =>
          tell(
            `The work for ${name} passed its check, and its pull request could not be opened.`,
            errorMessage(error),
          ),
      )
      .finally(() => {
        threads.tellHere(t.id);
        void this.follow().catch(() => {});
      });
  }
  /** The server did not take the address: the asker was not told, and the page says why. */
  private unheard(thread: string, refusal: TeamError) {
    const { store, threads } = this.deps;
    const [t, run] = [threads.get(thread), store.forRequest(thread)];
    if (!t || !run?.pull?.url) return;
    const tries = (this.later.get(run.id)?.tries ?? 0) + 1;
    const wait = Math.min(AGAIN_AT_MOST_MS, AGAIN_MS * 2 ** Math.min(tries - 1, 10));
    const off = refusal.code === THREAD_CODES.off;
    this.later.set(run.id, { at: Date.now() + wait, tries, off });
    store.patchPull(run.id, { told: null, unheard: unheardWhy(t, this.teamName(t), refusal) });
  }
  private teamName = (t: ThreadDetail) =>
    knownTeams(this.sync).find((team) => team.id === t.team)?.name ?? 'your team';
  /** A rule or a switch changed: what waited for your MyPi to be on again goes now. */
  switched() {
    for (const [run, { off }] of this.later) if (off) this.later.delete(run);
    void this.follow().catch(() => {});
  }
  /** Tell the thread where its pull request is, once, when the server can take it. */
  private address(t: ThreadDetail, run: TaskRecord, url: string) {
    const { store, threads } = this.deps;
    if (run.pull!.told || (this.later.get(run.id)?.at ?? 0) > Date.now()) return;
    // The server takes a word of your MyPi only while it is on, so it is not asked while it is off.
    if (!rulesFor(this.sync, t.team).on) {
      const off = { status: 409, code: THREAD_CODES.off, message: '' };
      const unheard = unheardWhy(t, this.teamName(t), off);
      if (run.pull!.unheard?.text === unheard.text) return;
      store.patchPull(run.id, { unheard });
      return threads.tellHere(t.id);
    }
    threads.propose(t, url, () => store.patchPull(run.id, { told: true, unheard: null }));
  }
  private next(t: ThreadDetail, run: TaskRecord | undefined, broken: boolean): ThreadState | null {
    const ended = !run || !active(run);
    if (broken && t.state === 'working' && ended) return 'failed';
    if (!run) return null;
    if (!ended) return t.state === 'passed' || t.state === 'failed' ? 'working' : null;
    return t.state === 'working' ? outcomeOf(run) : null;
  }
}

export function requestRoutes(d: DaemonContext, requests: Requests, threads: Threads) {
  const { routes } = d;
  const { sync } = threads;
  /** A request to you, by its id or the beginning of it. For you only: an agent has no way to it. */
  const request = async (b: Body, what: string): Promise<ThreadDetail> => {
    if (b.agent !== undefined && b.agent !== null)
      throw bad(
        `Only you ${what}.`,
        `Open it with \`${COMMAND} ui\`, or use \`${COMMAND} team thread\`.`,
      );
    const { id } = (await routes.get('/threads/get')!({ id: b.id })) as { id: string };
    const t = threads.get(id)!;
    if (t.kind !== 'work' || t.owner !== sync.me)
      throw bad('That is no request for work that came to you.');
    return t;
  };
  routes.set('/threads/plan', async (b) => requests.view(await request(b, 'read a plan')));
  routes.set('/threads/plan/make', async (b) => {
    const t = await request(b, 'have a plan made');
    requests.make(t, typeof b.project === 'string' && b.project ? b.project : undefined);
    return requests.view(threads.get(t.id) ?? t);
  });
  routes.set('/threads/plan/save', async (b) =>
    requests.save(await request(b, 'change a plan'), b),
  );
  routes.set('/threads/start', async (b) => requests.start(await request(b, 'start work'), b));
  routes.set('/threads/decline', async (b) => {
    const t = await request(b, 'decline a request');
    const why = typeof b.why === 'string' && b.why.trim() ? b.why.trim() : undefined;
    return { sent: await requests.decline(t, why) };
  });
}

/** On the background service: the routes at once, and the threads follow once this one leads. */
export function requestsPlugin(
  d: DaemonContext,
  deps: Omit<RequestDeps, 'store' | 'tell'> & { store: TaskStore },
): Requests {
  const requests = new Requests({
    ...deps,
    tell: (event) => d.events.emit('team.work', { ...event }),
  });
  const { threads } = deps;
  requestRoutes(d, requests, threads);
  const again = () => void requests.follow().catch(() => {});
  d.lead(() => {
    requests.begin();
    d.events.on((event) => {
      if (event.type.startsWith('research.')) again();
      else if (event.type === 'team.changed') requests.switched();
    });
    threads.on(again);
    threads.sync.synced.push(() => Promise.resolve(again()));
  });
  return requests;
}
