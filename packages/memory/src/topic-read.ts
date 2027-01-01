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
/**
 * A topic's lock (`topics.locked`): any lock keeps its name in the topic maker's passes. 1, as every release writes it: its
 * person named it. 3 (0.38): its person wrote only its summary, so the name may still be the model's.
 */
export const SUMMARY_LOCK = 3;
/** Whether a topic's name is its person's. */
export const ownName = (locked: unknown): boolean => {
  const lock = Number(locked);
  return lock > 0 && lock !== SUMMARY_LOCK;
};
/** A fingerprint of a note's words, as a summary's record keeps it. */
export const noteWords = (text: string): string => sha256(text).slice(0, 12);
const wordsOf = noteWords;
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

/**
 * The topics MyPi writes for agents, of one project or of all: those of experts in use without words of their own, and of
 * those that wait for a name agents may read (no `@name` yet).
 */
export function expertTopics(db: Db, scope?: string): number[] {
  return (
    db
      .prepare(
        `SELECT topic FROM experts WHERE state = 'used' AND (summary IS NULL OR slug IS NULL) AND topic > 0
         AND (?1 IS NULL OR scope = ?1)`,
      )
      .all(scope ?? null) as Row[]
  ).map((r) => Number(r.topic));
}
export const hasExpertInUse = (db: Db, scope?: string): boolean =>
  expertTopics(db, scope).length > 0;
const HOUR = 3_600_000;
/**
 * The topics of experts in use whose summary is written again (0.38), apart from the topic maker's passes: one agents may no
 * longer read, or none; and once a day, one with notes it was not written from, or citing a note that went to another topic.
 * A topic with no note left that may be read wants nothing: there is nothing to write it from.
 */
/** How many of its topic's notes an expert's summary is written from: pinned first, then the newest, as its page lists them. */
export const EXPERT_NOTES = 40;
export function expertsDue(db: Db, scope: string, now = Date.now()): Row[] {
  const topics = db
    .prepare(
      `SELECT t.* FROM experts e JOIN topics t ON t.id = e.topic
       WHERE e.state = 'used' AND (e.summary IS NULL OR e.slug IS NULL) AND e.scope = ? AND t.archived IS NULL`,
    )
    .all(scope) as Row[];
  if (!topics.length) return [];
  const mine = projectsOf(db, scope);
  const notesOf = db.prepare(
    `SELECT id FROM items WHERE topic = ? AND kind = 'project' AND status IN ('active','pinned') AND held = 0 AND hidden = 0
     ORDER BY status = 'pinned' DESC, updated DESC, id DESC`,
  );
  return topics.filter((t) => {
    const notes = (notesOf.all(Number(t.id)) as Row[]).map((r) => Number(r.id));
    if (!notes.length) return false;
    const read = readOf(t);
    if (!String(t.summary).trim() || !readable(db, read, mine)) return true;
    let cites: number[] = [];
    try {
      cites = (JSON.parse(String(t.cites ?? '[]')) as unknown[]).map(Number);
    } catch {
      // No citations kept.
    }
    // Agents drop a sentence whose note left the topic: that is written again at once, new notes once a day.
    if (cites.some((id) => !notes.includes(id))) return true;
    return (
      now - Number(t.updated) >= 20 * HOUR &&
      notes.slice(0, EXPERT_NOTES).some((id) => !read.ids.includes(id))
    );
  });
}
/** Whether an expert in use waits for its summary to be written again. */
export const summaryWanted = (db: Db, scope: string, now = Date.now()): boolean =>
  expertsDue(db, scope, now).length > 0;
