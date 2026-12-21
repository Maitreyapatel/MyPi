import {
  estimateTokens,
  notePathsMatch,
  pathMatches,
  type MemoryItem,
  type RecallLine,
} from '@mypi/shared';
import { transaction, type Db, type Row } from './db.js';
import type { Items } from './items.js';
import { reachedIn, reachNote } from './reach.js';
import { handbookFor } from './search.js';

/**
 * Team rules where an agent edits (0.34, STEP2 R7). Claude Code and Codex ask from a hook before
 * an editing tool runs, Pi from MyPi's extension. A rule is a `convention` the team shares, in the
 * folder's team project or in that team's handbook, whose paths name the file. A rule with no
 * paths applies everywhere and comes with prompts instead.
 */

/** At most this many rules for one edit, in about this many tokens. */
export const EDIT_RULES = 3;
export const EDIT_RULE_TOKENS = 120;
/** At most this many paths for one edit, each at most this long (a path on Linux: 4,096 bytes). */
export const EDIT_PATHS = 20;
export const EDIT_PATH_LENGTH = 4096;

export interface RulesAtRequest {
  /** MyPi's id for the session (`claude:…`, `codex:…`, or Pi's own). */
  session: string;
  /** The local id of the folder's project. */
  project: string;
  /** The files about to change, relative to the repository's top folder. */
  paths: string[];
  now?: number;
}
export interface RulesAt {
  /** What the agent reads, or null when no rule is new here. */
  text: string | null;
  /** The uids of the rules given, the same on every computer. */
  rules: string[];
  /** One line a rule, for Pi's view of what MyPi added. */
  lines: RecallLine[];
}
const NONE: RulesAt = { text: null, rules: [], lines: [] };

/**
 * How specific a pattern is: its folder and file names, `**` not counted. `src/db/*.ts` is 3,
 * `tests/**` and `tests/` are 1.
 */
export function patternParts(pattern: string): number {
  return pattern.split('/').filter((part) => part && part !== '**').length;
}
interface Found {
  item: MemoryItem;
  /** The most specific of its patterns that names one of the paths. */
  parts: number;
  /** The paths it names, in the order they were asked for. */
  paths: string[];
}
/** The rules that name one of the paths, the most specific first, then the newest. */
function rulesFor(items: MemoryItem[], paths: string[]): Found[] {
  const found: Found[] = [];
  for (const item of items) {
    const named = paths.filter((path) => notePathsMatch(item.paths, path));
    if (!named.length) continue;
    const parts = Math.max(
      ...(item.paths ?? [])
        .filter((pattern) => named.some((path) => pathMatches(pattern, path)))
        .map(patternParts),
    );
    found.push({ item, parts, paths: named });
  }
  return found.sort(
    (a, b) => b.parts - a.parts || b.item.created - a.item.created || b.item.id - a.item.id,
  );
}
const author = (item: MemoryItem) => (item.author ? (item.authorName ?? 'a teammate') : 'you');
/** A rule's words with whose it is: "Reset the database for each test file (Ann)." */
function said(text: string, who: string, cut = false): string {
  const words = text.trim();
  if (cut) return `${words.replace(/[.\s]+$/, '')} (${who}; more in memory).`;
  if (/[!?]$/.test(words)) return `${words} (${who})`;
  return `${words.replace(/[.\s]+$/, '')} (${who}).`;
}
/** The sentences of a rule that fit in `budget` tokens, at least the first one whole. */
function firstSentences(text: string, budget: number): { text: string; cut: boolean } {
  const sentences = text.trim().match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [text];
  let kept = sentences[0]!;
  for (const next of sentences.slice(1)) {
    if (estimateTokens(kept + next) > budget) break;
    kept += next;
  }
  return { text: kept.trim(), cut: kept.trim().length < text.trim().length };
}
/** "tests/a.ts", "tests/a.ts, tests/b.ts" or "tests/a.ts, tests/b.ts and 3 more files". */
function where(paths: string[]): string {
  const named = paths.slice(0, 2).join(', ');
  const more = paths.length - 2;
  return more > 0 ? `${named} and ${more} more file${more === 1 ? '' : 's'}` : named;
}
function render(chosen: Found[], paths: string[], cutLast = false): string {
  const named = paths.filter((path) => chosen.some((rule) => rule.paths.includes(path)));
  const header = `Team rules for ${where(named)}:`;
  const rule = (found: Found, i: number) => {
    const cut = cutLast && i === chosen.length - 1;
    const text = cut
      ? firstSentences(found.item.text, EDIT_RULE_TOKENS - estimateTokens(header) - 12)
      : { text: found.item.text, cut: false };
    return `[m:${found.item.id}] ${said(text.text, author(found.item), text.cut)}`;
  };
  if (chosen.length === 1) return `${header} ${rule(chosen[0]!, 0)}`;
  return [header, ...chosen.map((found, i) => `- ${rule(found, i)}`)].join('\n');
}

/**
 * The team rules for files an agent is about to change, each given once a session: at most 3, in
 * about 120 tokens. The third is left out first, then the second; a rule is never cut mid-sentence.
 * Each rule given is counted as reached at an edit. Rules only in a folder a team shares.
 */
export function rulesAt(db: Db, items: Items, request: RulesAtRequest): RulesAt {
  const now = request.now ?? Date.now();
  const paths = [...new Set(request.paths)].filter(Boolean);
  if (!paths.length) return NONE;
  const team = db
    .prepare('SELECT 1 FROM team_projects WHERE project = ? AND personal = 0')
    .get(request.project) as Row | undefined;
  if (!team) return NONE;
  const handbook = handbookFor(db, request.project);
  const given = reachedIn(db, request.session);
  const found = rulesFor(
    items.placed([request.project, ...(handbook ? [handbook] : [])], 'convention'),
    paths,
  )
    .filter((rule) => !given.has(rule.item.id))
    .slice(0, EDIT_RULES);
  if (!found.length) return NONE;
  let chosen = found;
  while (chosen.length > 1 && estimateTokens(render(chosen, paths)) > EDIT_RULE_TOKENS)
    chosen = chosen.slice(0, -1);
  // Each rule once a session, also when two edits ask at the same moment: only the first counts.
  const reached = transaction(db, () =>
    chosen.filter((rule) => reachNote(db, request.session, rule.item.id, 'edit', now)),
  );
  if (!reached.length) return NONE;
  const text = render(reached, paths, estimateTokens(render(reached, paths)) > EDIT_RULE_TOKENS);
  return {
    text,
    rules: reached.map((rule) => rule.item.uid).filter((uid): uid is string => !!uid),
    lines: reached.map(({ item }) => ({
      ref: `m:${item.id}`,
      label: [
        item.type,
        ...(item.project?.startsWith('handbook:') ? ['team handbook'] : []),
        author(item),
      ].join(' · '),
      text: `[m:${item.id}] ${said(item.text, author(item))}`,
    })),
  };
}
