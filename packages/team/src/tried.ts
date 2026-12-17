import type { Db, Row } from '@mypi/memory';
import { LIMITS } from '@mypi/shared';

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
      `SELECT n, cause, change, expected, measured, base, result, gain, agent, model, at FROM tried
       WHERE origin = '' AND task = ? ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(task, LIMITS.tried) as Row[];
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
    }))
    .filter((r) => r.change);
}

/** Said at the end of a report cut to fit. */
const CUT = "\n\n… (Cut to fit. The whole report is on its author's computer.)";
/**
 * Fit a run record under `max` characters of JSON. First its measured attempts go, discarded and
 * rejected ones before kept ones, oldest first; then the report's end. A record under `max` is
 * returned as it is. Before 0.30 a record over the server's limit was refused whole.
 */
export function fitRun<T extends { report: string; tried?: SentTried[] }>(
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
  return out;
}
