import type { DatabaseSync } from 'node:sqlite';
import {
  errorMessage,
  EVIDENCE_CHECK_KINDS,
  fitEvidence,
  getMeta,
  isOtherAgent,
  keyKind,
  runSessionId,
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
import { contentIds, filesBetween, isAncestor } from './git.js';
import { detectGoals, TEST_GLOBS, type Detected } from './goals.js';
import { confirmedResult } from './journal.js';
import { supportFolder } from './lanes.js';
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
  /**
   * The base `files` start from, when it is not where the run started: the base of the branch
   * the result is on, which a pull request of it starts from. The run's start unless given.
   */
  base?: string | null;
  /** The repository's own checks (`detectGoals`); null when they could not be read. */
  detected: Detected | null;
  /** The project's key, such as `github.com/acme/api`, or null. */
  repo: string | null;
  /** The branch the result is on, when it is not the run's own. */
  branch?: string | null;
  who: EvidenceV1['who'];
  /** The notes the work relied on (E6): `readRelied` for the run's session. Nothing unless given. */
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
 * What ran on the result, for the gaps: the run's own check, whatever the end check then said. In a run for a
 * teammate's request (0.35) that may be a small test it brought, which is not one of the project's. The
 * project's own test command is the spec's check there, and no change was kept without it.
 */
function ranOnResult(input: RunEvidenceInput, checks: EvidenceCheck[]) {
  const { task, detected } = input;
  if (!task.request || !checks.length) return checks;
  const tests = task.spec?.check;
  return [
    ...checks.filter((c) => !c.command.includes(`${supportFolder(task.name)}/`)),
    ...(tests ? [{ command: tests, kind: checkKind(tests, detected) ?? 'other' }] : []),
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
  // A check that passes or fails has no number that says anything: "expected 2, measured 1" (0.35).
  const scored = task.spec?.metric?.parse?.kind !== 'exit-code';
  return fitEvidence({
    v: 1,
    source: 'run',
    ref: task.name,
    goal: task.goal,
    repo: input.repo,
    branch: input.branch ?? task.branch,
    base: input.base ?? task.baseCommit,
    covers: { commit: task.bestCommit, files: input.files, total: input.files.length },
    checks,
    measure: measureOf(task),
    tried: input.tried.map((r) => ({
      change: r.change,
      expected: scored ? r.expected : null,
      measured: scored ? r.measured : null,
      result: r.result,
    })),
    attempts: input.experiments.filter(counted).length,
    kept: input.experiments.filter((e) => e.status === 'kept').length,
    opinion,
    relied: input.relied ?? { shared: [], private: 0, shown: 0 },
    repeats,
    gaps: evidenceGaps({
      checks,
      ran: ranOnResult(input, checks),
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
  /** The notes the run relied on: read from its rows in the recall log unless given. */
  relied?: EvidenceV1['relied'];
  /** What the run's team has of a note (`readRelied`). Without it, no note is named. */
  has?: TeamWords;
  repeats?: EvidenceRepeat[];
  /** The branch the result is on now, when it is not the run's own: merged into the one checked out. */
  branch?: string | null;
  /**
   * That branch's base. When it is an ancestor of the run's start, the record's base, its files
   * and its test gap are taken from it: work on the branch before the run is in a pull request too.
   */
  base?: string | null;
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
 *
 * What it relied on (E6) comes from the recall log: the notes its searches found, logged under
 * the run's own session id, and those its agents then cited. A run from before 0.33 has no such
 * rows, so it relied on nothing that anyone recorded.
 */
export async function runEvidence(deps: RunEvidenceDeps, taskId: string): Promise<EvidenceV1> {
  const task = deps.store.get(taskId);
  if (!task) throw new UserError(`No run "${taskId}".`, undefined, 'NOT_FOUND');
  const { baseCommit: start, bestCommit: best } = task;
  // The branch's base, when the run started on top of it; else where the run started.
  const from =
    deps.base &&
    start &&
    deps.base !== start &&
    keptSomething(task) &&
    (await isAncestor(task.repo, deps.base, start))
      ? deps.base
      : null;
  const base = from ?? start;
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
    ...(from ? { base: from } : {}),
    detected,
    repo: projectKey(deps.db, task.project),
    who: { person: deps.person ?? null, ...whoWorked(deps.db, task) },
    relied: deps.relied ?? readRelied(deps.db, runSessionId(task.id), deps.has),
    ...(deps.repeats ? { repeats: deps.repeats } : {}),
    ...(deps.branch !== undefined ? { branch: deps.branch } : {}),
    client: deps.client,
    made: (deps.now ?? Date.now)(),
  });
}

/**
 * What the work relied on (STEP1 E6), for a session and for a run alike: the notes it was shown
 * and then cited or acted on. A shared note is named by its first line and its author. A private
 * one is only counted: its text never enters a record.
 */

/** One `recalls` row: the notes shown, and which of them were cited or acted on (`m:12`). */
export interface RecallRow {
  refs: string[];
  cited: string[];
  applied: string[];
}
/** A note as memory keeps it, for `reliedOn`. */
export interface ReliedNote {
  id: number;
  text: string;
  /** The team has it. Anything else is only counted. */
  shared: boolean;
  /** Its author's name, when it is known. */
  author: string | null;
  /** When it was written. */
  at: number | null;
}
const noteRef = (ref: unknown): ref is string => typeof ref === 'string' && /^m:\d+$/.test(ref);
const firstLine = (text: string) =>
  text
    .split('\n')
    .find((line) => line.trim())
    ?.trim() ?? '';
/** Pure: the `relied` field from the rows of one session or run and the notes they name. */
export function reliedOn(recalls: RecallRow[], notes: ReliedNote[]): EvidenceV1['relied'] {
  const shown = new Set(recalls.flatMap((r) => r.refs).filter(noteRef));
  const used = new Set(recalls.flatMap((r) => [...r.cited, ...r.applied]).filter(noteRef));
  const byRef = new Map(notes.map((note) => [`m:${note.id}`, note]));
  const shared: EvidenceV1['relied']['shared'] = [];
  let unshared = 0;
  for (const ref of used) {
    const note = byRef.get(ref);
    // A note that is gone since was relied on all the same: counted, and nothing of it quoted.
    if (note?.shared && firstLine(note.text))
      shared.push({ text: firstLine(note.text), author: note.author, at: note.at });
    else unshared++;
  }
  return { shared, private: unshared, shown: new Set([...shown, ...used]).size };
}
/** The name the person's team knows them by, or null when they are in no team. */
export function personName(db: DatabaseSync): string | null {
  const me = getMeta<string>(db, 'team.me');
  if (!me) return null;
  const row = db.prepare('SELECT name FROM team_users WHERE id = ?').get(me) as
    | { name?: string }
    | undefined;
  return row?.name ?? null;
}
const refsOf = (value: unknown): string[] => {
  try {
    const parsed: unknown = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter(noteRef) : [];
  } catch {
    return [];
  }
};
/**
 * What the team that reads the evidence has of a note, by its number here: `teamHas` of @mypi/team,
 * which this package does not know. Null for a note it does not have.
 */
export type TeamWords = (
  note: number,
) => { text: string; author: string | null; at: number } | null;
/**
 * `relied` for one session id, read from memory: its `recalls` rows and the notes they name. A note is
 * named only when the team `has` it, in the team's words and with its author's name (0.34.2). Any other
 * is counted: one the person keeps, one about them, one on its way. Without `has`, all of them are.
 */
export function readRelied(
  db: DatabaseSync,
  session: string,
  has: TeamWords = () => null,
): EvidenceV1['relied'] {
  const recalls = (
    db
      .prepare('SELECT refs, cited, applied FROM recalls WHERE session = ? ORDER BY id')
      .all(session) as { refs?: unknown; cited?: unknown; applied?: unknown }[]
  ).map((r) => ({ refs: refsOf(r.refs), cited: refsOf(r.cited), applied: refsOf(r.applied) }));
  const used = [...new Set(recalls.flatMap((r) => [...r.cited, ...r.applied]))];
  if (!used.length) return reliedOn(recalls, []);
  const notes = used.flatMap((ref): ReliedNote[] => {
    const id = Number(ref.slice(2));
    const words = has(id);
    return words ? [{ id, shared: true, ...words }] : [];
  });
  return reliedOn(recalls, notes);
}

/**
 * One row of a session's commands and edits, as memory keeps it (`session_checks`): plain
 * values, so this package needs nothing of memory's.
 */
export interface SessionRow {
  kind: 'cmd' | 'edit';
  /** A check's own command text. */
  cmd: string | null;
  /** The kind of check; 'none' or null for a command that is no check, or not read yet. */
  checkKind: string | null;
  /** How it ended. With `why` null too, its result never arrived. */
  ok: boolean | null;
  why: 'hidden' | 'refused' | 'no-result' | null;
  at: number;
  branch: string | null;
  /** The code a check saw (`codeNow`); `files` is null when nobody looked. */
  head: string | null;
  base: string | null;
  files: EvidenceFile[] | null;
  total: number | null;
  clean: boolean | null;
}
export interface SessionEvidenceInput {
  /** The session's id. */
  session: string;
  /** Its rows, in the order its calls were made. */
  rows: SessionRow[];
  /** Its `recalls` rows and the notes they name; or the field itself, when already read. */
  recalls?: RecallRow[];
  notes?: ReliedNote[];
  relied?: EvidenceV1['relied'];
  /** The repository's own checks (`detectGoals`); null when they could not be read. */
  detected: Detected | null;
  /** The project's key, such as `github.com/acme/api`, or null. */
  repo: string | null;
  who: EvidenceV1['who'];
  repeats?: EvidenceRepeat[];
  client: string;
  made: number;
}
const isCheckKind = (kind: string | null): kind is EvidenceCheckKind =>
  (EVIDENCE_CHECK_KINDS as readonly string[]).includes(kind ?? '');
/** An edit that changed a file, as far as anyone knows: not one that failed or was refused. */
const edited = (row: SessionRow) =>
  row.kind === 'edit' && row.ok !== false && row.why !== 'refused';
/**
 * A plain session's evidence from its rows (STEP1 E1, E5). Pure: no clock, no git, no database.
 *
 * - `checks`: each distinct check, by its line and its kind, with its newest result. A call whose
 *   result never arrived is unknown. `afterLastEdit` goes by the order of the calls.
 * - `covers`: what the newest passed check after the last edit saw; with none, what the newest
 *   passed check saw. Its commit is named only when the working tree was exactly that commit.
 * - `gaps`: as for a run (`evidenceGaps`). With a file list that was cut, nobody can say that
 *   no test changed, so that gap is left out.
 * - A session has no goal of its own, no measure and no attempts.
 */
export function buildSessionEvidence(input: SessionEvidenceInput): EvidenceV1 {
  const lastEdit = input.rows.findLastIndex(edited);
  const ran = input.rows
    .map((row, at) => ({ row, afterLastEdit: at > lastEdit }))
    .filter(({ row }) => row.kind === 'cmd' && isCheckKind(row.checkKind) && row.cmd);
  // The newest result of each command: a later row replaces an earlier one of the same words.
  const checks: EvidenceCheck[] = [];
  for (const { row, afterLastEdit } of ran) {
    const result = row.ok === true ? 'passed' : row.ok === false ? 'failed' : 'unknown';
    const command = row.cmd!.trim();
    // One line may hold several checks (0.33: each row keeps its whole line): one for each kind.
    const earlier = checks.findIndex(
      (check) => check.kind === row.checkKind && sameCommand(check.command, command),
    );
    if (earlier >= 0) checks.splice(earlier, 1);
    checks.push({
      command,
      kind: row.checkKind as EvidenceCheckKind,
      result,
      why: result === 'unknown' ? (row.why ?? 'no-result') : null,
      afterLastEdit,
      at: row.at,
    });
  }
  const passed = ran.filter(({ row }) => row.ok === true);
  const seen = (passed.findLast((p) => p.afterLastEdit) ?? passed.at(-1))?.row;
  const files = seen?.files ?? [];
  const total = Math.max(seen?.total ?? 0, files.length);
  const repeats = input.repeats ?? [];
  const gaps = evidenceGaps({
    checks,
    repo: repoChecks(input.detected),
    opinion: null,
    repeats,
    paths: files.map((f) => f.path),
  }).filter((gap) => gap.kind !== 'no-test-change' || total === files.length);
  return fitEvidence({
    v: 1,
    source: 'session',
    ref: input.session,
    goal: null,
    repo: input.repo,
    // The branch the covered code was on; else the one the session last named.
    branch: seen?.branch ?? input.rows.findLast((row) => row.branch)?.branch ?? null,
    base: seen?.base ?? null,
    covers: { commit: seen?.clean && seen.head ? seen.head : null, files, total },
    // Newest call first: two results of the same moment keep the order they were made in.
    checks: [...checks].reverse(),
    measure: null,
    tried: [],
    attempts: 0,
    kept: 0,
    opinion: null,
    relied: input.relied ?? reliedOn(input.recalls ?? [], input.notes ?? []),
    repeats,
    gaps,
    who: input.who,
    made: input.made,
    client: input.client,
  });
}
