import {
  checksIn,
  EVIDENCE_CHECK_KINDS,
  EVIDENCE_LIMITS,
  hidesResult,
  printedCodes,
  readResult,
  redactLive,
  type CheckTells,
  type CommandCheck,
  type EvidenceCheckKind,
  type EvidenceFile,
} from '@mypi/shared';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { transaction, type Db, type Row } from './db.js';
import type { ParsedCall, ParsedResult } from './sources/types.js';

/**
 * What a plain session checked (0.33, STEP1 E5): a row in `session_checks` for each shell
 * command and each edit, written as the session's file is indexed. A row is written when its
 * call is seen and completed when the result arrives, which may be a later pass. Later, the
 * daemon adds to each check the code it saw (`apps/mypi/src/daemon/evidence.ts`).
 */

/** `check_kind` of a command that was read and is no check. Null: not read yet. */
export const NO_CHECK = 'none';
export type SessionCheckWhy = 'hidden' | 'refused' | 'no-result';
/** One row: a shell command, or one check of a line that holds several, or an edit. */
export interface SessionCheck {
  id: number;
  session: string;
  /** The tool call's id; the rows of one command line share it. */
  call: string | null;
  /** 0, or the check's place in its line. */
  part: number;
  /** When the call was made; when its result arrived, once it has. */
  at: number;
  kind: 'cmd' | 'edit';
  /**
   * The command line. For a check too (0.33): the whole line it ran in, so a card shows where and
   * how it ran. Only a line too long to keep gives way to the check's own words (`pnpm test`).
   */
  cmd: string | null;
  /** The kind of check, 'none' for a command that is no check, null until that is known. */
  checkKind: EvidenceCheckKind | typeof NO_CHECK | null;
  /** What the line's one exit code says of this row. */
  tells: CheckTells | null;
  /** How it ended. With `why` null too, the result has not arrived. */
  ok: boolean | null;
  why: SessionCheckWhy | null;
  /** An edit's files. */
  paths: string[];
  cwd: string | null;
  branch: string | null;
  /** The code a check saw. `files` is null until that was looked at. */
  head: string | null;
  base: string | null;
  files: EvidenceFile[] | null;
  total: number | null;
  clean: boolean | null;
}
/** The code a check saw: `git` asked when the check's result was recorded. */
export interface CheckSnapshot {
  branch: string | null;
  /** The commit checked out, and the one the branch left the default branch at. */
  head: string | null;
  base: string | null;
  /** At most 200 changed files in path order, each with its content's id; `total` counts all. */
  files: EvidenceFile[];
  total: number;
  /** Every changed file was committed in `head` exactly as the check saw it. */
  clean: boolean;
}

const KINDS: readonly string[] = [...EVIDENCE_CHECK_KINDS, NO_CHECK];
const TELLS: readonly string[] = ['both', 'pass', 'fail', 'nothing'];
const WHYS: readonly string[] = ['hidden', 'refused', 'no-result'];
const list = <T>(value: unknown, keep: (item: unknown) => item is T): T[] | null => {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(keep) : null;
  } catch {
    return null;
  }
};
const isFile = (item: unknown): item is EvidenceFile =>
  typeof item === 'object' &&
  item !== null &&
  typeof (item as EvidenceFile).path === 'string' &&
  typeof (item as EvidenceFile).id === 'string';
const text = (value: unknown) => (typeof value === 'string' ? value : null);
function toCheck(row: Row): SessionCheck {
  return {
    id: Number(row.id),
    session: String(row.session),
    call: text(row.call),
    part: Number(row.part),
    at: Number(row.at),
    kind: row.kind === 'edit' ? 'edit' : 'cmd',
    cmd: text(row.cmd),
    checkKind: KINDS.includes(String(row.check_kind))
      ? (row.check_kind as SessionCheck['checkKind'])
      : null,
    tells: TELLS.includes(String(row.tells)) ? (row.tells as CheckTells) : null,
    ok: row.ok === null || row.ok === undefined ? null : Number(row.ok) === 1,
    why: WHYS.includes(String(row.why)) ? (row.why as SessionCheckWhy) : null,
    paths: list(row.paths, (item): item is string => typeof item === 'string') ?? [],
    cwd: text(row.cwd),
    branch: text(row.branch),
    head: text(row.head),
    base: text(row.base),
    files: list(row.files, isFile),
    total: row.total === null || row.total === undefined ? null : Number(row.total),
    clean: row.clean === null || row.clean === undefined ? null : Number(row.clean) === 1,
  };
}

const MOST = EVIDENCE_LIMITS.command;
const long = (command: string) => Array.from(command).length > MOST;
/** A command as it is stored: no secret a person typed into it, and no longer than a record takes. */
function stored(command: string): string {
  const safe = Array.from(redactLive(command.trim()));
  return safe.length <= MOST ? safe.join('') : `${safe.slice(0, MOST - 1).join('')}…`;
}
/** What a check's row keeps (0.33): its whole line, or its own words when the line is too long. */
const shownOf = (check: CommandCheck) => (long(check.line) ? check.command : check.line);
const roots = new Map<string, string | null>();
/**
 * The root of the git repository a folder is in, or null: the nearest folder up the way with a
 * `.git` (0.33). A check that ran out of it (`cd /tmp && pnpm test`) says nothing of its code.
 */
