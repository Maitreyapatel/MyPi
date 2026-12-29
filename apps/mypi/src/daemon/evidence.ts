import {
  openChecks,
  remoteOf,
  repositoryOf,
  resolveProject,
  sessionChecks,
  setChecks,
  setSnapshot,
  type Db,
  type Row,
  type SessionCheck,
} from '@mypi/memory';
import {
  buildSessionEvidence,
  checksIn,
  codeNow,
  detectGoals,
  personName,
  readRelied,
  repoRoot,
  type CodeNow,
  type Detected,
} from '@mypi/research';
import { errorMessage, localProjectId, type EvidenceV1, type RepoGoals } from '@mypi/shared';
import { teamHas } from '@mypi/team';
import { VERSION } from '../version.js';

/**
 * Evidence on this computer (0.33, STEP1 E5): what a plain session's checks saw, and the record
 * built from them.
 *
 * The session index (`packages/memory/src/session-checks.ts`) writes a row for each command as
 * it reads the session's file. It cannot ask git: that takes time, and the index pass is one
 * transaction. So after a pass the snapshot step here looks at each command whose result just
 * arrived. It reads the command with the repository's own commands when no well-known runner
 * explained it, and for a check it keeps the code as it is at that moment: the branch, the
 * commit, and every changed file with its content's id.
 */

/** How long what a folder is, and which commands are its own, stays known. */
const FOLDER_MS = 5 * 60_000;
/**
 * A result older than this when MyPi first sees it gets no snapshot. The step runs seconds
 * after a check ends; a result from an hour ago (the daemon was off, or old sessions are being
 * read for the first time) ran on code that may be gone, and the code of now is not it.
 */
export const SNAPSHOT_FRESH_MS = 10 * 60_000;

interface Folder {
  at: number;
  /** It is inside a git repository. */
  repo: boolean;
  /** That repository's root: where a check may run and still check its code (0.33). */
  root: string | null;
  /** The repository's own checks (`detectGoals`); null when they could not be read. */
  goals: Detected | null;
}
const folders = new Map<string, Folder>();
/** Forget what is known of every folder (for tests). */
export const forgetFolders = () => folders.clear();

export interface SnapshotDeps {
  log?: (line: string) => void;
  now?: () => number;
  /** In place of `detectGoals` and `codeNow`. */
  detect?: (cwd: string) => Promise<Detected | null>;
  code?: (cwd: string) => Promise<CodeNow | null>;
}
/** A check the step finished with: whose it is and where. */
export interface RecordedCheck {
  id: number;
  session: string;
  cwd: string | null;
  /** The branch it ran on: as git said it then, else as the session's file says. */
  branch: string | null;
  /** The code it saw was kept. False: no repository, or the result was old when it was seen. */
  seen: boolean;
}

/** What a folder is: asked of git and of the repository's files once in a while, not for each row. */
async function folderOf(cwd: string, deps: SnapshotDeps): Promise<Folder> {
  const now = (deps.now ?? Date.now)();
  const known = folders.get(cwd);
  if (known && now - known.at < FOLDER_MS) return known;
  const root = await repoRoot(cwd).catch(() => null);
  const repo = root !== null;
  // Never for a folder that is no repository: its commands are judged by the well-known runners.
  const goals = repo ? await (deps.detect ?? detectGoals)(cwd).catch(() => null) : null;
  const folder = { at: now, repo, root, goals };
  if (folders.size >= 64) folders.clear();
  folders.set(cwd, folder);
  return folder;
}

/** The repository's own checks, with the commands of goals of its board. */
function withBoard(goals: Detected | null, cwd: string): RepoGoals | null {
  const board = boardCommands(cwd);
  return board.length ? { test: null, candidates: [], ...goals, board } : goals;
}

