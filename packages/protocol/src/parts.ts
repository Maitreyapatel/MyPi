import { unkeptUid } from './records.js';

/**
 * The parts of a note, and the fields that belong to each (0.35.8). A project was switched off, and is on again: its
 * person's computers changed notes apart from each other meanwhile, and one of them may not have heard of the last change
 * before that. They bring what they have in any order, each with how long ago every part was changed. Of each part the one
 * that was changed last counts.
 */
export const PARTS = {
  text: ['text'],
  type: ['type'],
  status: ['status', 'supersededBy'],
  paths: ['paths'],
} as const;
export type Part = keyof typeof PARTS;
export const PART_NAMES = Object.keys(PARTS) as Part[];
/** When each part was changed last, by the server's clock. In an op: how long ago, in ms. */
export type PartTimes = Partial<Record<Part, number>>;
/** A note as somebody has it, and since when. */
export interface Dated {
  data: Record<string, unknown>;
  times: PartTimes;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Whether two notes say the same in this part. */
export function samePart(part: Part, a: Record<string, unknown>, b: Record<string, unknown>) {
  if (part !== 'status') return same(a[part], b[part]);
  // What replaced it may not be known on one side. And a note that is kept has another id (`keptUid`).
  const by = [a, b].map(({ supersededBy }) => supersededBy && unkeptUid(String(supersededBy)));
  return same(a.status, b.status) && (!by[0] || !by[1] || by[0] === by[1]);
}
/** Of each part the newer one, and which came from `b`. Where nobody can say, `a` stays. */
export function newerParts(a: Dated, b: Dated): Dated & { changed: Part[] } {
  const [data, times] = [{ ...a.data }, { ...a.times }];
  const changed: Part[] = [];
  for (const part of PART_NAMES) {
    const at = b.times[part] ?? 0;
    if (at <= (a.times[part] ?? 0)) continue;
    times[part] = at;
    if (samePart(part, a.data, b.data)) continue;
    changed.push(part);
    for (const field of PARTS[part]) data[field] = b.data[field] ?? null;
  }
  return { data, times, changed };
}
/** The times that ages mean at this moment. What is not an age says nothing. */
export function timesOf(ages: unknown, now: number): PartTimes {
  const times: PartTimes = {};
  for (const part of PART_NAMES) {
    const age = (ages as Record<string, unknown> | null)?.[part];
    if (typeof age === 'number' && Number.isFinite(age) && age >= 0)
      times[part] = Math.max(1, Math.round(now - age));
  }
  return times;
}
