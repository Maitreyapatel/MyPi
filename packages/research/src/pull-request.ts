// From a run's kept change to a pull request (0.35, STEP3 A9): one function, for `mypi research pr`, for the
// button on a page, and for a request whose person ticked it in advance. It pushes one branch that MyPi made
// and opens one draft pull request. Nothing here can merge, force a push, or write to a branch that is not
// a result of a run: the default branch neither, whatever git is set up to do.
import {
  agentLine,
  keyKind,
  redactLive,
  renderCard,
  startToBest,
  truncate,
  UserError,
  type CardNow,
  type Evidence,
  type TaskView,
} from '@mypi/shared';
import { codeAt, commitOf, filesBetween, git, quietRemote } from './git.js';
import { TEST_GLOBS } from './goals.js';
import { reportForPullRequest } from './journal.js';
import { run } from './process.js';
import { requestFolder } from './request.js';
import { globMatcher } from './spec.js';
import type { TaskRecord } from './store.js';

export interface PullRequest {
  url: string;
  number: number;
}
/** What a program answered. `code` is null when it is not on this computer. */
export interface Answered {
  code: number | null;
  stdout: string;
  stderr: string;
}
/** Runs `git push` and `gh`: in a terminal the person sees what they print, and may be asked to sign in. */
export type Runs = (program: 'git' | 'gh', args: string[], cwd: string) => Promise<Answered>;

export interface Proposal {
  /** The folder of the repository, and the run's branch in it. */
  repo: string;
  branch: string;
  title: string;
  body: string;
  /** The commit that was checked: that one goes, or nothing. Left out, the branch goes as it is now. */
  commit?: string;
  /** The project it must land in (`github.com/acme/api`), and the branch it is for. Left out, `gh` decides. */
  into?: { key: string; base: string };
}

/** The branches MyPi makes. No other is ever pushed from here, so the default branch is not either. */
const OURS = /^mypi\/[\w][\w./+@-]{0,200}$/;
const cannot = (message: string, fix: string, code: string) => new UserError(message, fix, code);

