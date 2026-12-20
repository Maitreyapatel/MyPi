import type { DatabaseSync } from 'node:sqlite';
import {
  errorMessage,
  fitEvidence,
  getMeta,
  isOtherAgent,
  keyKind,
  UserError,
  type EvidenceCheck,
  type EvidenceCheckKind,
  type EvidenceFile,
  type EvidenceGap,
  type EvidenceMeasure,
  type EvidenceOpinion,
  type EvidenceRepeat,
  type EvidenceV1,
  type ExperimentView,
  type TriedRow,
} from '@mypi/shared';
import { checkKind, plainCommand, repoChecks, sameCommand } from './checks.js';
import { contentIds, filesBetween } from './git.js';
import { detectGoals, TEST_GLOBS, type Detected } from './goals.js';
import { confirmedResult } from './journal.js';
import { mean } from './rigor.js';
import { globMatcher } from './spec.js';
import { counted, type TaskRecord, type TaskStore } from './store.js';
import { runTried } from './tried.js';

/**
 * A run's evidence (0.33, STEP1 E1): what its check measured, on exactly which code, what else
 * was tried, and what nobody checked. Every line is computed from what the run recorded; the
 * record is built when asked and never stored.
 */

/** The checks that ran to an end on the code as it is now: a known result, or one the shell hid. */
export const ranOnCode = (checks: EvidenceCheck[]) =>
  checks.filter((c) => c.afterLastEdit && (c.result !== 'unknown' || c.why === 'hidden'));

/**
 * "Not checked", computed (E1): the repository's own checks that did not run on this code, each
 * check whose result the shell hid, no second opinion, no repeat on a second computer, and no
 * test file among the changed ones. A repository check counts as run when a check of its kind
 * ran, or the same command. A coverage run runs the tests, so it counts for them too; a plain
 * test run does not count for coverage.
 */
export function evidenceGaps(input: {
  checks: EvidenceCheck[];
  /** The checks that ran on this code: `ranOnCode(checks)` unless given. */
  ran?: Pick<EvidenceCheck, 'kind' | 'command'>[];
  /** The repository's own checks, from `repoChecks`. */
  repo: { kind: EvidenceCheckKind; command: string }[];
  opinion: EvidenceOpinion | null;
  repeats: EvidenceRepeat[];
  /** The path of every changed file. */
  paths: string[];
}): EvidenceGap[] {
  const ran = input.ran ?? ranOnCode(input.checks);
  const gaps: EvidenceGap[] = [];
  for (const check of input.repo) {
    const covered = ran.some(
      (r) =>
        r.kind === check.kind ||
        (check.kind === 'test' && r.kind === 'coverage') ||
        sameCommand(r.command, check.command),
    );
    if (!covered) gaps.push({ kind: 'check-not-run', check: check.kind, command: check.command });
  }
  const hidden = input.checks.filter((c) => c.why === 'hidden').map((c) => c.command);
  for (const command of new Set(hidden)) gaps.push({ kind: 'result-hidden', command });
  // A second opinion whose call failed said nothing.
  if (!input.opinion || input.opinion.verdict === 'error') gaps.push({ kind: 'no-opinion' });
  if (!input.repeats.length) gaps.push({ kind: 'not-repeated' });
  // Asked only of a change: with no file changed there is no test to miss.
  if (input.paths.length && !input.paths.some(globMatcher(TEST_GLOBS)))
    gaps.push({ kind: 'no-test-change' });
  return gaps;
}

export interface RunEvidenceInput {
  task: TaskRecord;
  experiments: ExperimentView[];
  /** The run's rows in the record of what was tried (`runTried`). */
  tried: TriedRow[];
  /** Every file that differs between the run's base and its result, with its id at the result. */
  files: EvidenceFile[];
  /** The repository's own checks (`detectGoals`); null when they could not be read. */
  detected: Detected | null;
  /** The project's key, such as `github.com/acme/api`, or null. */
  repo: string | null;
  /** The branch the result is on, when it is not the run's own. */
  branch?: string | null;
  who: EvidenceV1['who'];
  /** The notes the work relied on (E6). Nothing until they are recorded for a run. */
  relied?: EvidenceV1['relied'];
  /** Repeats on a second computer (E7). */
  repeats?: EvidenceRepeat[];
  /** The MyPi version, and when the record is made. */
  client: string;
  made: number;
}

