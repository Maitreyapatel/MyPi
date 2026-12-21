/**
 * Where a note applies (0.34, STEP2 R6): patterns matched against the path of a file inside its
 * repository. Pure and with no imports, because servers vendor this file as it is.
 *
 * - `**` is any number of folders, `*` any characters but `/`, `?` one character but `/`.
 * - A pattern that ends in `/` is everything under that folder: `tests/` is `tests/**`.
 * - A pattern with no `/` matches that name in any folder, as in `.gitignore`: `*.sql` matches
 *   `db/a.sql`, and `fixtures` matches `tests/fixtures/users.json`.
 * - `**` that is not a whole folder name is a plain `*`, as in `.gitignore`.
 * - Case matters. A leading `./` on the path is ignored.
 *
 * One pattern has at most 8 wildcards (`PATTERN_WILDCARDS`); one with more matches nothing. No
 * regular expression is built from a pattern. A match that fails goes back to the last `*` or `**`
 * only, never to one before it, so the work is at most the path's length times the pattern's. It is
 * counted, and a caller with many patterns can give each a limit (`MatchWork`).
 */

/**
 * The most wildcards one pattern may have (0.34): each `?` is one, and each run of `*` is one, so
 * `**` is one too. `pathsProblem` refuses more, and a pattern with more matches nothing here.
 */
export const PATTERN_WILDCARDS = 8;
/** How many wildcards a pattern has, as `PATTERN_WILDCARDS` counts them. */
export function patternWildcards(pattern: string): number {
  let count = 0;
  for (let i = 0; i < pattern.length; i++)
    if (pattern[i] === '?' || (pattern[i] === '*' && pattern[i - 1] !== '*')) count++;
  return count;
}

/** A path longer than this matches nothing (a path on Linux is at most 4,096 bytes). */
export const PATH_MATCH_LIMIT = 4096;

/**
 * How much matching may still be done: one for each character of a path a step of the pattern is
 * held against, and for each step back. A match that runs out ends, and counts as no match.
 */
export interface MatchWork {
  left: number;
}

/** One step of a pattern: a character of its own (its UTF-16 code, 0 or more), or one of these. */
const ONE = -1; //    `?`: one character but `/`.
const STAR = -2; //   `*`: any characters but `/`, none too.
const DIRS = -3; //   `**` before a `/`: nothing, or whole folders, each with its `/`.
const REST = -4; //   `**` at the end: one character or more, `/` too.
const UNDER = -5; //  After a name with no `/`: nothing, or `/` and anything (it names a folder).
const END = -6; //    After any other last step: the path ends too.
const SLASH = 47;

/** The steps of a pattern, or null for one that matches nothing. */
function compile(pattern: string): Int32Array | null {
  const length = pattern.length;
  if (!length || patternWildcards(pattern) > PATTERN_WILDCARDS) return null;
  const steps = new Int32Array(length + 2);
  let n = 0;
  // With no `/`, a name in any folder: the name of the file, or of a folder it is in.
  const name = !pattern.includes('/') && pattern !== '**';
  if (name) steps[n++] = DIRS;
  for (let i = 0; i < length; i++) {
    if (pattern[i] === '?') steps[n++] = ONE;
    else if (pattern[i] !== '*') steps[n++] = pattern.charCodeAt(i);
    else if (
      pattern[i + 1] === '*' &&
      (i === 0 || pattern[i - 1] === '/') &&
      (i + 2 === length || pattern[i + 2] === '/')
    ) {
      // A whole folder name, read with its `/`.
      steps[n++] = i + 2 === length ? REST : DIRS;
      i += 2;
    } else if (steps[n - 1] !== STAR) steps[n++] = STAR; // `**` inside a name is a plain `*`.
  }
  if (name) steps[n] = UNDER;
  else if (steps[n - 1] !== REST) steps[n] = pattern.endsWith('/') ? REST : END;
  return steps;
}
/** Where the character after the one at `i` starts: two codes on for one outside the first plane. */
function after(path: string, i: number): number {
  const code = path.charCodeAt(i);
  if (code < 0xd800 || code > 0xdbff || i + 1 >= path.length) return i + 1;
  const next = path.charCodeAt(i + 1);
  return next >= 0xdc00 && next <= 0xdfff ? i + 2 : i + 1;
}

/**
 * Read a path through a pattern's steps. With `start`, the path is a folder with its `/`, and the
 * answer is whether some path that starts with it can match.
 *
 * A `*` first takes nothing, then one character more each time what follows does not fit, up to the
 * next `/`; a `**` one folder more. Only the last one is tried again: what an earlier one could
 * take instead, the last one can take too.
 */
