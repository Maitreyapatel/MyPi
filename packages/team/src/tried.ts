import type { Db, Row } from '@mypi/memory';
import { LIMITS, type TeamRecord } from '@mypi/shared';

// A run record carries the run's measured attempts (0.30, feature `run-tried`, ADR 0009), so the
// next runs of teammates and of its author's other computers start from them.

/** What a run record may weigh when it leaves: a server refuses one over 64,000 characters of JSON. */
export const RUN_SIZE = 60_000;
/** One measured attempt, as a run record carries it. */
export interface SentTried {
  n: number;
  cause: string | null;
  change: string;
  expected: number | null;
  measured: number | null;
  base: number | null;
  result: string;
  gain: number | null;
  agent: string | null;
  model: string | null;
  at: number;
  /** The title of the idea the attempt was assigned (0.30); left out when it had none. */
  idea?: string;
}
const round = (v: unknown) =>
  v === null || v === undefined || !Number.isFinite(Number(v))
    ? null
    : Number(Number(v).toPrecision(6));

/**
 * The newest 40 attempts this computer measured for one run, for its record. `clean` makes text
 * fit for others (secrets and home folders out); an attempt whose change is then empty stays home.
 */
export function ownTried(
  db: Db,
  task: string,
  clean: (text: string, max: number) => string,
): SentTried[] {
  const rows = db
    .prepare(
      `SELECT n, cause, change, expected, measured, base, result, gain, agent, model, at, idea
       FROM tried WHERE origin = '' AND task = ? ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(task, LIMITS.tried) as Row[];
  const idea = (text: string) => (text ? { idea: text } : {});
  return rows
    .map((r) => ({
      n: Number(r.n),
      cause: r.cause ? clean(String(r.cause), 120) || null : null,
      change: clean(String(r.change ?? ''), 160),
      expected: round(r.expected),
      measured: round(r.measured),
      base: round(r.base),
      result: String(r.result),
      gain: round(r.gain),
      agent: r.agent ? String(r.agent).slice(0, 40) : null,
      model: r.model ? String(r.model).slice(0, 120) : null,
      at: Number(r.at),
      ...(r.idea ? idea(clean(String(r.idea), 120)) : {}),
    }))
    .filter((r) => r.change);
}

/** Said at the end of a report cut to fit. */
const CUT = "\n\n… (Cut to fit. The whole report is on its author's computer.)";
/**
 * Fit a run record under `max` characters of JSON. First its measured attempts go, discarded and
 * rejected ones before kept ones, oldest first; then the report's end; then its evidence. A record under `max` is
 * returned as it is. Before 0.30 a record over the server's limit was refused whole.
 */
export function fitRun<T extends { report: string; tried?: SentTried[]; evidence?: unknown }>(
  record: T,
  max = RUN_SIZE,
): T {
  const size = (r: T) => JSON.stringify(r).length;
  let over = size(record) - max;
  if (over <= 0) return record;
  const out: T = { ...record };
  if (out.tried?.length) {
    // Rows are newest first: the oldest one not kept goes first, then the oldest kept one.
    const rows = [...out.tried];
    while (over > 0 && rows.length) {
      let i = rows.length - 1;
      while (i > 0 && rows[i]!.result === 'kept') i--;
      if (rows[i]!.result === 'kept') i = rows.length - 1;
      over -= JSON.stringify(rows[i]).length + (rows.length > 1 ? 1 : 0);
      rows.splice(i, 1);
    }
    if (rows.length) out.tried = rows;
    else delete out.tried;
    over = size(out) - max;
  }
  // Text weighs more in JSON than its length (quotes, line breaks): find the longest start of the
  // report that leaves room for the rest.
  const json = (text: string) => JSON.stringify(text).length - 2;
  while (over > 0 && out.report) {
    const room = json(out.report) - over - json(CUT);
    let [low, high] = [0, out.report.length];
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (json(out.report.slice(0, mid)) <= room) low = mid;
      else high = mid - 1;
    }
    // Never split a character in two.
    if (low && /[\uD800-\uDBFF]/.test(out.report[low - 1]!)) low--;
    out.report = low ? `${out.report.slice(0, low).trimEnd()}${CUT}` : '';
    over = size(out) - max;
  }
  // Last, its evidence (0.33): a record without it reads as before.
  if (over > 0 && out.evidence !== undefined) delete out.evidence;
  return out;
}

/** A run's id on the computer that ran it, from its record's uid (`<author>:<run id>`). */
export const runOf = (r: Pick<TeamRecord, 'uid' | 'author'>) =>
  r.uid.startsWith(`${r.author}:`)
    ? r.uid.slice(r.author.length + 1)
    : r.uid.slice(r.uid.indexOf(':') + 1);
/**
 * Whether a run ran on this computer: it is in `tasks`, or its attempts are in the record as this
 * computer's own (it was removed since).
 */
export function ranHere(db: Db, task: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM tasks WHERE id = ? UNION ALL SELECT 1 FROM tried WHERE origin = '' AND task = ?
       LIMIT 1`,
    )
    .get(task, task);
}
const RESULTS = new Set(['kept', 'discarded', 'rejected']);
const value = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const words = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;
/**
 * Keep what another computer's run tried (a teammate's, or yours on another computer) in this
 * computer's record, from the run's record: `origin` is the record's uid, the project is this
 * computer's for the record's project. A row already here stays as it is. The runs of this
 * computer are skipped (their rows are here already), and a deleted record leaves its rows.
 * Returns how many rows were added.
 */
export function receiveTried(db: Db, r: TeamRecord): number {
  const rows = r.data.tried;
  if (r.kind !== 'run' || r.deleted || !Array.isArray(rows) || !rows.length) return 0;
  const team = db.prepare('SELECT project FROM team_projects WHERE id = ?').get(r.project) as
    | Row
    | undefined;
  const project = team ? String(team.project) : '';
  const task = runOf(r);
  if (!project || project === 'me:' || !task || ranHere(db, task)) return 0;
  // A record pulled again (a later version, a restored server) brings mostly rows already here.
  const here = new Set(
    (db.prepare('SELECT n FROM tried WHERE origin = ? AND task = ?').all(r.uid, task) as Row[]).map(
      (x) => Number(x.n),
    ),
  );
  const fresh = (rows.slice(0, LIMITS.tried) as Record<string, unknown>[]).filter(
    (row) => !here.has(Number(row?.n)),
  );
  if (!fresh.length) return 0;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO tried(project, task, n, run_name, metric, direction, cause, change,
       expected, measured, base, result, gain, agent, model, at, origin, idea)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const direction = ['minimize', 'maximize'].includes(String(r.data.direction))
    ? String(r.data.direction)
    : null;
  let added = 0;
  for (const row of fresh) {
    const change = words(row?.change, 160);
    if (!change || !Number.isInteger(row.n) || !RESULTS.has(String(row.result))) continue;
    added += Number(
      insert.run(
        project,
        task,
        Number(row.n),
        words(r.data.name, 200),
        words(r.data.metric, 200),
        direction,
        words(row.cause, 120),
        change,
        value(row.expected),
        value(row.measured),
        value(row.base),
        String(row.result),
        value(row.gain),
        words(row.agent, 40),
        words(row.model, 120),
        value(row.at) ?? r.updated,
        r.uid,
        words(row.idea, 120),
      ).changes,
    );
  }
  return added;
}