/** The run kept a change: its result is another commit than the one it started from. */
const keptSomething = (task: TaskRecord) =>
  Boolean(task.bestCommit && task.baseCommit && task.bestCommit !== task.baseCommit);
/**
 * The end check, when it measured the run's result. A confirmation from before 0.33 names no
 * commit: it was always the result's.
 */
function confirmationOf(task: TaskRecord) {
  const c = task.confirmation;
  return c && (c.commit === undefined || c.commit === null || c.commit === task.bestCommit)
    ? c
    : null;
}
/**
 * The run's own check: the metric command of an optimize run, the acceptance command of a
 * build. It is `passed` only when the end check confirmed the result, and `failed` when the
 * result measured worse or the acceptance command failed at the end. Anything else is unknown:
 * a gain inside the noise, an end check that stopped early or never ran.
 */
function runCheck(input: RunEvidenceInput): EvidenceCheck[] {
  const { task } = input;
  if (task.kind === 'explore' || !task.spec || !keptSomething(task)) return [];
  const command = plainCommand(task.spec.metric.command);
  const c = confirmationOf(task);
  // A Build's end check runs the acceptance command 3 times: `effect` counts the passes.
  const failed =
    c?.verdict === 'worse' ||
    (task.kind === 'build' && c?.verdict === 'not confirmed' && c.effect < 3);
  const result = c?.verdict === 'confirmed' ? 'passed' : failed ? 'failed' : 'unknown';
  return [
    {
      command,
      kind: checkKind(command, input.detected) ?? 'other',
      result,
      why: result === 'unknown' ? 'no-result' : null,
      afterLastEdit: true,
      at: task.ended ?? input.made,
    },
  ];
}
/**
 * What the check measured. Before and after are the means of the pairs measured side by side at
 * the end, when there are any: the best of the noisy runs during the run overstates the gain.
 */
function measureOf(task: TaskRecord): EvidenceMeasure | null {
  if (task.kind === 'explore') return null;
  const c = confirmationOf(task);
  const pairs = c?.pairs ?? [];
  return {
    metric: task.metricName,
    direction: task.direction,
    baseline: pairs.length ? mean(pairs.map(([base]) => base)) : task.baseline,
    best: pairs.length ? mean(pairs.map(([, best]) => best)) : task.best,
    pairs: pairs.length,
    noise: task.noise?.used ?? task.calibration?.sd ?? null,
    verdict: c && c.verdict !== 'skipped' ? c.verdict : null,
    line: c ? (confirmedResult(task) ?? c.line) : null,
  };
}

/** A run's evidence from what it recorded. Pure: no clock, no git, no database. */
export function buildRunEvidence(input: RunEvidenceInput): EvidenceV1 {
  const { task } = input;
  const checks = runCheck(input);
  // Oldest first in the task: the newest round is the checker's last word.
  const round = task.opinion?.at(-1);
  const opinion: EvidenceOpinion | null = round
    ? { model: round.model, verdict: round.verdict, reasons: round.reasons, commit: round.commit }
    : null;
  const repeats = input.repeats ?? [];
  return fitEvidence({
    v: 1,
    source: 'run',
    ref: task.name,
    goal: task.goal,
    repo: input.repo,
    branch: input.branch ?? task.branch,
    base: task.baseCommit,
    covers: { commit: task.bestCommit, files: input.files, total: input.files.length },
    checks,
    measure: measureOf(task),
    tried: input.tried.map((r) => ({
      change: r.change,
      expected: r.expected,
      measured: r.measured,
      result: r.result,
    })),
    attempts: input.experiments.filter(counted).length,
    kept: input.experiments.filter((e) => e.status === 'kept').length,
    opinion,
    relied: input.relied ?? { shared: [], private: 0, shown: 0 },
    repeats,
    gaps: evidenceGaps({
      checks,
      // The run measured its result with this command, whatever the end check then said.
      ran: checks,
      repo: repoChecks(input.detected),
      opinion,
      repeats,
      paths: input.files.map((f) => f.path),
    }),
    who: input.who,
    made: input.made,
    client: input.client,
  });
}

