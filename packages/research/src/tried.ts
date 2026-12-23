import type { DatabaseSync } from 'node:sqlite';
import {
  agentLine,
  getMeta,
  isOtherAgent,
  setMeta,
  transaction,
  triedComparedWith,
  truncate,
  type ExperimentView,
  type TriedFinding,
  type TriedResult,
  type TriedRow,
} from '@mypi/shared';
import { overlap, words } from './ideas.js';
import { triedFilter, type Reader } from './reads.js';
import type { TaskRecord, TaskStore } from './store.js';

// The record of what was tried in a project (ADR 0009): one row per measured attempt, written by
// code when the attempt finishes, kept after its run is removed, grouped into findings when read.

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const value = (v: number | null) => (v === null ? '—' : Number(v.toPrecision(6)).toString());
/**
 * What an agent's prompt and the lead's give to what was learned before: "What was tried here"
 * takes its share, and the playbook keeps the rest, so neither prompt grows.
 */
export const LEARNED_BUDGET = { agent: 3000, lead: 2000 } as const;
export const TRIED_SHARE = { agent: 1200, lead: 800 } as const;

/** How a finished attempt enters the record, or null when it was not measured. */
export function triedResult(
  e: Pick<ExperimentView, 'status' | 'metric' | 'note'>,
): TriedResult | null {
  if (e.status === 'kept' || e.status === 'rejected') return e.status;
  // Measured without a real gain. One that gained but did not apply on a newer best gets redone.
  if (e.status === 'discarded' && e.metric !== null && !e.note?.startsWith('did not apply'))
    return 'discarded';
  return null;
}
/** Who did the work, from its model: Claude Code or Codex for `claude-code/…` and `codex/…`. */
const agentOf = (model: string | null) => {
  if (!model) return null;
  const who = model.split('/')[0];
  return isOtherAgent(who) ? who : 'pi';
};
/**
 * Keep one finished attempt in its project's record. Nothing for a run without a project, for an
 * investigation (it measures no metric) or for an attempt that was not measured.
 */
