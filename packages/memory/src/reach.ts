import { UserError } from '@mypi/shared';
import type { Db, Row } from './db.js';

/**
 * Where a note reached an agent (0.34, STEP2 R7, R9): at an edit, with a prompt, or in a research
 * run's lane. A note is given once a session, so each session counts once for each note.
 */
export const REACH_WAYS = ['edit', 'prompt', 'lane'] as const;
export type ReachWay = (typeof REACH_WAYS)[number];
const isWay = (value: unknown): value is ReachWay =>
  (REACH_WAYS as readonly unknown[]).includes(value);

/**
 * Keep a path an agent's edit hook reported for a session: relative to the repository's top folder
 * when the edit is inside one, else as given. The same path again moves its time on.
 */
export function recordEdit(db: Db, session: string, path: string, at = Date.now()) {
  db.prepare(
    `INSERT INTO session_edits(session, path, at) VALUES (?, ?, ?)
     ON CONFLICT(session, path) DO UPDATE SET at = max(at, excluded.at)`,
  ).run(session, path, at);
}
/** The paths a session edited, the latest first; with `until`, those edited by then (replays). */
export function sessionEdits(db: Db, session: string, limit = 200, until?: number): string[] {
  return (
    db
      .prepare(
        `SELECT path FROM session_edits WHERE session = ? AND at <= ?
         ORDER BY at DESC, path LIMIT ?`,
      )
      .all(session, until ?? Number.MAX_SAFE_INTEGER, limit) as Row[]
  ).map((row) => String(row.path));
}
/**
 * Note that the agent of a session forgot what it was shown: after compaction or /clear. What it
 * was given before then may be given again. Its reach rows stay: it was reached once.
 */
export function resetSession(db: Db, session: string, at = Date.now()) {
  db.prepare(
    `INSERT INTO session_resets(session, at) VALUES (?, ?)
     ON CONFLICT(session) DO UPDATE SET at = max(at, excluded.at)`,
  ).run(session, at);
}
/** When the agent of a session last forgot what it was shown, or null. */
export function lastReset(db: Db, session: string): number | null {
  const row = db.prepare('SELECT at FROM session_resets WHERE session = ?').get(session) as
    | Row
    | undefined;
  return row ? Number(row.at) : null;
}
/**
 * Note that a note was given to an agent in a session. True when the agent did not have it: the
 * first time in that session, or again after it forgot (`resetSession`). False when it has it
 * already. One row a session and note: it keeps the first time and way, and the latest time.
 */
export function reachNote(
  db: Db,
  session: string,
  item: number,
  way: ReachWay,
  at = Date.now(),
): boolean {
  if (!isWay(way)) throw new UserError(`"${String(way)}" is not a way a note reaches an agent.`);
  const first = db
    .prepare(
      `INSERT INTO note_reach(session, item, at, how, given) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session, item) DO NOTHING`,
    )
    .run(session, item, at, way, at);
  if (Number(first.changes) === 1) return true;
  const again = db
    .prepare(
      `UPDATE note_reach SET given = ? WHERE session = ? AND item = ?
       AND given < (SELECT at FROM session_resets WHERE session = ?)`,
    )
    .run(at, session, item, session);
  return Number(again.changes) === 1;
}
/**
 * The notes the agent of a session has: given there, and not forgotten since (`resetSession`). A
 * note given in the same millisecond as the reset counts as given after it. With `until`, those
 * given by then (replays); a reset after then is not counted.
 */
export function reachedIn(db: Db, session: string, until?: number): Set<number> {
  const by = until ?? Number.MAX_SAFE_INTEGER;
  return new Set(
    (
      db
        .prepare(
          `SELECT r.item FROM note_reach r LEFT JOIN session_resets s ON s.session = r.session
           WHERE r.session = ? AND r.at <= ? AND (s.at IS NULL OR s.at > ? OR r.given >= s.at)`,
        )
        .all(session, by, by) as Row[]
    ).map((row) => Number(row.item)),
  );
}
/** How many sessions each of these notes reached (its "reached" count); none is left out. */
export function reachCounts(db: Db, items: number[]): Map<number, number> {
  const counts = new Map(items.map((item) => [item, 0]));
  const statement = db.prepare('SELECT count(*) AS n FROM note_reach WHERE item = ?');
  for (const item of counts.keys())
    counts.set(item, Number((statement.get(item) as Row | undefined)?.n ?? 0));
  return counts;
}
