// What a person tells the agents of a run and nobody else (0.35, STEP3 A9): the condition they put on a
// teammate's request, and their own standards. The agents get it as the person's directions, like the
// notes on a run's page. A note there is printed in the report; this never is.
//
// An agent may say again what it was told, in the text it hands in or in the code. So code looks at both
// before anything is measured, kept or written down: an instruction could not hold this (STEP3 A4).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from './git.js';

/** Where a run keeps them: among its own files, which no report, card or teammate reads. */
const directionsFile = (dir: string) => join(dir, 'directions.json');
export async function writeDirections(dir: string, lines: readonly string[]) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(directionsFile(dir), JSON.stringify(lines), { mode: 0o600 });
}
/** Throws when they cannot be read: a run never goes on without what its person said. */
export async function readDirections(dir: string): Promise<string[]> {
  const lines: unknown = JSON.parse(await readFile(directionsFile(dir), 'utf8'));
  if (!Array.isArray(lines) || !lines.every((line) => typeof line === 'string'))
    throw new Error('they are not a list');
  return lines;
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
/** So many words in a row that are the same in two texts are a copy, not chance. */
export const SAME_WORDS = 5;
/** Whether `text` has `n` words in a row of `from`; a shorter `from` counts from 3 words, when it is there whole. */
export function repeats(text: string, from: string, n = SAME_WORDS): boolean {
  const theirs = words(from);
  const size = Math.min(n, theirs.length);
  if (size < Math.min(n, 3)) return false;
  const runs = new Set<string>();
  for (let i = 0; i + size <= theirs.length; i++) runs.add(theirs.slice(i, i + size).join(' '));
  const mine = words(text);
  for (let i = 0; i + size <= mine.length; i++)
    if (runs.has(mine.slice(i, i + size).join(' '))) return true;
  return false;
}

/** Words so common that they tell nothing, though a small repository may not have them. */
const COMMON = new Set(
  `about above after again against also always another any anything because been before being below between both
   can cannot change changed changes code could does doing done down each either else every everything few file files
   first from give given goes going have having here into its itself just keep keeps kept know less like line lines
   made make makes many may might more most much must need needs never new nothing now off once one only onto other
   our out over own part please project put rather same should show since small some something still such sure take
   test tests than that the their them then there these they thing this those through too two under until upon use
   used uses using very was way were what when where whether which while who whole why will with within without work
   works would write you your and are but for has not`.split(/\s+/),
);
/** The same word in its other number: "name" is "names". */
const numbers = (word: string) =>
  word.endsWith('s') ? [word, word.slice(0, -1)] : [word, `${word}s`];
export interface OwnDirections {
  /** As they are now: the person may add one on the run's page. */
  lines(): string[];
  /** The text as others may have it, or null when it says something only the agents were told. */
  forOthers(text: string): Promise<string | null>;
  /** Whether a change (its patch) holds a copy of them. */
  copiedIn(patch: string): boolean;
}
/**
 * The directions of one run. `known` is what anyone who sees the work may read anyway: the goal, the check
 * and the files. A word of the directions that is neither in it nor in the project (`commit`) can only
 * come from them.
 */
export function ownDirections(
  lines: () => string[],
  at: { repo: string; commit: string; known: string },
): OwnDirections {
  const known = new Set(words(at.known).flatMap(numbers));
  const theirs = () =>
    new Set(
      lines()
        .flatMap(words)
        .filter((word) => word.length > 2 && !COMMON.has(word) && !known.has(word)),
    );
  const inProject = new Map<string, Promise<boolean>>();
  const project = (word: string) => {
    const asked =
      inProject.get(word) ??
      git(
        at.repo,
        ...['grep', '-q', '-i', '-w', '-F'],
        ...numbers(word).flatMap((one) => ['-e', one]),
        ...[at.commit, '--'],
      ).then(
        () => true,
        () => false,
      );
    inProject.set(word, asked);
    return asked;
  };
  return {
    lines,
    async forOthers(text) {
      if (lines().some((line) => repeats(text, line))) return null;
      const telling = theirs();
      for (const word of new Set(words(text)))
        if (telling.has(word) && !(await project(word))) return null;
      return text;
    },
    copiedIn: (patch) => {
      const added = patch
        .split('\n')
        .filter((line) => line.startsWith('+'))
        .map((line) => line.slice(1))
        .join('\n');
      return lines().some((line) => repeats(added, line));
    },
  };
}
