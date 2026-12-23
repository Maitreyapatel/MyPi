// A run's pull request from this computer (0.35, STEP3 A9, T22). `research/pr` opens one when its person
// presses the button, and nothing else reaches it: no agent, no browser that was paired. For work a
// teammate asked for, `requests.ts` opens it by itself too, when its person ticked that for this one request
// and the work passed. What goes out is the run's branch, its evidence card and its report. For a
// teammate's request it says so, without a name.
import { normalizeRemote, projectIdentity } from '@mypi/memory';
import {
  addressOf,
  ASKED_FOR,
  git,
  openPullRequest,
  pullRequestBody,
  pullRequestCard,
  pullRequestTitle,
  pushedElsewhere,
  recallOf,
  remoteBase,
  requestReport,
  requestTitle,
  type Board,
  type Proposal,
  type PullRequest,
  type TaskRecord,
  type TaskStore,
} from '@mypi/research';
import { ACTIVE_STATES, errorMessage, UserError, type Evidence } from '@mypi/shared';
import { COMMAND } from '../version.js';
import type { DaemonContext } from './main.js';

const bad = (message: string, fix?: string, code = 'BAD_REQUEST') =>
  new UserError(message, fix, code);
/** A Build's end check ran on the result three times and passed each time. */
export const passed = (task: TaskRecord) =>
  task.state === 'done' && task.kept > 0 && task.confirmation?.effect === 3;

/**
 * A report as it goes to a project for someone else. The agents wrote parts of it: on GitHub `@name` would
 * call somebody, and `#12` would point at an issue of the project.
 */