export function repositoryOf(cwd: string | null): string | null {
  if (!cwd || !isAbsolute(cwd)) return null;
  const known = roots.get(cwd);
  if (known !== undefined) return known;
  let root: string | null = null;
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      root = dir;
      break;
    }
    if (dirname(dir) === dir) break;
  }
  if (roots.size >= 256) roots.clear();
  roots.set(cwd, root);
  return root;
}
/** The checks one line may hold. More is no command a person or an agent types. */
const PARTS = 12;
const PATHS = 50;

/** How a row ends, from what its call's result says. */
function ending(
  row: Row,
  result: Pick<ParsedResult, 'ok' | 'why'>,
): { ok: number | null; why: SessionCheckWhy | null } {
  // Never ran, or was stopped: neither a pass nor a failure.
  if (result.why === 'refused') return { ok: null, why: 'refused' };
  if (result.ok === null) return { ok: null, why: 'no-result' };
  if (row.kind === 'edit') return { ok: result.ok ? 1 : 0, why: null };
  // A success the shell would have shown for a failure too is hidden. A failure stays one.
  const tells = TELLS.includes(String(row.tells)) ? (row.tells as CheckTells) : 'both';
  const read = readResult(tells, result.ok);
  return { ok: read.ok === null ? null : read.ok ? 1 : 0, why: read.why };
}
function finish(
  db: Db,
  rows: Row[],
  result: Pick<ParsedResult, 'ok' | 'why' | 'at' | 'printed'>,
): number {
  for (const row of rows) {
    const end = ending(row, result);
    // Exit codes that the line printed itself (0.36). Only the numbers stay, and evidence does not read them.
    const codes =
      row.kind === 'cmd' && result.printed && result.why !== 'refused'
        ? printedCodes(String(row.cmd ?? ''), result.printed)
        : [];
    db.prepare(
      'UPDATE session_checks SET ok = ?, why = ?, at = max(at, ?), codes = ? WHERE id = ?',
    ).run(
      end.ok,
      end.why,
      result.at,
      codes.length ? JSON.stringify(codes) : null,
      row.id as number,
    );
  }
  return rows.length;
}
/** The rows of a call that still wait for its result. */
const waiting = (db: Db, session: string, call: string) =>
  db
    .prepare(
      `SELECT id, kind, tells, cmd FROM session_checks
       WHERE session = ? AND call = ? AND ok IS NULL AND why IS NULL`,
    )
    .all(session, call) as Row[];

/**
 * Write a row for each shell command and each edit a line starts. A command is read at once
 * with the well-known runners: each check in it gets a row of its own. Any other command waits
 * to be read with the repository's own commands. A line seen twice writes nothing new.
 */
