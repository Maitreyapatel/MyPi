import type { MemoryItem, RuleUse } from '@mypi/shared';
import type { Db, Row } from './db.js';
import { reachCounts } from './reach.js';

/**
 * A team's sums for a shared note (0.34, STEP2 R9), as the server last gave them: how many times
 * it reached an agent, was cited, and was said again by a reviewer. Never a person's counts.
 */
export interface NoteUse {
  reached: number;
  cited: number;
  again: number;
  at: number;
}
/** This computer's own counts for a shared note, as it last sent them. */
export interface NoteUseSent {
  reached: number;
  cited: number;
  at: number;
}
const count = (value: unknown) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/** The team's sums for a note, by its uid, or null when the server gave none yet. */
export function noteUse(db: Db, uid: string): NoteUse | null {
  const row = db.prepare('SELECT * FROM note_use WHERE uid = ?').get(uid) as Row | undefined;
  return row
    ? {
        reached: count(row.reached),
        cited: count(row.cited),
        again: count(row.again),
        at: Number(row.at),
      }
    : null;
}
/** Keep the team's sums for a note as the server gave them; they replace the ones before. */
export function setNoteUse(db: Db, uid: string, use: Omit<NoteUse, 'at'>, at = Date.now()): void {
  db.prepare(
    `INSERT INTO note_use(uid, reached, cited, again, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET reached = excluded.reached, cited = excluded.cited,
       again = excluded.again, at = excluded.at`,
  ).run(uid, count(use.reached), count(use.cited), count(use.again), at);
}
/** This computer's counts for a note as last sent, or null when none were sent. */
export function noteUseSent(db: Db, uid: string): NoteUseSent | null {
  const row = db.prepare('SELECT * FROM note_use_sent WHERE uid = ?').get(uid) as Row | undefined;
  return row ? { reached: count(row.reached), cited: count(row.cited), at: Number(row.at) } : null;
}
/** Keep the counts just sent for a note, so the same counts are not sent again. */
export function markNoteUseSent(
  db: Db,
  uid: string,
  sent: Omit<NoteUseSent, 'at'>,
  at = Date.now(),
): void {
  db.prepare(
    `INSERT INTO note_use_sent(uid, reached, cited, at) VALUES (?, ?, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET reached = excluded.reached, cited = excluded.cited,
       at = excluded.at`,
  ).run(uid, count(sent.reached), count(sent.cited), at);
}

/** The projects whose shared conventions are team rules here: a team's projects and handbooks. */
function teamProjects(db: Db): Set<string> {
  return new Set(
    (
      db
        .prepare("SELECT project FROM team_projects WHERE personal = 0 AND remote != 'me:'")
        .all() as Row[]
    ).map((row) => String(row.project)),
  );
}
/**
 * A team rule (0.34, STEP2 R1): a convention the team shares, in one of its projects or its
 * handbook. A note kept from the team, or about you, is not one.
 */
function isTeamRule(item: MemoryItem, teams: Set<string>): boolean {
  return (
    item.kind === 'project' &&
    item.type === 'convention' &&
    !!item.uid &&
    !!item.project &&
    teams.has(item.project) &&
    !item.privateTo &&
    item.share !== 'private' &&
    item.share !== 'blocked'
  );
}
/**
 * Each team rule among these notes with its three numbers (0.34, STEP2 R9), as `use`: the team's
 * sums when its server gave some, else this computer's own counts (none: nothing to show). Other
 * notes are left as they are.
 */
export function withRuleUse<T extends MemoryItem>(db: Db, items: T[]): T[] {
  if (!items.some((item) => item.type === 'convention' && item.uid)) return items;
  const teams = teamProjects(db);
  const rules = items.filter((item) => isTeamRule(item, teams));
  if (!rules.length) return items;
  const reached = reachCounts(
    db,
    rules.map((item) => item.id),
  );
  for (const item of rules) {
    const sums = noteUse(db, item.uid!);
    const own = { reached: reached.get(item.id) ?? 0, cited: item.cited ?? 0 };
    const use: RuleUse | null = sums
      ? { reached: sums.reached, cited: sums.cited, again: sums.again, here: false }
      : own.reached || own.cited
        ? { ...own, again: null, here: true }
        : null;
    item.use = use;
  }
  return items;
}