async function pass(db: Db, deps: SnapshotDeps): Promise<RecordedCheck[]> {
  const recorded: RecordedCheck[] = [];
  const log = deps.log ?? (() => undefined);
  let rows: SessionCheck[];
  try {
    // Nothing waiting is the usual answer, and it costs one small read: no git call.
    rows = openChecks(db);
  } catch (error) {
    log(`evidence: the session checks could not be read: ${errorMessage(error)}`);
    return recorded;
  }
  const now = deps.now ?? Date.now;
  // Checks that ended together saw the same code: one look for each folder in a pass.
  const looks = new Map<string, Promise<CodeNow | null>>();
  const look = (cwd: string) => {
    const known = looks.get(cwd);
    if (known) return known;
    const next = (deps.code ?? codeNow)(cwd);
    looks.set(cwd, next);
    return next;
  };
  for (const row of rows) {
    try {
      const folder = row.cwd ? await folderOf(row.cwd, deps) : null;
      // No well-known runner explained it: is it one of the repository's own checks?
      const checks =
        row.checkKind === null
          ? setChecks(
              db,
              row,
              folder?.repo
                ? checksIn(row.cmd ?? '', withBoard(folder.goals, row.cwd!), {
                    cwd: row.cwd,
                    // Found from the folder up, as it is written: git's own is its real path.
                    root: repositoryOf(row.cwd) ?? folder.root,
                  })
                : [],
            )
          : [row];
      for (const check of checks) {
        if (check.files !== null) continue;
        const fresh = now() - check.at <= SNAPSHOT_FRESH_MS;
        const code = folder?.repo && fresh && check.cwd ? await look(check.cwd) : null;
        setSnapshot(db, check.id, code);
        recorded.push({
          id: check.id,
          session: check.session,
          cwd: check.cwd,
          branch: code ? code.branch : check.branch,
          seen: code !== null,
        });
      }
    } catch (error) {
      log(`evidence: no snapshot for a check of session ${row.session}: ${errorMessage(error)}`);
      // Closed, so the same failure is not met again every few seconds.
      try {
        setSnapshot(db, row.id, null);
      } catch {
        // The memory itself is failing: the next pass will say so.
      }
    }
  }
  return recorded;
}

/** Commands that decide about goals on a team's board (0.36), for a folder: each counts as a check there. */
let boardCommands: (cwd: string) => readonly string[] = () => [];
export const knowCommands = (of: typeof boardCommands) => void (boardCommands = of);

let last: Promise<unknown> = Promise.resolve();
const heard = new Set<(checks: RecordedCheck[]) => void>();
/**
 * Hear of the checks each snapshot pass records (0.33: after "always", a recorded check schedules
 * a refresh of that work's evidence). Gives back a function that stops it.
 */
export function onRecordedChecks(listener: (checks: RecordedCheck[]) => void): () => void {
  heard.add(listener);
  return () => void heard.delete(listener);
}
function tell(checks: RecordedCheck[]) {
  if (checks.length)
    for (const listener of heard)
      try {
        listener(checks);
      } catch {
        // A listener's failure is its own: the step goes on.
      }
  return checks;
}
/**
 * The snapshot step: for each command whose result is known and that was not looked at yet,
 * say whether it is a check, and keep the code a check saw. One pass at a time. It never
 * throws: what fails is logged, and that row is not asked about again.
 *
 * Run after an index pass (the jobs loop does, every few seconds), and before evidence is built
 * for a session, so a check that ended a moment ago is in it.
 */
export function snapshotChecks(db: Db, deps: SnapshotDeps = {}): Promise<RecordedCheck[]> {
  const next = last
    .then(() => pass(db, deps))
    .then(tell)
    .catch(() => [] as RecordedCheck[]);
  last = next;
  return next;
}

/**
 * The evidence of one plain session, built now from what memory holds: its rows, the notes its
 * recalls say it relied on, and the repository's own checks. It reads only, and it is not
 * stored. A session with no check, or one MyPi never read (its agent is not learned from, or
 * the id is unknown), gives a record with no checks.
 *
 * Run `snapshotChecks` first when a check may have ended a moment ago.
 */
export async function sessionEvidence(
  d: { memory: { db: Db } },
  sessionId: string,
  deps: Pick<SnapshotDeps, 'detect' | 'now'> = {},
): Promise<EvidenceV1> {
  const { db } = d.memory;
  const session = db.prepare('SELECT cwd, agent FROM sessions WHERE id = ?').get(sessionId) as
    | Row
    | undefined;
  const rows = sessionChecks(db, sessionId);
  // Where the session started; else where its newest command ran.
  const cwd =
    (typeof session?.cwd === 'string' && session.cwd) || rows.findLast((r) => r.cwd)?.cwd || null;
  const folder = cwd ? await folderOf(cwd, deps) : null;
  const repo = cwd && folder?.repo ? remoteOf(cwd) : null;
  // Its card goes to the team that has this repository, so that team's notes are the ones it names.
  const project = repo ? resolveProject(db, localProjectId(repo)) : null;
  return buildSessionEvidence({
    session: sessionId,
    rows,
    relied: readRelied(db, sessionId, teamHas(db, project)),
    detected: folder?.goals ?? null,
    repo,
    who: {
      person: personName(db),
      agent: typeof session?.agent === 'string' ? session.agent : null,
      model: null,
    },
    client: VERSION,
    made: (deps.now ?? Date.now)(),
  });
}
