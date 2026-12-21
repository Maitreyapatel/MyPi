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
 * Matching reads the path once, keeping the set of places in the pattern it could be at. No
 * regular expression is built from a pattern, and nothing backtracks: the work is at most the
 * path's length times the pattern's.
 */

/** One step of a pattern. */
type Step =
  /** This character. */
  | { kind: 'char'; char: string }
  /** `?`: one character but `/`. */
  | { kind: 'one' }
  /** `*`: any characters but `/`, none too. */
  | { kind: 'star' }
  /** `**` before a `/`: nothing, or whole folders, each with its `/`. */
  | { kind: 'dirs' }
  /** `**` at the end: one character or more, `/` too. */
  | { kind: 'rest' }
  /** After a name with no `/`: nothing, or `/` and anything (the name is a folder). */
  | { kind: 'under' };

/** A path longer than this matches nothing (a path on Linux is at most 4,096 bytes). */
export const PATH_MATCH_LIMIT = 4096;

function segment(text: string, steps: Step[]) {
  for (const char of Array.from(text)) {
    if (char === '*') {
      // `**` inside a name is a plain `*`.
      if (steps.at(-1)?.kind !== 'star') steps.push({ kind: 'star' });
    } else if (char === '?') steps.push({ kind: 'one' });
    else steps.push({ kind: 'char', char });
  }
}
/** The steps of a pattern, or null for one that matches nothing. */
function compile(pattern: string): Step[] | null {
  if (!pattern) return null;
  const whole = pattern.endsWith('/') ? `${pattern}**` : pattern;
  if (whole === '**') return [{ kind: 'rest' }];
  if (!whole.includes('/')) {
    // A name in any folder: the name of the file, or of a folder it is in.
    const steps: Step[] = [{ kind: 'dirs' }];
    segment(whole, steps);
    steps.push({ kind: 'under' });
    return steps;
  }
  const parts = whole.split('/');
  const steps: Step[] = [];
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    if (part === '**') {
      steps.push({ kind: last ? 'rest' : 'dirs' });
      return;
    }
    segment(part, steps);
    if (!last) steps.push({ kind: 'char', char: '/' });
  });
  return steps;
}
/** Steps that may match nothing at all from where they start. */
const mayBeEmpty = (step: Step) =>
  step.kind === 'star' || step.kind === 'dirs' || step.kind === 'under';

/**
 * Read a path through a pattern's steps: the places it can be at after the last character, or null
 * once no place is left (nothing that starts with this path can match).
 */
function walk(steps: Step[], path: string): { at: Uint8Array; inside: Uint8Array } | null {
  const n = steps.length;
  // `at[i]`: about to start step i. `inside[i]`: part way through step i (only for steps that
  // repeat). Every move without a character goes from a step to the next, so one pass in order
  // finds them all.
  let at = new Uint8Array(n + 1);
  let inside = new Uint8Array(n + 1);
  let nextAt = new Uint8Array(n + 1);
  let nextInside = new Uint8Array(n + 1);
  const close = () => {
    for (let i = 0; i < n; i++) {
      const step = steps[i]!;
      if (at[i] && mayBeEmpty(step)) at[i + 1] = 1;
      if (inside[i] && (step.kind === 'rest' || step.kind === 'under')) at[i + 1] = 1;
    }
  };
  at[0] = 1;
  close();
  for (const char of Array.from(path)) {
    nextAt.fill(0);
    nextInside.fill(0);
    let alive = false;
    for (let i = 0; i < n; i++) {
      if (!at[i] && !inside[i]) continue;
      const step = steps[i]!;
      const slash = char === '/';
      if (at[i])
        switch (step.kind) {
          case 'char':
            if (char === step.char) nextAt[i + 1] = 1;
            break;
          case 'one':
            if (!slash) nextAt[i + 1] = 1;
            break;
          case 'star':
            if (!slash) nextAt[i] = 1;
            break;
          case 'dirs':
            if (slash) nextAt[i] = 1;
            else nextInside[i] = 1;
            break;
          case 'rest':
            nextInside[i] = 1;
            break;
          case 'under':
            if (slash) nextInside[i] = 1;
            break;
        }
      if (inside[i]) {
        if (step.kind === 'dirs') {
          if (slash) nextAt[i] = 1;
          else nextInside[i] = 1;
        } else nextInside[i] = 1;
      }
    }
    [at, nextAt] = [nextAt, at];
    [inside, nextInside] = [nextInside, inside];
    close();
    for (let i = 0; i <= n && !alive; i++) alive = !!(at[i] || inside[i]);
    if (!alive) return null;
  }
  return { at, inside };
}
/** The path as patterns read it: without a leading `./`. */
function plain(path: string): string {
  let rest = path;
  while (rest.startsWith('./')) rest = rest.slice(2);
  return rest;
}

/**
 * Whether a path matches one pattern. The path is relative to the repository's top folder, with
 * `/` between folders. An empty pattern matches nothing.
 */
export function pathMatches(pattern: string, path: string): boolean {
  if (typeof pattern !== 'string' || typeof path !== 'string') return false;
  if (path.length > PATH_MATCH_LIMIT) return false;
  const rest = plain(path);
  const steps = compile(pattern);
  if (!steps || !rest) return false;
  return !!walk(steps, rest)?.at[steps.length];
}
/**
 * Whether a pattern may name files in this folder or below it (0.34). For the folder `tests`,
 * `tests/**`, `tests/*.ts` and `tests/db/` may; for `tests/db`, `tests/**` may and `tests/*.ts`
 * may not. The folder is relative to the repository's top folder. A pattern for a name in any
 * folder (`*.sql`, `**` followed by `/fixtures/`) is about no folder in particular: false.
 */
export function patternUnder(pattern: string, folder: string): boolean {
  if (typeof pattern !== 'string' || typeof folder !== 'string') return false;
  if (folder.length >= PATH_MATCH_LIMIT) return false;
  let rest = plain(folder);
  while (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest || !pattern.includes('/') || pattern === '**' || pattern.startsWith('**/'))
    return false;
  const steps = compile(pattern);
  return !!steps && walk(steps, `${rest}/`) !== null;
}
/**
 * Whether a note's paths name this path: one of its patterns matches. A note with no paths names
 * no place, so this is false for it, though such a note applies everywhere.
 */
export function notePathsMatch(paths: readonly string[] | null | undefined, path: string): boolean {
  return Array.isArray(paths) && paths.some((pattern) => pathMatches(pattern, path));
}