export interface RunEvidenceDeps {
  db: DatabaseSync;
  store: TaskStore;
  /** The MyPi version that builds the record. */
  client: string;
  /** Whose run it is, by the name their team knows; null when nobody is signed in. */
  person?: string | null;
  relied?: EvidenceV1['relied'];
  repeats?: EvidenceRepeat[];
  /** The repository's own checks: `detectGoals` unless given. */
  detect?: (repo: string) => Promise<Detected | null>;
  now?: () => number;
}
/** The key of the run's project, as the projects table keeps it: of the project it merged into, if any. */
function projectKey(db: DatabaseSync, project: string | null): string | null {
  let id = project;
  let key: string | null = null;
  for (let hop = 0; id && hop < 5; hop++) {
    const row = db.prepare('SELECT key, merged_into FROM projects WHERE id = ?').get(id) as
      | { key?: string | null; merged_into?: string | null }
      | undefined;
    key = row?.key ?? null;
    id = row?.merged_into ?? null;
  }
  // A folder that is no repository has a key that names nothing elsewhere.
  return key && keyKind(key) ? key : null;
}
/** The coding agent that did the run's work and its model: its newest agent's, else its setting. */
function whoWorked(db: DatabaseSync, task: TaskRecord) {
  const ran = db
    .prepare(
      `SELECT model FROM agents WHERE task = ? AND model IS NOT NULL AND role NOT IN ('lead', 'critic')
       ORDER BY started DESC LIMIT 1`,
    )
    .get(task.id) as { model?: string } | undefined;
  const setting = getMeta<{ researchModel?: string }>(db, 'settings')?.researchModel;
  const model = ran?.model ?? task.model ?? setting ?? null;
  const provider = model?.split('/')[0];
  return { agent: isOtherAgent(provider) ? provider : 'pi', model };
}
/**
 * The evidence of a real run: its record from the store, and from git the files that differ
 * between where it started and its result, each with its content id at the result. An explore
 * run, or a run that kept nothing, gives a record with no checks.
 */
export async function runEvidence(deps: RunEvidenceDeps, taskId: string): Promise<EvidenceV1> {
  const task = deps.store.get(taskId);
  if (!task) throw new UserError(`No run "${taskId}".`, undefined, 'NOT_FOUND');
  const { baseCommit: base, bestCommit: best } = task;
  // Without the result's commits there is no saying which code was checked: that is an error.
  const files =
    keptSomething(task) && base && best
      ? await filesBetween(task.repo, base, best)
          .then((paths) => contentIds(task.repo, paths, best))
          .catch((error: unknown) => {
            throw new UserError(
              `MyPi could not read the changes of run "${task.name}" from git: ${errorMessage(error)}`,
            );
          })
      : [];
  // What the repository can check is read from its files; a folder that is gone has none.
  const detected = await (deps.detect ?? detectGoals)(task.repo).catch(() => null);
  return buildRunEvidence({
    task,
    experiments: deps.store.experiments(task.id),
    tried: runTried(deps.db, task.id),
    files,
    detected,
    repo: projectKey(deps.db, task.project),
    who: { person: deps.person ?? null, ...whoWorked(deps.db, task) },
    ...(deps.relied ? { relied: deps.relied } : {}),
    ...(deps.repeats ? { repeats: deps.repeats } : {}),
    client: deps.client,
    made: (deps.now ?? Date.now)(),
  });
}
