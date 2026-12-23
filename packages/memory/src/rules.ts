import { statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  agentLine,
  estimateTokens,
  RULES_NOTE,
  type MemoryItem,
  type RecallLine,
} from '@mypi/shared';
import { transaction, type Db, type Row } from './db.js';
import type { Items } from './items.js';
import { notesNaming, type Placed } from './places.js';
import { pathInRepo } from './projects.js';
import { reachedIn, reachNote } from './reach.js';
import { fitTokens, handbookFor, itemLine } from './search.js';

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
  /**
   * The session is paused: nothing is counted. The caller remembers what it gave, and these are the
   * notes it gave before.
   */
  paused?: { given: ReadonlySet<number> };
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
 * Where a folder's team rules are: its project, when a team shares it, and that team's handbook.
 * Null for a folder no team shares, which has no team rules.
 */
export function teamRuleProjects(db: Db, project: string | null | undefined): string[] | null {
  if (!project) return null;
  const team = db
    .prepare('SELECT 1 FROM team_projects WHERE project = ? AND personal = 0')
    .get(project) as Row | undefined;
  if (!team) return null;
  const handbook = handbookFor(db, project);
  return [project, ...(handbook ? [handbook] : [])];
}

/** A rule for some files, with the ones it names. */
type Found = Placed<MemoryItem>;
/** The most specific pattern first, then the newest rule. */
const specificFirst = (a: Found, b: Found) =>
  b.parts - a.parts || b.item.created - a.item.created || b.item.id - a.item.id;
const author = (item: MemoryItem) =>
  item.author ? agentLine(item.authorName) || 'a teammate' : 'you';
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
  const named = agentLine(paths.slice(0, 2).join(', '));
  const more = paths.length - 2;
  return more > 0 ? `${named} and ${more} more file${more === 1 ? '' : 's'}` : named;
}
function render(chosen: Found[], paths: string[], cutLast = false): string {
  const named = paths.filter((path) => chosen.some((rule) => rule.named.includes(path)));
  const header = `Team rules for ${where(named)}:`;
  const rule = (found: Found, i: number) => {
    const cut = cutLast && i === chosen.length - 1;
    const words = agentLine(found.item.text);
    const text = cut
      ? firstSentences(words, EDIT_RULE_TOKENS - estimateTokens(header) - 12)
      : { text: words, cut: false };
    return `[m:${found.item.id}] ${said(text.text, author(found.item), text.cut)}`;
  };
  if (chosen.length === 1) return `${header} ${rule(chosen[0]!, 0)}`;
  return [header, ...chosen.map((found, i) => `- ${rule(found, i)}`)].join('\n');
}

/**
 * The team rules for files an agent is about to change, each given once a session: at most 3, in
 * about 120 tokens, then one line on what they are for (`RULES_NOTE`). The third is left out first,
 * then the second; a rule is never cut mid-sentence. Each rule given is counted as reached at an
 * edit, but for a paused session. Rules only in a folder a team shares.
 */
export function rulesAt(db: Db, items: Items, request: RulesAtRequest): RulesAt {
  const now = request.now ?? Date.now();
  const paths = [...new Set(request.paths)].filter(Boolean);
  if (!paths.length) return NONE;
  const team = teamRuleProjects(db, request.project);
  if (!team) return NONE;
  const reachedHere = reachedIn(db, request.session);
  const given = (id: number) => reachedHere.has(id) || !!request.paused?.given.has(id);
  const found = notesNaming(
    items.placed(team, 'convention').filter((item) => !given(item.id)),
    paths,
  )
    .found.sort(specificFirst)
    .slice(0, EDIT_RULES);
  if (!found.length) return NONE;
  let chosen = found;
  while (chosen.length > 1 && estimateTokens(render(chosen, paths)) > EDIT_RULE_TOKENS)
    chosen = chosen.slice(0, -1);
  // Each rule once a session, also when two edits ask at the same moment: only the first counts.
  const reached = request.paused
    ? chosen
    : transaction(db, () =>
        chosen.filter((rule) => reachNote(db, request.session, rule.item.id, 'edit', now)),
      );
  if (!reached.length) return NONE;
  const text = render(reached, paths, estimateTokens(render(reached, paths)) > EDIT_RULE_TOKENS);
  return {
    text: `${text}\n${RULES_NOTE}`,
    rules: reached.map((rule) => rule.item.uid).filter((uid): uid is string => !!uid),
    lines: reached.map(({ item }) => ({
      ref: `m:${item.id}`,
      label: [
        item.type,
        ...(item.project?.startsWith('handbook:') ? ['team handbook'] : []),
        author(item),
      ].join(' · '),
      text: `[m:${item.id}] ${said(agentLine(item.text), author(item))}`,
    })),
  };
}

/**
 * Where a session works (0.34, STEP2 R7): files and folders, relative to the repository's top
 * folder with `/` between folders.
 */
export interface Place {
  files?: string[];
  folders?: string[];
}
/** A team rule for where a session works, with the file or folder (`tests/`) that named it. */
export interface RuleHere {
  item: MemoryItem;
  where: string;
}
/**
 * The rules among `items` for where a session works. Places come in their order (what the prompt
 * names, the files edited, the session's folder); within one, the most specific pattern first,
 * then the newest rule. A file names a rule when one of its patterns matches it; a folder, when one
 * of its patterns may name files in it (`patternUnder`).
 */