export function recordCalls(
  db: Db,
  session: string,
  calls: ParsedCall[],
  where: { cwd: string | null; branch: string | null },
): number {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO session_checks(session, call, part, at, kind, cmd, check_kind, tells,
       paths, cwd, branch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let written = 0;
  for (const call of calls) {
    const cwd = call.cwd ?? where.cwd;
    // The session's branch is that of its own folder. A command may run in another repository (Codex names a folder with
    // each call), and the branch it is on there is not known here.
    const branch =
      cwd === where.cwd || repositoryOf(cwd) === repositoryOf(where.cwd) ? where.branch : null;
    const mine: Row[] = [];
    const add = (
      part: number,
      kind: 'cmd' | 'edit',
      cmd: string | null,
      checkKind: string | null,
      tells: CheckTells | null,
      paths: string[] | null,
    ) => {
      const done = insert.run(
        session,
        call.call,
        part,
        call.at,
        kind,
        cmd,
        checkKind,
        tells,
        paths ? JSON.stringify(paths) : null,
        cwd,
        branch,
      );
      if (Number(done.changes)) mine.push({ id: Number(done.lastInsertRowid), kind, tells, cmd });
    };
    if (call.tool === 'edit') add(0, 'edit', null, null, null, (call.paths ?? []).slice(0, PATHS));
    else {
      const command = call.command ?? '';
      const checks = checksIn(command, null, { cwd, root: repositoryOf(cwd) }).slice(0, PARTS);
      checks.forEach((check, part) =>
        add(part, 'cmd', stored(shownOf(check)), check.kind, check.tells, null),
      );
      // A command cut short cannot be read again later: it is no check anyone can name.
      if (!checks.length)
        add(
          0,
          'cmd',
          stored(command),
          long(command) ? NO_CHECK : null,
          hidesResult(command) ? 'fail' : 'both',
          null,
        );
    }
    written += mine.length;
    // The agent wrote the result in the same line (Codex, a person's own `!command` in Pi).
    if (call.ok !== undefined)
      finish(db, mine, {
        ok: call.ok,
        why: call.why ?? null,
        at: call.at,
        ...(call.printed ? { printed: call.printed } : {}),
      });
  }
  return written;
}
/** Complete the rows of each call whose result this line holds. Results of other tools match none. */
export function recordResults(db: Db, session: string, results: ParsedResult[]): number {
  let completed = 0;
  for (const result of results) completed += finish(db, waiting(db, session, result.call), result);
  return completed;
}
/** The branch of a session's newest row that names one. */
export function lastCheckBranch(db: Db, session: string): string | null {
  const row = db
    .prepare(
      `SELECT branch FROM session_checks WHERE session = ? AND branch IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
    )
    .get(session) as Row | undefined;
  return text(row?.branch);
}

/**
 * A session's rows in the order its calls were made. The checks of one line stay together,
 * also one that was found later, when the line was read with the repository's own commands.
 */
export function sessionChecks(db: Db, session: string): SessionCheck[] {
  const rows = (
    db.prepare('SELECT * FROM session_checks WHERE session = ? ORDER BY id').all(session) as Row[]
  ).map(toCheck);
  const first = new Map<string, number>();
  for (const row of rows)
    if (row.call !== null && !first.has(row.call)) first.set(row.call, row.id);
  const place = (row: SessionCheck) => (row.call === null ? row.id : first.get(row.call)!);
  return rows.sort((a, b) => place(a) - place(b) || a.part - b.part || a.id - b.id);
}
/**
 * The commands the snapshot step still has to look at, oldest first: their result is known, and
 * they are a check, or not read yet. Nothing here means nothing to do.
 */
export function openChecks(db: Db, limit = 200): SessionCheck[] {
  return (
    db
      .prepare(
        `SELECT * FROM session_checks
         WHERE kind = 'cmd' AND files IS NULL AND check_kind IS NOT 'none'
           AND (ok IS NOT NULL OR why IS NOT NULL) ORDER BY id LIMIT ?`,
      )
      .all(limit) as Row[]
  ).map(toCheck);
}
/**
 * What a command is, read with the repository's own commands: no check, or the checks it
 * holds. The row becomes its first check, and each further one gets a row of the same call.
 * Their results are read again from the line's one exit code. Returns the rows that are checks.
 */
export function setChecks(db: Db, row: SessionCheck, checks: CommandCheck[]): SessionCheck[] {
  if (!checks.length) {
    db.prepare('UPDATE session_checks SET check_kind = ? WHERE id = ?').run(NO_CHECK, row.id);
    return [];
  }
  // The exit code said pass when the row passed, or when its success was hidden.
  const passed = row.ok ?? (row.why === 'hidden' ? true : null);
  const end = (check: CommandCheck) => {
    if (passed === null) return { ok: null, why: row.why };
    const read = readResult(check.tells, passed);
    return { ok: read.ok === null ? null : read.ok ? 1 : 0, why: read.why };
  };
  // Rows of one call are told apart by their place; a call with no id keeps its first check.
  const kept = row.call === null ? checks.slice(0, 1) : checks.slice(0, PARTS);
  const write = (check: CommandCheck, part: number) => {
    const { ok, why } = end(check);
    if (part === 0)
      db.prepare(
        'UPDATE session_checks SET cmd = ?, check_kind = ?, tells = ?, ok = ?, why = ? WHERE id = ?',
      ).run(stored(shownOf(check)), check.kind, check.tells, ok, why, row.id);
    else
      db.prepare(
        `INSERT OR IGNORE INTO session_checks(session, call, part, at, kind, cmd, check_kind,
           tells, ok, why, cwd, branch) VALUES (?, ?, ?, ?, 'cmd', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.session,
        row.call,
        part,
        row.at,
        stored(shownOf(check)),
        check.kind,
        check.tells,
        ok,
        why,
        row.cwd,
        row.branch,
      );
  };
  transaction(db, () => kept.forEach(write));
  return (
    row.call === null
      ? (db.prepare('SELECT * FROM session_checks WHERE id = ?').all(row.id) as Row[])
      : (db
          .prepare('SELECT * FROM session_checks WHERE session = ? AND call = ? ORDER BY part')
          .all(row.session, row.call) as Row[])
  ).map(toCheck);
}
/** Keep the code a check saw, and the branch git named there, or none. `null`: nobody could look, and the row is not asked about again. */
export function setSnapshot(db: Db, id: number, seen: CheckSnapshot | null) {
  if (!seen) {
    db.prepare("UPDATE session_checks SET files = '[]', total = 0, clean = 0 WHERE id = ?").run(id);
    return;
  }
  db.prepare(
    `UPDATE session_checks SET branch = ?, head = ?, base = ?, files = ?,
       total = ?, clean = ? WHERE id = ?`,
  ).run(
    seen.branch,
    seen.head,
    seen.base,
    JSON.stringify(seen.files.slice(0, EVIDENCE_LIMITS.files)),
    seen.total,
    seen.clean ? 1 : 0,
    id,
  );
}