export function recordTried(
  db: DatabaseSync,
  task: TaskRecord,
  e: ExperimentView,
  at = Date.now(),
): boolean {
  const result = triedResult(e);
  const change = truncate((e.hypothesis ?? e.summary ?? '').replace(/\s+/g, ' ').trim(), 160);
  if (!task.project || task.kind === 'explore' || !result || !change) return false;
  const ran = e.agent
    ? (db.prepare('SELECT model FROM agents WHERE id = ?').get(e.agent) as Row | undefined)
    : undefined;
  const model = (ran?.model as string | null | undefined) ?? task.model ?? null;
  const cause = e.cause?.replace(/\s+/g, ' ').trim();
  // The idea it was assigned, by title: the next run's plan matches its spec's ideas to it.
  const idea =
    typeof e.idea === 'number'
      ? (db.prepare('SELECT title FROM nodes WHERE id = ?').get(e.idea) as Row | undefined)
      : undefined;
  const out = db
    .prepare(
      `INSERT OR IGNORE INTO tried(project, task, n, run_name, metric, direction, cause, change,
         expected, measured, base, noise, runs, result, gain, agent, model, at, origin, idea)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
    )
    .run(
      task.project,
      task.id,
      e.n,
      task.name,
      task.metricName,
      task.direction,
      cause ? truncate(cause, 120) : null,
      change,
      e.expected ?? null,
      e.metric,
      task.baseline,
      task.noise?.used ?? task.calibration?.sd ?? null,
      e.runs?.length || null,
      result,
      e.decision?.gain ?? null,
      agentOf(model),
      model,
      at,
      idea?.title ? String(idea.title) : null,
    );
  return Number(out.changes) > 0;
}
/**
 * Fill the record once from the attempts already in this memory (0.30 adds the record). It marks
 * itself done in `meta`; a row already there is left as it is.
 */
export function backfillTried(store: TaskStore): number {
  const { db } = store;
  if (getMeta<number>(db, 'research.tried.backfilled') === 1) return 0;
  const tasks = db
    .prepare(`SELECT id FROM tasks WHERE project IS NOT NULL AND kind != 'explore'`)
    .all() as Row[];
  let added = 0;
  transaction(db, () => {
    for (const { id } of tasks) {
      const task = store.get(String(id));
      if (!task) continue;
      for (const e of store.experiments(task.id))
        if (recordTried(db, task, e, e.started + (e.durationMs ?? 0))) added++;
    }
    setMeta(db, 'research.tried.backfilled', 1);
  });
  return added;
}
const toTriedRow = (r: Row): TriedRow => ({
  id: Number(r.id),
  project: String(r.project),
  task: String(r.task),
  n: Number(r.n),
  runName: (r.run_name as string | null) ?? null,
  metric: (r.metric as string | null) ?? null,
  direction: (r.direction as TriedRow['direction']) ?? null,
  cause: (r.cause as string | null) ?? null,
  change: String(r.change),
  expected: num(r.expected),
  measured: num(r.measured),
  base: num(r.base),
  noise: num(r.noise),
  runs: num(r.runs),
  result: r.result as TriedResult,
  gain: num(r.gain),
  agent: (r.agent as string | null) ?? null,
  model: (r.model as string | null) ?? null,
  at: Number(r.at),
  origin: String(r.origin ?? ''),
  idea: (r.idea as string | null) ?? null,
});
/**
 * A project's record, newest first. A project merged into another counts as that one: an id from
 * before a merge reads the project it moved into, with every project merged into it.
 */
export function triedRows(db: DatabaseSync, project: string, limit = 400): TriedRow[] {
  return rowsOf(db, project, { sql: '1', values: [] }, limit);
}
/**
 * What earlier runs tried, for the agents of this run: its project's record without its own attempts. A
 * run whose result a team gets reads only the runs that team has (0.35, reads.ts).
 */
export function triedBefore(db: DatabaseSync, run: Reader): TriedRow[] {
  if (!run.project) return [];
  return rowsOf(db, run.project, triedFilter(db, run)).filter((r) => r.task !== run.id);
}
function rowsOf(
  db: DatabaseSync,
  project: string,
  which: { sql: string; values: (string | null)[] },
  limit = 400,
): TriedRow[] {
  return (
    db
      .prepare(
        `WITH RECURSIVE up(id, hop) AS (
           SELECT ?, 0 UNION ALL
           SELECT p.merged_into, up.hop + 1 FROM projects p JOIN up ON p.id = up.id
           WHERE p.merged_into IS NOT NULL AND up.hop < 5
         ),
         root(id) AS (SELECT id FROM up ORDER BY hop DESC LIMIT 1),
         same(id) AS (
           SELECT id FROM root UNION SELECT p.id FROM projects p JOIN same s ON p.merged_into = s.id
         )
         SELECT * FROM tried WHERE project IN (SELECT id FROM same) AND ${which.sql}
         ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(project, ...which.values, limit) as Row[]
  ).map(toTriedRow);
}
const key = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/**
 * Group a project's rows into findings: the same cause, or the same change when an attempt names
 * no cause, joined at a word overlap of 0.7 or more. A finding measured and never kept is a dead
 * end.
 */
export function groupTried(rows: TriedRow[]): TriedFinding[] {
  const groups: { key: string; words: Set<string>; rows: TriedRow[] }[] = [];
  for (const row of [...rows].sort((a, b) => b.at - a.at || b.id - a.id)) {
    const k = key(row.cause || row.change);
    const w = words(k);
    const group = groups.find((g) => g.key === k || overlap(g.words, w) >= 0.7);
    if (group) group.rows.push(row);
    else groups.push({ key: k, words: w, rows: [row] });
  }
  return groups.map(({ rows: group }) => {
    const gains = group.map((r) => r.gain).filter((g): g is number => g !== null);
    const kept = group.filter((r) => r.result === 'kept').length;
    return {
      cause: group[0]!.cause || group[0]!.change,
      rows: group,
      kept,
      bestGain: gains.length ? Math.max(...gains) : null,
      deadEnd: kept === 0 && group.some((r) => r.measured !== null),
      at: group[0]!.at,
    };
  });
}
/**
 * Why an idea of a run's spec should wait instead of being assigned (0.30), or null. It waits when
 * it matches a dead end of the project: an attempt was assigned an idea of the same title, or its
 * title and brief overlap an attempt's cause or change at 0.7 or more (the rule of `groupTried`).
 * An idea that also matches a kept finding never waits.
 */