export function rulesHere(items: MemoryItem[], places: Place[]): RuleHere[] {
  const out: RuleHere[] = [];
  const seen = new Set<number>();
  for (const place of places) {
    const found = [
      ...notesNaming(items, place.files ?? []).found.map((rule) => ({
        ...rule,
        where: rule.named[0]!,
      })),
      ...notesNaming(items, place.folders ?? [], { folders: true }).found.map((rule) => ({
        ...rule,
        where: `${rule.named[0]!}/`,
      })),
    ].sort(specificFirst);
    for (const rule of found)
      if (!seen.has(rule.item.id)) {
        seen.add(rule.item.id);
        out.push({ item: rule.item, where: rule.where });
      }
  }
  return out;
}

/** At most this many words of a prompt are tried as paths. */
const PROMPT_PATHS = 20;
/** A file name with an extension (`README.md`, `db.test.ts`): a word that may be a file. */
const FILE_NAME = /^[\w@-][\w.@-]*\.[A-Za-z][\w-]{0,9}$/;
/**
 * The files and folders a prompt names (0.34): words that look like a path, relative or absolute,
 * and name something that exists inside the repository. A relative one is looked for from the
 * session's folder, then from the repository's top. At most 20 words are tried.
 */
export function promptPlace(prompt: string, cwd: string, top: string): Place {
  const words: string[] = [];
  for (const raw of prompt.slice(0, 4000).split(/[\s`'"()<>[\]{},;|]+/)) {
    if (!raw || raw.length > 1000) continue;
    const word = raw
      .replace(/[.,:;!?]+$/, '')
      .replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '')
      .replace(/[.,:;!?]+$/, '');
    if (!word || word.includes('://') || word.startsWith('~')) continue;
    if (!word.includes('/') && !FILE_NAME.test(word)) continue;
    if (!words.includes(word)) words.push(word);
    if (words.length === PROMPT_PATHS) break;
  }
  const files: string[] = [];
  const folders: string[] = [];
  for (const word of words) {
    const tries = isAbsolute(word) ? [word] : [resolve(cwd, word), resolve(top, word)];
    for (const path of tries) {
      const inRepo = pathInRepo(cwd, path, top);
      const found = inRepo ? statSync(join(top, inRepo), { throwIfNoEntry: false }) : undefined;
      if (!inRepo || !found) continue;
      const list = found.isDirectory() ? folders : files;
      if (!list.includes(inRepo)) list.push(inRepo);
      break;
    }
  }
  return { files, folders };
}

/** At most this many team rules on an evidence card (0.34, STEP2 R10). */
export const CHANGE_RULES = 5;
/** A team rule for the files of a change, as its evidence names it (0.34, STEP2 R10). */
export interface ChangeRule {
  /** The note's uid, the same on every computer. */
  uid: string;
  /** Its first line. */
  first: string;
  /** Its author's name: a teammate's, or `me` for the person's own rule; null when unknown. */
  author: string | null;
  /** Where it applies. */
  paths: string[];
  /** It reached the agent that did the work: a `note_reach` row in that session. */
  had: boolean;
}
/**
 * The team rules for the files of a change (0.34, STEP2 R10): conventions in the project's team
 * project or its handbook whose paths match a changed file, the newest first, at most 5. A rule
 * with no paths is never one. `session` is the session that did the work, `research:<run id>` for
 * a run: a rule had a `note_reach` row there when the agent had it. Reads only.
 *
 * `has` says what the team has of a note (guard.ts in @mypi/team). A rule goes by the team's words, and
 * one it does not have is none (0.34.2): without `has`, there is no rule at all.
 */
export function rulesForChange(
  db: Db,
  items: Items,
  request: {
    project: string | null;
    files: string[];
    session: string;
    has?: (note: number) => { text: string; author: string | null } | null;
  },
): ChangeRule[] {
  const has = request.has ?? (() => null);
  const team = teamRuleProjects(db, request.project);
  const files = [...new Set(request.files)].filter(Boolean);
  if (!team || !files.length) return [];
  const reached = db.prepare('SELECT 1 FROM note_reach WHERE session = ? AND item = ?');
  const rules = items.placed(team, 'convention').filter((item) => item.uid && has(item.id));
  return notesNaming(rules, files, { any: true, limit: CHANGE_RULES }).found.map(({ item }) => ({
    uid: item.uid!,
    first:
      has(item.id)!
        .text.split('\n')
        .find((line) => line.trim())
        ?.trim() ?? '',
    author: has(item.id)!.author,
    paths: item.paths ?? [],
    had: reached.get(request.session, item.id) !== undefined,
  }));
}
/**
 * The team rules for files a research run may change (0.34, STEP2 R7): those whose paths match one
 * of them, at most 3 in about 120 tokens, the most specific first, then the newest. Every lane's
 * prompt carries them; each counts as reached once for the run, in its session (`research:<id>`).
 */
export function rulesForFiles(
  db: Db,
  items: Items,
  request: { session: string; project: string; files: string[]; now?: number },
): MemoryItem[] {
  const team = teamRuleProjects(db, request.project);
  if (!team || !request.files.length) return [];
  // A run may change thousands of files: one that a rule names is enough.
  const { found } = notesNaming(items.placed(team, 'convention'), request.files, { any: true });
  found.sort(specificFirst);
  const chosen = fitTokens(
    found.slice(0, EDIT_RULES).map((rule) => rule.item),
    (item) => itemLine(item, request.now),
    EDIT_RULE_TOKENS,
  );
  const now = request.now ?? Date.now();
  transaction(db, () => {
    for (const item of chosen) reachNote(db, request.session, item.id, 'lane', now);
  });
  return chosen;
}
