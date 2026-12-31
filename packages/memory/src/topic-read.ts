import { sha256 } from '@mypi/shared';
import type { Db, Row } from './db.js';
import { resolveProject } from './projects.js';

/**
 * What a topic's summary was written from (0.38): every note the topic maker was shown, and in an update also what the
 * summaries it was shown were written from. `texts` fingerprints those notes' words, so that a note changed in place counts.
 * `sum` is of the summary itself: when an older MyPi writes it again, the record no longer counts. `since` marks a summary
 * that carries words from one written before 0.38, which kept no record.
 */
export interface TopicRead {
  ids: number[];
  sum: string;
  texts: string;
  since?: number;
}
export const sumOf = (summary: string): string => sha256(summary).slice(0, 16);

/** The words of these notes, as one fingerprint. A note that is gone counts as words of its own. */
function textsOf(db: Db, ids: number[]): string {
  const texts = new Map(
    (
      db
        .prepare('SELECT id, text FROM items WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(ids)) as Row[]
    ).map((r) => [Number(r.id), String(r.text)]),
  );
  return sha256(
    [...ids]
      .sort((a, b) => a - b)
      .map((id) => `${id}\u0000${texts.get(id) ?? '\u0001'}`)
      .join('\u0000'),
  ).slice(0, 16);
}

/** A topic's record, or one marked as from before 0.38 when it has none, or when an older MyPi wrote the summary since. */
export function readOf(topic: Row): TopicRead {
  const summary = String(topic.summary ?? '');
  try {
    const read = JSON.parse(String(topic.read ?? '')) as Partial<TopicRead> | null;
    if (
      read &&
      Array.isArray(read.ids) &&
      read.sum === sumOf(summary) &&
      typeof read.texts === 'string'
    )
      return {
        ids: read.ids.map(Number).filter(Number.isInteger),
        sum: read.sum,
        texts: read.texts,
        ...(typeof read.since === 'number' ? { since: read.since } : {}),
      };
  } catch {
    // No record: the summary is older than 0.38.
  }
  return { ids: [], sum: sumOf(summary), texts: '', since: Number(topic.updated) };
}

/** The record to keep with a summary, written from these notes and, in an update, from what these topics' summaries were. */
export function readText(
  db: Db,
  summary: string,
  notes: Iterable<number>,
  shown: Row[] = [],
): string {
  const ids = new Set(notes);
  let since: number | undefined;
  for (const topic of shown) {
    const read = readOf(topic);
    for (const id of read.ids) ids.add(id);
    if (read.since !== undefined) since = Math.min(since ?? read.since, read.since);
  }
  const sorted = [...ids].sort((a, b) => a - b);
  return JSON.stringify({
    ids: sorted,
    sum: sumOf(summary),
    texts: textsOf(db, sorted),
    ...(since === undefined ? {} : { since }),
  });
}

/** A project, and those merged into it: notes may still name one of those. */
export function projectsOf(db: Db, scope: string): Set<string> {
  const merged = db.prepare('SELECT id FROM projects WHERE merged_into IS NOT NULL').all() as Row[];
  return new Set([
    scope,
    ...merged.map((r) => String(r.id)).filter((id) => resolveProject(db, id) === scope),
  ]);
}

/**
 * Whether agents may read a summary with this record: one written by 0.38 from notes that are all still there, in this
 * project, active or pinned, neither held nor hidden, with the same words. Words from before 0.38 wait for a full pass.
 */
export function readable(db: Db, read: TopicRead, mine: Set<string>): boolean {
  if (read.since !== undefined) return false;
  if (!read.ids.length) return true;
  const rows = db
    .prepare(
      'SELECT kind, project, status, held, hidden FROM items WHERE id IN (SELECT value FROM json_each(?))',
    )
    .all(JSON.stringify(read.ids)) as Row[];
  return (
    rows.length === read.ids.length &&
    rows.every(
      (r) =>
        r.kind === 'project' &&
        mine.has(String(r.project)) &&
        (r.status === 'active' || r.status === 'pinned') &&
        !Number(r.held) &&
        !Number(r.hidden),
    ) &&
    textsOf(db, read.ids) === read.texts
  );
}

/** Whether an expert in use waits for a summary agents may read: then the topic maker writes the project's topics again. */
export function summaryWanted(db: Db, scope: string): boolean {
  const topics = db
    .prepare(
      `SELECT t.* FROM experts e JOIN topics t ON t.id = e.topic
       WHERE e.state = 'used' AND e.summary IS NULL AND e.scope = ? AND t.archived IS NULL AND t.summary != ''`,
    )
    .all(scope) as Row[];
  if (!topics.length) return false;
  const mine = projectsOf(db, scope);
  return topics.some((t) => !readable(db, readOf(t), mine));
}