function walk(steps: Int32Array, path: string, work: MatchWork, start: boolean): boolean {
  const length = path.length;
  let step = 0;
  let i = 0;
  /** The step after the last `*` in this name, and where its text ends; the same for `**`. */
  let star = -1;
  let starEnd = 0;
  let dirs = -1;
  let dirsEnd = 0;
  let left = work.left;
  let found = false;
  while (left > 0) {
    left--;
    const kind = steps[step]!;
    if (start && (i === length || kind === DIRS || kind === REST)) {
      found = true;
      break;
    }
    if (kind >= 0) {
      if (i < length && path.charCodeAt(i) === kind) {
        i++;
        step++;
        // A `*` ends where its name ends, whatever it took: nothing to try again.
        if (kind === SLASH) star = -1;
        continue;
      }
    } else if (kind === STAR) {
      star = ++step;
      starEnd = i;
      continue;
    } else if (kind === DIRS) {
      dirs = ++step;
      dirsEnd = i;
      star = -1;
      continue;
    } else if (kind === ONE) {
      if (i < length && path.charCodeAt(i) !== SLASH) {
        i = after(path, i);
        step++;
        continue;
      }
    } else {
      // The last step: more of the path, its end, or a folder of this name.
      found =
        kind === REST
          ? i < length
          : i === length || (kind === UNDER && path.charCodeAt(i) === SLASH);
      if (found) break;
    }
    // It does not fit here: the last `*` takes one character more, else the last `**` one folder.
    if (star >= 0 && starEnd < length && path.charCodeAt(starEnd) !== SLASH) {
      starEnd = after(path, starEnd);
      i = starEnd;
      step = star;
      continue;
    }
    const slash = dirs >= 0 ? path.indexOf('/', dirsEnd) : -1;
    if (slash < 0) break;
    dirsEnd = slash + 1;
    i = dirsEnd;
    step = dirs;
    star = -1;
  }
  work.left = left;
  return found;
}
/** The path as patterns read it: without a leading `./`. */
function plain(path: string): string {
  let rest = path;
  while (rest.startsWith('./')) rest = rest.slice(2);
  return rest;
}
const unlimited = (): MatchWork => ({ left: Number.POSITIVE_INFINITY });

/** One pattern, read once and tried on many paths. */
export interface PathMatcher {
  /** Whether it matches this path: see `pathMatches`. */
  matches: (path: string, work?: MatchWork) => boolean;
  /** Whether it may name files in this folder: see `patternUnder`. */
  under: (folder: string, work?: MatchWork) => boolean;
}
/** A pattern ready for many paths, or null for one that matches nothing. */
export function pathMatcher(pattern: string): PathMatcher | null {
  const steps = typeof pattern === 'string' ? compile(pattern) : null;
  if (!steps) return null;
  const placed = pattern.includes('/') && pattern !== '**' && !pattern.startsWith('**/');
  return {
    matches(path, work = unlimited()) {
      if (typeof path !== 'string' || path.length > PATH_MATCH_LIMIT) return false;
      const rest = plain(path);
      return rest !== '' && walk(steps, rest, work, false);
    },
    under(folder, work = unlimited()) {
      if (!placed || typeof folder !== 'string' || folder.length >= PATH_MATCH_LIMIT) return false;
      let rest = plain(folder);
      while (rest.endsWith('/')) rest = rest.slice(0, -1);
      return rest !== '' && walk(steps, `${rest}/`, work, true);
    },
  };
}

/**
 * Whether a path matches one pattern. The path is relative to the repository's top folder, with
 * `/` between folders. An empty pattern matches nothing, nor does one with too many wildcards.
 */
export function pathMatches(pattern: string, path: string): boolean {
  return pathMatcher(pattern)?.matches(path) ?? false;
}
/**
 * Whether a pattern may name files in this folder or below it (0.34). For the folder `tests`,
 * `tests/**`, `tests/*.ts` and `tests/db/` may; for `tests/db`, `tests/**` may and `tests/*.ts`
 * may not. The folder is relative to the repository's top folder. A pattern for a name in any
 * folder (`*.sql`, `**` followed by `/fixtures/`) is about no folder in particular: false.
 */
export function patternUnder(pattern: string, folder: string): boolean {
  return pathMatcher(pattern)?.under(folder) ?? false;
}