/** The address of the pull request in what `gh` printed: the last one, whole and plain. */
export function pullRequestIn(text: string, key?: string): PullRequest | null {
  for (const url of (text.match(/https:\/\/[^\s"'<>]+/g) ?? []).reverse()) {
    const [, place, number] =
      /^https:\/\/([^\s/?#@]+\/[^\s?#@]+)\/pull\/([1-9]\d{0,9})$/.exec(url) ?? [];
    if (place && (!key || place.toLowerCase() === key.toLowerCase()))
      return { url, number: Number(number) };
  }
  return null;
}
/** The last line of what a program said, fit to show: no secret, no address with a password in it. */
const lastLine = (text: string) =>
  truncate(
    agentLine(
      redactLive(text)
        .replace(/:\/\/[^\s/@]+@/g, '://')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !/^(hint:|error: failed to push|To |remote:\s*$)/.test(line))
        .at(-1) ?? '',
    ),
    200,
  );

/** Why a push did not go, in one sentence, with what to do. */
function pushProblem(said: string, branch: string): UserError {
  if (/'origin' does not appear to be a git/i.test(said)) return noRemote();
  if (/non-fast-forward|fetch first|stale info|cannot lock ref|updates were rejected/i.test(said))
    return cannot(
      'The remote has a branch of this name with other commits, so nothing was pushed.',
      `Look at ${branch} there. Delete it if nobody needs it, then try again.`,
      'BRANCH_MOVED',
    );
  if (
    /could not read (username|password)|authentication failed|permission denied \(publickey|terminal prompts disabled|invalid (username|credentials)|error: 401/i.test(
      said,
    )
  )
    return cannot(
      'git could not sign in to the remote, so nothing was pushed.',
      'Run `git push` once in this repository in a terminal, or `gh auth setup-git`. Then try again.',
      'SIGNED_OUT',
    );
  if (
    /permission|error: 403|denied|not allowed|protected branch|access rights|read-only|not authorized/i.test(
      said,
    )
  )
    return cannot(
      'You may not push to this repository, so nothing was pushed.',
      'Ask for write access to it, then try again.',
      'NO_RIGHT',
    );
  if (
    /could not resolve|unable to access|timed out|connection|network|not appear to be a git/i.test(
      said,
    )
  )
    return cannot(
      'The remote could not be reached, so nothing was pushed.',
      'Look at your network, then try again.',
      'OFFLINE',
    );
  return cannot(
    'git could not push the branch.',
    `It said: ${lastLine(said) || 'nothing'}`,
    'PUSH_FAILED',
  );
}
/** Why `gh` opened no pull request. The branch is pushed by then. */
function ghProblem(ran: Answered, host: string): UserError {
  const said = `${ran.stderr}\n${ran.stdout}`;
  if (ran.code === null) return NO_GH();
  if (
    ran.code === 4 ||
    /gh auth login|not logged in|authentication|HTTP 401|bad credentials/i.test(said)
  )
    return signedOut(host);
  if (/no commits between/i.test(said))
    return cannot(
      'The main branch has this change already, so there is nothing to propose.',
      'Look at the project’s newest commits.',
      'NOTHING_NEW',
    );
  if (/known github host|no git remotes/i.test(said))
    return cannot(
      'The project is not on a GitHub that `gh` knows, so it cannot open a pull request.',
      'The branch is pushed. Open the pull request there yourself.',
      'NOT_GITHUB',
    );
  if (
    /HTTP 403|HTTP 404|not accessible|must be a collaborator|could not resolve to a repository/i.test(
      said,
    )
  )
    return cannot(
      'GitHub did not let you open a pull request there.',
      'The branch is pushed. Ask for access to the project, then try again.',
      'NO_RIGHT',
    );
  return cannot(
    '`gh` could not open the pull request. The branch is pushed.',
    `It said: ${lastLine(said) || 'nothing'}`,
    'GH_FAILED',
  );
}
const noRemote = () =>
  cannot(
    'This project has no remote called origin, so there is nowhere to push to.',
    'Add one with `git remote add origin ADDRESS`, then try again.',
    'NO_REMOTE',
  );
const NO_GH = () =>
  cannot(
    'The GitHub command `gh` is not on this computer.',
    'Install it from cli.github.com and run `gh auth login`. Then try again.',
    'NO_GH',
  );
const signedOut = (host: string) =>
  cannot(
    '`gh` is not signed in.',
    `Run \`gh auth login${host && host !== 'github.com' ? ` --hostname ${host}` : ''}\`, then try again.`,
    'SIGNED_OUT',
  );

/** `git push` and `gh` where nobody can be asked for anything: in the background service. */
const quietly =
  (cwd: string, env: NodeJS.ProcessEnv): Runs =>
  (program, args) =>
    run(program, args, {
      cwd,
      timeout: 10 * 60_000,
      env: {
        ...process.env,
        ...env,
        GIT_TERMINAL_PROMPT: '0',
        GH_PROMPT_DISABLED: '1',
        GH_NO_UPDATE_NOTIFIER: '1',
        NO_COLOR: '1',
        LC_ALL: 'C',
      },
    }).then(
      ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
      (error: NodeJS.ErrnoException) => ({ code: null, stdout: '', stderr: error.message }),
    );

/**
 * Push a run's result to `origin`, then open a draft pull request of it. Done again, it finds the one that
 * is there. Each way it can fail is one plain sentence with what to do, and can be tried again. With
 * `runs`, a terminal where the person sees both programs: null when `gh` named no address there.
 */
export async function openPullRequest(p: Proposal): Promise<PullRequest>;
export async function openPullRequest(p: Proposal, runs: Runs): Promise<PullRequest | null>;
export async function openPullRequest(p: Proposal, runs?: Runs): Promise<PullRequest | null> {
  const { repo, branch } = p;
  if (!OURS.test(branch) || branch.includes('..'))
    throw cannot(
      'Only the result of a run is proposed from here.',
      'Push another branch yourself.',
      'BAD_REQUEST',
    );
  const tip = await commitOf(repo, `refs/heads/${branch}`);
  if (!tip || (p.commit && tip !== p.commit))
    throw cannot(
      tip
        ? 'The branch has other commits than the ones MyPi checked, so nothing was pushed.'
        : 'The run’s branch is gone from this repository, so nothing was pushed.',
      `Look at ${branch}, or run the work again.`,
      'BRANCH_MOVED',
    );
  const quiet = !runs;
  const go = runs ?? quietly(repo, await quietRemote(repo));
  // Without a terminal nobody sees a branch go out that no pull request follows: `gh` is asked first.
  const host = p.into ? p.into.key.split('/')[0]! : '';
  if (quiet) {
    if (!(await git(repo, 'config', '--get', 'remote.origin.url').catch(() => '')))
      throw noRemote();
    const ready = await go('gh', ['auth', 'status', ...(host ? ['--hostname', host] : [])], repo);
    if (ready.code === null) throw NO_GH();
    if (ready.code !== 0) throw signedOut(host);
  }
  // In the background nobody sees what the project's own `pre-push` hook does, or answers it. Its people
  // may have committed that hook, and the pull request runs the project's checks. A terminal runs it.
  const noHook = quiet ? ['-c', 'core.hooksPath=/dev/null'] : [];
  const pushed = await go('git', [...noHook, ...pushArgs(await plainPush(repo), p)], repo);
  if (pushed.code !== 0) throw pushProblem(`${pushed.stderr}\n${pushed.stdout}`, branch);
  const { into } = p;
  const created = await go(
    'gh',
    [
      ...['pr', 'create', '--draft', '--head', branch],
      ...(into ? ['--repo', into.key, '--base', into.base] : []),
      ...['--title', p.title, '--body', p.body],
    ],
    repo,
  );
  const said = `${created.stdout}\n${created.stderr}`;
  const there = /already exists/i.test(said);
  if (created.code !== 0 && !there) throw ghProblem(created, host);
  const found = pullRequestIn(created.code === 0 ? created.stdout : said, into?.key);
  if (found || !quiet) return found;
  // A `gh` that says less: ask it for the one of this branch.
  const seen = await go(
    'gh',
    ['pr', 'view', branch, ...(into ? ['--repo', into.key] : []), '--json', 'url'],
    repo,
  );
  const known = seen.code === 0 ? pullRequestIn(seen.stdout, into?.key) : null;
  if (!known)
    throw cannot(
      '`gh` did not say where the pull request is.',
      'Look at the project’s pull requests: it may be there.',
      'GH_FAILED',
    );
  return known;
}
/**
 * How this repository pushes when only a branch is named. Git may map the name to another branch, or force
 * it, by `remote.origin.push`. Then both ends are written out.
 */
const plainPush = async (repo: string) =>
  !(await git(repo, 'config', '--get-all', 'remote.origin.push').catch(() => ''));
function pushArgs(plain: boolean, { branch, commit }: Proposal): string[] {
  // What was checked is what goes, whatever git is set up to do, and nothing goes with it.
  if (commit)
    return [
      ...['push', '--no-follow-tags', '--recurse-submodules=no', 'origin'],
      `${commit}:refs/heads/${branch}`,
    ];
  return plain
    ? ['push', '-u', 'origin', branch]
    : ['push', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`];
}

// ─── What it says ─────────────────────────────────────────────────────────────────────────────────

/** A run's pull request title: its name, and its numbers when it measured a metric. */
export function pullRequestTitle(
  t: Pick<TaskView, 'name' | 'kind' | 'metricName' | 'baseline' | 'best'>,
) {
  const measured =
    t.kind !== 'build' && t.metricName && t.baseline !== null && t.best !== null
      ? ` (${t.metricName} ${startToBest(t.baseline, t.best)})`
      : '';
  return `research: ${t.name}${measured}`;
}
/** GitHub shows a title of at most this many characters. */
const TITLE_MAX = 100;
/** The title for work a teammate asked for: what works when it is done, in one line. */
export const requestTitle = (goal: string) =>
  truncate(agentLine(goal).replace(/[.\s]+$/, ''), TITLE_MAX);
/** Said on top of such a pull request. No name: the project's people may be others than the team's. */
export const ASKED_FOR = 'Asked for by a teammate through MyPi.';

/** GitHub keeps at most 65 536 characters of a pull request's body. */
const BODY_MAX = 65_000;
/**
 * A run's pull request body (0.33): its evidence card, then its report folded away, without the
 * chart and the names of files that stay on this computer. A report too long to fit is cut.
 */
export function pullRequestBody(
  card: string | null,
  report: string,
  name: string,
  command = 'mypi',
): string {
  const text = reportForPullRequest(report);
  if (!card) return text;
  const fold = (inside: string) =>
    `<details><summary>Full report</summary>\n\n${inside}\n\n</details>\n`;
  const room = BODY_MAX - card.length - fold('').length - 1;
  const more = `\n\nThe report goes on: \`${command} research report ${name}\` shows all of it.`;
  const fits = text.length <= room ? text : `${text.slice(0, room - more.length - 1)}…${more}`;
  return `${card}\n${fold(fits)}`;
}
/**
 * A run's evidence card for its pull request: judged against the branch as it is pushed, with the
 * team's notes only counted.
 */
export async function pullRequestCard(
  repo: string,
  branch: string | null,
  evidence: Evidence | null,
): Promise<string | null> {
  if (!evidence) return null;
  const tip = branch ? await commitOf(repo, `refs/heads/${branch}`) : null;
  const now: CardNow =
    tip && evidence.base
      ? { by: 'computer', ...(await codeAt(repo, tip, evidence.base)) }
      : { by: 'record' };
  return renderCard(evidence, { now, title: null, pr: null, notes: 'count' });
}

/** Its check was a test of its own under `.mypi/`, which is in no commit (0.35). */
export const hadOwnTest = (task: Pick<TaskRecord, 'spec' | 'name'>) =>
  !!task.spec?.metric.command.includes(requestFolder(task.name));
/**
 * Whether the change brings a test the project keeps. Asked of work whose check is not kept: else the
 * project's people get code that nothing checks.
 */
export async function lacksTest(
  task: Pick<TaskRecord, 'spec' | 'name' | 'repo' | 'baseCommit' | 'bestCommit'>,
): Promise<boolean> {
  if (!hadOwnTest(task) || !task.baseCommit || !task.bestCommit) return false;
  const changed = await filesBetween(task.repo, task.baseCommit, task.bestCommit);
  return !changed.some(globMatcher(TEST_GLOBS));
}
/** The project a repository is, as an address (`github.com/acme/api`), or null. */
export const addressOf = (key: string | null | undefined): string | null =>
  key && keyKind(key) === 'address' ? key : null;
