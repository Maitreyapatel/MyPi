import { sha256 } from '@mypi/shared';
import type { Row } from './db.js';

/**
 * What a topic's summary was written from (0.38): the notes the topic maker was shown, and in an update also what the
 * summaries it was shown were written from. `since` marks words from a summary written before 0.38, at or after that time,
 * whose notes nobody kept. `sum` is of the summary itself: when an older MyPi writes it again, the record no longer counts.
 */
export interface TopicRead {
  ids: number[];
  sum: string;
  since?: number;
}
export const sumOf = (summary: string): string => sha256(summary).slice(0, 16);

/** A topic's record, or one for words from before 0.38 when it has none, or when an older MyPi wrote the summary since. */
export function readOf(topic: Row): TopicRead {
  const summary = String(topic.summary ?? '');
  try {
    const read = JSON.parse(String(topic.read ?? '')) as Partial<TopicRead> | null;
    if (read && Array.isArray(read.ids) && read.sum === sumOf(summary))
      return {
        ids: read.ids.map(Number).filter(Number.isInteger),
        sum: read.sum,
        ...(typeof read.since === 'number' ? { since: read.since } : {}),
      };
  } catch {
    // No record: the summary is older than 0.38.
  }
  return { ids: [], sum: sumOf(summary), since: Number(topic.updated) };
}

/** The record to keep with a summary, written from these notes and, in an update, from what these topics' summaries were. */
export function readText(summary: string, notes: Iterable<number>, shown: Row[] = []): string {
  const ids = new Set(notes);
  let since: number | undefined;
  for (const topic of shown) {
    const read = readOf(topic);
    for (const id of read.ids) ids.add(id);
    if (read.since !== undefined) since = Math.min(since ?? read.since, read.since);
  }
  return JSON.stringify({
    ids: [...ids].sort((a, b) => a - b),
    sum: sumOf(summary),
    ...(since === undefined ? {} : { since }),
  });
}
