import { sha256 } from '@mypi/shared';
import type { Db, Row } from './db.js';
import { resolveProject } from './projects.js';

/**
 * What a topic's summary was written from (0.38): each note the topic maker was shown, with a fingerprint of its words as
 * shown, and in an update also what the summaries it was shown were written from. `sum` is of the summary itself: when an
 * older MyPi writes it again, the record no longer counts. `stale` marks a summary that may hold words agents may not read:
 * one from before 0.38, which kept no record, or one written while the model was shown such a summary.
 */
export interface TopicRead {
  ids: number[];
  words: string[];
  sum: string;
  stale?: true;
}
export const sumOf = (summary: string): string => sha256(summary).slice(0, 16);
const wordsOf = (text: string): string => sha256(text).slice(0, 12);
/** Two passes that were shown one note with other words leave this: it matches no words. */
const MIXED = '-';

/** A topic's record, or a stale one when it has none, or when an older MyPi wrote the summary since. */
export function readOf(topic: Row): TopicRead {
  const summary = String(topic.summary ?? '');
  try {
    const read = JSON.parse(String(topic.read ?? '')) as Partial<TopicRead> | null;
    if (
      read &&
      Array.isArray(read.ids) &&
      Array.isArray(read.words) &&
      read.words.length === read.ids.length &&
      read.sum === sumOf(summary)
    )
      return {
        ids: read.ids.map(Number),
        words: read.words.map(String),
        sum: read.sum,
        ...(read.stale ? { stale: true as const } : {}),
      };
  } catch {
    // No record: the summary is older than 0.38.
  }
  return { ids: [], words: [], sum: sumOf(summary), stale: true };
}

/**
 * The record to keep with a summary: the notes the model was shown, with their words as they were in the prompt, and what
 * the summaries it was shown were written from.
 */
export function recordOf(
  summary: string,
  notes: { id: number; text: string }[],
  shown: TopicRead[] = [],
  stale = false,
): string {
  const words = new Map<number, string>();
  const add = (id: number, w: string) =>
    words.set(id, words.has(id) && words.get(id) !== w ? MIXED : w);
  for (const n of notes) add(n.id, wordsOf(n.text));
  for (const read of shown) read.ids.forEach((id, i) => add(id, read.words[i]!));
  const ids = [...words.keys()].sort((a, b) => a - b);
  return JSON.stringify({
    ids,
    words: ids.map((id) => words.get(id)!),
    sum: sumOf(summary),
    ...(stale || shown.some((r) => r.stale) ? { stale: true } : {}),
  });
}

/** The record of a summary written from these notes as they are now. */
export function readText(db: Db, summary: string, ids: Iterable<number>): string {
  const notes = db
    .prepare('SELECT id, text FROM items WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...ids])) as Row[];
  return recordOf(
    summary,
    notes.map((n) => ({ id: Number(n.id), text: String(n.text) })),
  );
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
 * Whether agents may read a summary with this record: none that is stale, and otherwise only while every note it was written
 * from is still there, in this project, active or pinned, neither held nor hidden, with the words the model was shown.
 */
export function readable(db: Db, read: TopicRead, mine: Set<string>): boolean {
  if (read.stale) return false;
  if (!read.ids.length) return true;
  const rows = new Map(
    (
      db
        .prepare(
          'SELECT id, kind, project, status, held, hidden, text FROM items WHERE id IN (SELECT value FROM json_each(?))',
        )
        .all(JSON.stringify(read.ids)) as Row[]
    ).map((r) => [Number(r.id), r]),
  );
  return read.ids.every((id, i) => {
    const r = rows.get(id);
    return (
      r !== undefined &&
      r.kind === 'project' &&
      mine.has(String(r.project)) &&
      (r.status === 'active' || r.status === 'pinned') &&
      !Number(r.held) &&
      !Number(r.hidden) &&
      wordsOf(String(r.text)) === read.words[i]
    );
  });
}

/** The topics whose summaries agents get, of one project or of all: those of experts in use without words of their own. */
export function expertTopics(db: Db, scope?: string): number[] {
  return (
    db
      .prepare(
        `SELECT topic FROM experts WHERE state = 'used' AND summary IS NULL AND topic > 0 AND (?1 IS NULL OR scope = ?1)`,
      )
      .all(scope ?? null) as Row[]
  ).map((r) => Number(r.topic));
}
export const hasExpertInUse = (db: Db, scope?: string): boolean =>
  expertTopics(db, scope).length > 0;
/** Whether an expert in use waits for a summary agents may read: then the topic maker writes its topic again. */
export function summaryWanted(db: Db, scope: string): boolean {
  const topics = db
    .prepare(
      `SELECT t.* FROM experts e JOIN topics t ON t.id = e.topic
       WHERE e.state = 'used' AND e.summary IS NULL AND e.scope = ? AND t.archived IS NULL AND t.summary != ''
       -- With no note left that may be read, there is nothing to write it again from.
       AND EXISTS (SELECT 1 FROM items i WHERE i.topic = t.id AND i.status IN ('active','pinned')
                   AND i.held = 0 AND i.hidden = 0)`,
    )
    .all(scope) as Row[];
  if (!topics.length) return false;
  const mine = projectsOf(db, scope);
  return topics.some((t) => !readable(db, readOf(t), mine));
}