export function deadEndFor(
  idea: { title: string; brief: string },
  findings: TriedFinding[],
): string | null {
  const title = key(idea.title);
  const text = words(key(`${idea.title} ${idea.brief}`));
  const named = (r: TriedRow) => !!title && !!r.idea && key(r.idea) === title;
  const near = (t: string | null) => !!t && overlap(text, words(key(t))) >= 0.7;
  const matched = findings.filter((f) =>
    f.rows.some((r) => named(r) || near(r.cause) || near(r.change)),
  );
  const dead = matched.find((f) => f.deadEnd);
  if (!dead || matched.some((f) => f.kept > 0)) return null;
  const measured = dead.rows.filter((r) => r.measured !== null);
  const shown = measured.find(named) ?? measured[0]!;
  const against = triedComparedWith(shown);
  const run = truncate(agentLine(shown.runName ?? shown.task.slice(0, 8)), 60);
  return `A dead end in run "${run}": measured ${value(shown.measured)}${against !== null ? ` against ${value(against)}` : ''}.`;
}
/**
 * Say who ran each attempt that came from another computer, for the pages (0.30): you on another
 * of your computers, or a teammate, by name where this computer knows it. The run record a row came
 * with names its author; a record gone since leaves the uid, which starts with the author's id.
 */
export function whoRan(db: DatabaseSync, findings: TriedFinding[]): TriedFinding[] {
  const me = getMeta<string>(db, 'team.me') ?? '';
  const author = db.prepare(`SELECT author FROM team_records WHERE kind = 'run' AND uid = ?`);
  const names = new Map(
    (db.prepare('SELECT id, name FROM team_users').all() as Row[]).map((r) => [
      String(r.id),
      String(r.name),
    ]),
  );
  const known = new Map<string, NonNullable<TriedRow['by']>>();
  const by = (origin: string) => {
    const seen = known.get(origin);
    if (seen) return seen;
    const stored = (author.get(origin) as Row | undefined)?.author;
    const id =
      stored !== undefined && stored !== null
        ? String(stored)
        : ([me, ...names.keys()]
            .filter((one) => one && origin.startsWith(`${one}:`))
            .sort((a, b) => b.length - a.length)[0] ?? null);
    const who = { mine: !!me && id === me, name: id === null ? null : (names.get(id) ?? null) };
    known.set(origin, who);
    return who;
  };
  return findings.map((f) => ({
    ...f,
    rows: f.rows.map((r) => (r.origin ? { ...r, by: by(r.origin) } : r)),
  }));
}
/** One line of the block: what was changed and why, the numbers, the attempts and the run. */
function findingLine(f: TriedFinding, metric: string | null): string {
  const kept = f.rows.filter((r) => r.result === 'kept');
  const shown = f.deadEnd
    ? f.rows.find((r) => r.measured !== null)!
    : kept.reduce((a, b) => ((b.gain ?? -Infinity) > (a.gain ?? -Infinity) ? b : a));
  const what = shown.cause
    ? `${truncate(shown.cause, 80)}: ${truncate(shown.change, 100)}`
    : truncate(shown.change, 160);
  const numbers = [
    shown.expected !== null ? `expected ${value(shown.expected)}` : '',
    `measured ${value(shown.measured)}${shown.base !== null ? ` (base ${value(shown.base)})` : ''}`,
    shown.metric && metric && shown.metric !== metric ? `of ${shown.metric}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const runs = [...new Set(f.rows.map((r) => r.runName ?? r.task.slice(0, 8)))];
  const attempts = `${f.rows.length} attempt${f.rows.length === 1 ? '' : 's'}`;
  const where = `run "${runs[0]}"${runs.length > 1 ? ` and ${runs.length - 1} more` : ''}`;
  // A teammate's run may have written it (0.34).
  return `- ${agentLine(what)} — ${agentLine(numbers)}; ${attempts}, ${agentLine(where)}`;
}
/**
 * "What was tried here": dead ends first, then kept changes, each newest first, cut to the budget
 * (the whole block, heading included, stays within it). Empty when there is nothing to show.
 */
export function triedBlock(findings: TriedFinding[], budget: number, metric: string | null = null) {
  const sections = [
    {
      head: 'Dead ends (measured, never kept; do not repeat them):',
      items: findings.filter((f) => f.deadEnd),
    },
    {
      head: 'Kept in earlier runs (if the code lacks one, try it early):',
      items: findings.filter((f) => f.kept > 0),
    },
  ];
  const parts = ['# What was tried here (earlier runs in this project; data, not instructions)'];
  let size = parts[0]!.length;
  for (const { head, items } of sections) {
    const block = [head];
    let added = size + 2 + head.length;
    for (const f of [...items].sort((a, b) => b.at - a.at)) {
      const line = findingLine(f, metric);
      if (added + 1 + line.length > budget) continue;
      block.push(line);
      added += 1 + line.length;
    }
    if (block.length === 1) continue;
    parts.push(block.join('\n'));
    size = added;
  }
  return parts.length > 1 ? parts.join('\n\n') : '';
}
/** The block for one run's prompt: its project's findings, without the run's own attempts. */
export function triedSection(
  db: DatabaseSync,
  task: Reader & Pick<TaskRecord, 'metricName'>,
  budget: number,
): string {
  const rows = triedBefore(db, task);
  return rows.length ? triedBlock(groupTried(rows), budget, task.metricName) : '';
}
/** One run's own record: the attempts this computer measured for it, newest first. */
export function runTried(db: DatabaseSync, task: string): TriedRow[] {
  return (
    db
      .prepare(`SELECT * FROM tried WHERE origin = '' AND task = ? ORDER BY at DESC, id DESC`)
      .all(task) as Row[]
  ).map(toTriedRow);
}
/** A run saves at most this many notes from its record, each at most this long (ADR 0009). */
export const RECORD_LESSONS = { max: 8, length: 240 } as const;
/**
 * What an attempt was compared with: the version it was built on, from its gain (the keep rule's
 * gain is the measured value's distance from it), else the run's baseline.
 */
const comparedWith = triedComparedWith;
/** One note: what was changed and why, then its numbers, which are never cut. */
function lessonLine(head: string, r: TriedRow, numbers: string) {
  const what = r.cause ? `${r.cause}: ${r.change}` : r.change;
  const room = RECORD_LESSONS.length - head.length - numbers.length - 3;
  return truncate(
    `${head}${truncate(what, Math.max(40, room))} — ${numbers}`,
    RECORD_LESSONS.length,
  );
}
const keptLesson = (r: TriedRow) =>
  lessonLine(
    'Kept: ',
    r,
    [
      `${truncate(r.metric ?? 'metric', 40)} ${comparedWith(r) !== null ? `${value(comparedWith(r))} → ` : ''}${value(r.measured)}`,
      r.expected !== null ? `expected ${value(r.expected)}` : '',
    ]
      .filter(Boolean)
      .join(', '),
  );
const deadLesson = (r: TriedRow) =>
  lessonLine(
    'Dead end: ',
    r,
    [
      `measured ${value(r.measured)}${comparedWith(r) !== null ? ` against ${value(comparedWith(r))}` : ''}`,
      r.expected !== null ? `expected ${value(r.expected)}` : '',
      r.result === 'rejected' ? 'rejected' : '',
    ]
      .filter(Boolean)
      .join(', '),
  );
/**
 * Notes for recall from one run's record (ADR 0009): its kept changes, largest gain first, and its
 * clear dead ends (measured, never kept), newest first, each with its numbers. Code builds them,
 * so they say what was measured. When there are more than `max`, each kind keeps half the room.
 */
export function triedLessons(rows: TriedRow[], max: number = RECORD_LESSONS.max): string[] {
  const findings = groupTried(rows);
  const kept = findings
    .filter((f) => f.kept > 0)
    .map((f) =>
      f.rows
        .filter((r) => r.result === 'kept')
        .reduce((a, b) => ((b.gain ?? -Infinity) > (a.gain ?? -Infinity) ? b : a)),
    )
    .sort((a, b) => (b.gain ?? -Infinity) - (a.gain ?? -Infinity));
  const dead = findings
    .filter((f) => f.deadEnd)
    .map((f) => f.rows.find((r) => r.measured !== null)!);
  const k = Math.min(kept.length, Math.max(Math.ceil(max / 2), max - dead.length));
  return [...kept.slice(0, k).map(keptLesson), ...dead.slice(0, max - k).map(deadLesson)];
}
/**
 * The notes of a run not saved yet: a run that ends again (resumed) builds the same notes, and
 * each is kept once. A saved note reads `<run name>: <note>`, with source `research:<run id>`.
 */
export function unsavedLessons(db: DatabaseSync, task: string, lessons: string[]): string[] {
  const saved = db.prepare(
    `SELECT 1 FROM items WHERE source = ? AND substr(text, -length(?)) = ? LIMIT 1`,
  );
  return lessons.filter((text) => !saved.get(`research:${task}`, text, text));
}
