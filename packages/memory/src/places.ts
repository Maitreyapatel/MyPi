import { pathMatcher, type MatchWork, type PathMatcher } from '@mypi/shared';

/**
 * Which notes name which places (0.34), for every question that holds many notes against many
 * files: an edit, a prompt, a run's lane, a card. It runs in the background service, which has one
 * thread, and the patterns come from teammates. So the work is limited for the whole question,
 * and shared out evenly between the notes: a note whose patterns are slow to match ends its own
 * search early, and never another note's.
 */

/**
 * The most work for one question, in steps of the matcher (`MatchWork`), about 3 to 8 ns each. With
 * 500 rules, the most one question reads, each still has 8,000 steps for one file and 240,000 for a
 * card's 200. An ordinary pattern takes 5 to 100 steps a file.
 */
export const PLACES_WORK = { base: 3_000_000, file: 1_000_000, most: 120_000_000 } as const;
/** What a question about this many files may take. */
export const placesWork = (files: number) =>
  Math.min(PLACES_WORK.most, PLACES_WORK.base + PLACES_WORK.file * files);
/** Holding a pattern against a file costs this much before its first step. */
const TRY = 4;

/**
 * How specific a pattern is: its folder and file names, `**` not counted. `src/db/*.ts` is 3,
 * `tests/**` and `tests/` are 1.
 */
export function patternParts(pattern: string): number {
  return pattern.split('/').filter((part) => part && part !== '**').length;
}
/** A note that names one of the places. */
export interface Placed<T> {
  item: T;
  /** The most specific of its patterns that names one. */
  parts: number;
  /** The places it names, in the order they were asked for; only one with `any`. */
  named: string[];
}
export interface PlacesOptions {
  /** The places are folders: a note names one when a pattern may name files in it. */
  folders?: boolean;
  /** One place is enough to say that a note names some: `named` then holds one. */
  any?: boolean;
  /** Stop after this many notes. */
  limit?: number;
}
/**
 * The notes whose patterns name one of these places, in their order, and the work it took. A
 * pattern with too many wildcards is skipped: a record may hold one from elsewhere.
 */
export function notesNaming<T extends { paths?: readonly string[] | null }>(
  items: readonly T[],
  places: readonly string[],
  options: PlacesOptions = {},
): { found: Placed<T>[]; work: number } {
  const found: Placed<T>[] = [];
  const total = placesWork(places.length);
  let left = total;
  const placed = places.length ? items.filter((item) => item.paths?.length) : [];
  for (const [i, item] of placed.entries()) {
    if (found.length === options.limit) break;
    // Its even share of what is left: what the notes before did not need goes to the rest.
    const share = Math.floor(left / (placed.length - i));
    const work: MatchWork = { left: share };
    const one = placesOf(item, places, options, work);
    left -= share - Math.max(0, work.left);
    if (one) found.push(one);
  }
  return { found, work: total - left };
}
function placesOf<T extends { paths?: readonly string[] | null }>(
  item: T,
  places: readonly string[],
  options: PlacesOptions,
  work: MatchWork,
): Placed<T> | null {
  // The most specific first, so the first that names a place says how specific the note is there.
  const patterns = item
    .paths!.map((pattern) => ({ parts: patternParts(pattern), matcher: pathMatcher(pattern) }))
    .filter((p): p is { parts: number; matcher: PathMatcher } => p.matcher !== null)
    .sort((a, b) => b.parts - a.parts);
  const names = (matcher: PathMatcher, place: string) => {
    work.left -= TRY;
    return options.folders ? matcher.under(place, work) : matcher.matches(place, work);
  };
  if (options.any) {
    for (const { parts, matcher } of patterns)
      for (const place of places) {
        if (names(matcher, place)) return { item, parts, named: [place] };
        if (work.left <= 0) return null;
      }
    return null;
  }
  const named: string[] = [];
  let parts = 0;
  for (const place of places) {
    const first = patterns.find((p) => names(p.matcher, place));
    if (first) {
      named.push(place);
      parts = Math.max(parts, first.parts);
    }
    if (work.left <= 0) break;
  }
  return named.length ? { item, parts, named } : null;
}