const forAll = (report: string) => report.replace(/([@#])(?=\w)/g, '$1\u200b');

export interface PullDeps {
  d: Pick<DaemonContext, 'routes' | 'memory'>;
  store: TaskStore;
  board: Pick<Board, 'event'>;
}
export class PullRequests {
  /** Runs whose pull request is being opened by this very process. */
  private readonly at = new Set<string>();
  constructor(private readonly deps: PullDeps) {}
  /** It is being opened now, so nothing else is decided about this work. */
  busy = (task: string | undefined) => !!task && this.at.has(task);

  /** Whether the run read notes that its project's people may not have: its report may repeat them. */
  private readAll = (task: TaskRecord) => {
    const recall = recallOf(this.deps.d.memory.db, task);
    return recall === 'private' || recall === 'before';
  };
  /** Refuse what cannot be proposed, before anything is asked of git. */
  private check(task: TaskRecord, isPrivate: boolean) {
    if (this.at.has(task.id))
      throw bad('Its pull request is being opened already.', undefined, 'CONFLICT');
    if (ACTIVE_STATES.includes(task.state) || task.state === 'paused')
      throw bad(`"${task.name}" still works.`, 'Wait until it has ended.', 'CONFLICT');
    if (!task.kept || !task.branch || !task.bestCommit)
      throw bad(`"${task.name}" kept no change, so there is nothing to propose.`);
    if (task.request && !passed(task))
      throw bad(
        'The work did not pass its check, so there is nothing to propose.',
        'Start it again from the request.',
      );
    if (this.readAll(task) && !isPrivate)
      throw bad(
        'This run may have read all your notes, and its report goes into the pull request.',
        'Read the report first, then say that it may go.',
      );
  }
  /** What goes out: for a teammate's request into the project itself, else where `gh` would open one. */
  private async proposal(task: TaskRecord): Promise<Proposal> {
    const { routes } = this.deps.d;
    const ask = <T>(route: string, body: Record<string, unknown>) =>
      Promise.resolve(routes.get(route)?.(body) as T | undefined);
    const evidence = (
      await ask<{ evidence: Evidence | null }>('/evidence/get', { run: task.id }).catch(() => null)
    )?.evidence;
    const card = await pullRequestCard(task.repo, task.branch, evidence ?? null).catch(() => null);
    // For a teammate it is of the work. A run of one's own has its report, about measuring too, without the lines
    // that have words of a note its person keeps.
    const report = task.request
      ? forAll(
          requestReport(task, this.deps.store.experiments(task.id), {
            diffStat: await git(
              task.repo,
              ...['diff', '--stat', task.baseCommit!, task.bestCommit!],
            ).catch(() => ''),
            gaps: evidence?.gaps ?? [],
          }),
        )
      : (await ask<{ text: string | null }>('/research/report', { task: task.id, team: true }))
          ?.text;
    const body = pullRequestBody(card, report ?? '', task.name, COMMAND);
    const what = { repo: task.repo, branch: task.branch!, commit: task.bestCommit! };
    if (!task.request) return { ...what, title: pullRequestTitle(task), body };
    // The folder may hold another repository by now, also one of another team.
    const key = addressOf(projectIdentity(task.repo).key);
    const was = this.deps.d.memory.db
      .prepare('SELECT key FROM projects WHERE id = ?')
      .get(task.project ?? '') as { key?: string } | undefined;
    if (!key || key !== was?.key)
      throw bad(
        'The folder is no longer the project this work was done in, so nothing was pushed.',
        'Look at its remote called origin.',
      );
    // A push address of its own (`pushurl`, `pushInsteadOf`) may be another repository, such as a fork.
    if ((await pushedElsewhere(task.repo)).some((url) => normalizeRemote(url) !== key))
      throw bad(
        'git is set up here to push to another place than the project, so nothing was pushed.',
        'Look at `git remote -v` in the project. Its push address must be the project’s.',
      );
    const base = await remoteBase(task.repo);
    if (!base || base.from === 'own')
      throw bad(
        'The project’s remote has no main branch here, so there is nothing to propose it for.',
        'Run `git fetch origin` in the project, then try again.',
      );
    return {
      ...what,
      title: requestTitle(task),
      body: `${ASKED_FOR}\n\n${body}`,
      into: { key, base: base.branch },
    };
  }
  /**
   * Push the run's result and open its pull request, or find the one that is there. `auto`: its person
   * ticked it in advance. A try that fails is kept with the run, with what to do, and can be made again.
   */
  async open(
    task: TaskRecord,
    how: { auto?: boolean; private?: boolean } = {},
  ): Promise<PullRequest> {
    const { store, board } = this.deps;
    this.check(task, how.private === true);
    this.at.add(task.id);
    try {
      const made = await openPullRequest(await this.proposal(task));
      store.patchPull(task.id, { ...made, at: Date.now(), problem: null });
      board.event(task.id, 'research.pr', {
        name: task.name,
        ...made,
        ...(how.auto ? { auto: true } : {}),
      });
      return made;
    } catch (error) {
      const fix = error instanceof UserError ? (error.fix ?? null) : null;
      this.failed(task, { text: errorMessage(error), fix });
      throw error;
    } finally {
      this.at.delete(task.id);
    }
  }
  /** Keep why there is no pull request, for the pages of the run and its request. */
  failed(task: TaskRecord, problem: { text: string; fix: string | null }) {
    this.deps.store.patchPull(task.id, { problem: { ...problem, at: Date.now() } });
  }
}

export function pullRoutes(
  d: Pick<DaemonContext, 'routes' | 'events'>,
  pulls: PullRequests,
  store: TaskStore,
) {
  // Only the person at this computer: class `never` for remote use, and no call that names an agent.
  d.routes.set('/research/pr', async (b): Promise<PullRequest> => {
    if (b.agent !== undefined && b.agent !== null)
      throw bad('Only you open a pull request.', `Press the button in \`${COMMAND} ui\`.`);
    const task = typeof b.task === 'string' ? store.find(b.task) : undefined;
    if (!task)
      throw bad('No such run.', `List them with \`${COMMAND} research status\`.`, 'NOT_FOUND');
    try {
      return await pulls.open(task, { private: b.private === true });
    } finally {
      // What came of it shows at once on every open page.
      d.events.emit('research.changed', { task: task.id });
    }
  });
}
