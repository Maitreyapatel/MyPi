/**
 * `mypi team review-repeats` (0.34, STEP2 R12): the review remarks a team already made more than
 * once, read with the person's own `gh`, as a starting point for team rules.
 *
 * What it reads of a review: its text, the pull request's number, the time, and for an inline
 * comment its file path. Nothing else is kept, even in memory. Nothing is written to MyPi's memory
 * or sent anywhere, unless the person says yes to a rule in a terminal; that rule takes the path of
 * `mypi remember --team --paths`. Finding "the same remark" uses words, never a model.
 */
import { execFile } from 'node:child_process';
import { projectIdentity, remoteOf } from '@mypi/memory';
import { LIMITS, pathsProblem, staysYours, truncate, UserError, withoutHidden } from '@mypi/shared';
import type { Cli } from './cli.js';

const DAY = 86_400_000;
/** Two remarks on different pull requests this close together count as said again. */
export const REPEAT_DAYS = 30;
/** How many of the most repeated remarks are shown, and offered as rules. */
export const TOP = 10;
const PER_PAGE = 100;
/** Pages read of each list at most: 3,000 pull requests or inline comments. */
const MAX_PAGES = 30;

/** One remark: a paragraph or list item of a review's summary, or one inline comment. */
export interface Remark {
  text: string;
  pull: number;
  at: number;
  /** The file an inline comment was made on; null for a review's summary. */
  path: string | null;
}

// ---- Words -------------------------------------------------------------------------------------

/** Words that say nothing about what a remark asks for. */
const FILLER = new Set(
  (
    'a an the and or but if then so of to in on at by for with from as into onto about than ' +
    'this that these those it its is are was were be been being am do does did have has had ' +
    'i we you he she they me us our ours your yours my their them his her ' +
    'can could should would will shall may might must please here there also just maybe perhaps ' +
    'think guess let lets like some any very really too still nit nits nitpick ' +
    'which who whom whose when where how im youre thats whats theres'
  ).split(' '),
);
/** Thanks and approval: a remark made only of these is not one to repeat as a rule. */
const ACK = (
  'lgtm sgtm thanks thank nice good great looks look done fixed fix ok okay approve approved ' +
  'ship cool perfect awesome agree yes yep sure catch makes make sense work works same above ' +
  'again comment see previous thing things'
).split(' ');

/** A double consonant at the end, as in "resett", becomes one; "add", "pass" and "call" stay. */
const single = (word: string) =>
  word.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(word) && !/(ll|ss|zz|ff)$/.test(word)
    ? word.slice(0, -1)
    : word;
/**
 * A word's plain form, so "tests", "testing" and "tested" are one word: plurals, -ing and -ed go,
 * then a last "e" ("use", "uses", "used" and "using" are all "us"). Words with digits stay.
 */
export function wordStem(word: string): string {
  if (/\d/.test(word)) return word;
  let s = word;
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (/(ss|x|z|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !/(ss|us|is)$/.test(s)) s = s.slice(0, -1);
  if (s.length >= 5 && s.endsWith('ing')) s = single(s.slice(0, -3));
  else if (s.length >= 4 && s.endsWith('ed') && !s.endsWith('eed')) s = single(s.slice(0, -2));
  if (s.length >= 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}
const ACKS = new Set(ACK.map(wordStem));

/**
 * The words of a remark, each once: case, spaces and punctuation go, and so do filler words. Code
 * in backticks stays one word, as written. Code blocks, quoted lines and links are left out.
 */
export function remarkWords(text: string): string[] {
  const words = new Set<string>();
  const prose = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/`([^`\n]+)`/g, (_, code: string) => {
      const kept = code.trim().replace(/\s+/g, ' ');
      if (kept) words.add(`\`${kept}\``);
      return ' ';
    });
  for (const word of prose
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}]+/u))
    if (word.length > 1 && !FILLER.has(word)) words.add(wordStem(word));
  return [...words];
}
/** A remark worth grouping: at least two words, and not only thanks or approval. */
const worthGrouping = (words: string[]) =>
  words.length >= 2 && words.some((word) => !ACKS.has(word));

/**
 * The grouping rule: two remarks say the same when at least 3 in 5 of their words are shared, as
 * 2 × shared ÷ (words in one + words in the other) ≥ 0.6. Whole numbers, so 0.6 is exact.
 */
export function sameWords(a: readonly string[], b: readonly string[]): boolean {
  const other = new Set(b);
  const shared = a.filter((word) => other.has(word)).length;
  return a.length + b.length > 0 && 5 * 2 * shared >= 3 * (a.length + b.length);
}
export const sameRemark = (a: string, b: string) => sameWords(remarkWords(a), remarkWords(b));

// ---- Remarks from GitHub's answers ---------------------------------------------------------------

/** A list marker at the start of a line: `-`, `*`, `+` or `1.`. */
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
/**
 * The remarks in a review's text. A summary gives one remark per paragraph or list item; an inline
 * comment is one remark. Quoted lines and lines for MyPi (`/mypi …`) are left out, and a character
 * that could steer a terminal becomes a space.
 */
export function remarksIn(body: unknown, kind: 'summary' | 'inline'): string[] {
  if (typeof body !== 'string') return [];
  const items: string[][] = [[]];
  let code = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = withoutHidden(raw).trimEnd();
    if (/^\s*```/.test(line)) code = !code;
    else if (!code && (/^\s*>/.test(line) || /^\s*\/mypi\b/i.test(line))) continue;
    if (kind === 'summary' && !code) {
      if (!line.trim()) {
        items.push([]);
        continue;
      }
      if (ITEM.test(line)) {
        items.push([line.replace(ITEM, '')]);
        continue;
      }
    }
    items.at(-1)!.push(line);
  }
  return items.map((lines) => lines.join('\n').trim()).filter(Boolean);
}
/** A remark's first line, as the printout and a rule show it. */
export function firstLine(text: string): string {
  let code = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) code = !code;
    else if (!code && line.trim()) return line.replace(ITEM, '').trim().replace(/\s+/g, ' ');
  }
  return text.trim().replace(/\s+/g, ' ');
}
type Json = Record<string, unknown>;
const list = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter((v): v is Json => !!v && typeof v === 'object') : [];
const time = (value: unknown) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
/** GitHub's own apps and other bots: their remarks are not a reviewer's. */
const bot = (user: unknown) => {
  const u = (user ?? {}) as { type?: unknown; login?: unknown };
  return u.type === 'Bot' || (typeof u.login === 'string' && /\[bot\]$/i.test(u.login));
};
/** A file path from GitHub, when it is a plain path inside the repository. */
const filePath = (value: unknown) =>
  typeof value === 'string' && value && !pathsProblem([value]) ? value : null;

/** Reads one page of GitHub's API: what `gh api PATH` prints, as JSON. */
export type GhApi = (path: string) => Promise<unknown>;

/** Run `f` on each item, `width` at a time. */
async function inTurn<T>(items: T[], width: number, f: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) await f(items[next++]!);
    }),
  );
}
/**
 * The remarks of the last `days` days on `repo` (OWNER/NAME): review summaries and inline review
 * comments, without replies and bots. `cut` says a list was longer than MyPi reads.
 */
export async function readRemarks(repo: string, days: number, gh: GhApi, now = Date.now()) {
  const since = now - days * DAY;
  const remarks: Remark[] = [];
  let cut = false;
  /** Pages of a list, newest first, until one ends or reaches the window's start. */
  const pages = async (path: string, at: string, each: (item: Json) => void) => {
    for (let page = 1; ; page++) {
      const items = list(await gh(`${path}&per_page=${PER_PAGE}&page=${page}`));
      const inside = items.filter((item) => (time(item[at]) ?? 0) >= since);
      inside.forEach(each);
      if (items.length < PER_PAGE || inside.length < items.length) return;
      if (page === MAX_PAGES) return void (cut = true);
    }
  };
  // Inline comments, newest first. A reply is an answer in a thread, not a new remark.
  await pages(
    `repos/${repo}/pulls/comments?sort=created&direction=desc&since=${new Date(since).toISOString()}`,
    'created_at',
    (c) => {
      const pull = /\/pulls\/(\d+)$/.exec(String(c.pull_request_url ?? ''));
      if (!pull || c.in_reply_to_id || bot(c.user)) return;
      for (const text of remarksIn(c.body, 'inline'))
        remarks.push({
          text,
          pull: Number(pull[1]),
          at: time(c.created_at)!,
          path: filePath(c.path),
        });
    },
  );
  // Each pull request changed in the window, then its reviews' summaries.
  const pulls: number[] = [];
  await pages(`repos/${repo}/pulls?state=all&sort=updated&direction=desc`, 'updated_at', (p) => {
    if (Number.isInteger(p.number)) pulls.push(p.number as number);
  });
  await inTurn(pulls, 4, async (pull) => {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const reviews = list(
        await gh(`repos/${repo}/pulls/${pull}/reviews?per_page=${PER_PAGE}&page=${page}`),
      );
      for (const r of reviews) {
        const at = time(r.submitted_at);
        if (at === null || at < since || bot(r.user)) continue;
        for (const text of remarksIn(r.body, 'summary'))
          remarks.push({ text, pull, at, path: null });
      }
      if (reviews.length < PER_PAGE) break;
    }
  });
  return { remarks, cut };
}

// ---- Groups --------------------------------------------------------------------------------------

export interface RemarkGroup {
  /** The first remark said: the one each other remark of the group was compared with. */
  example: Remark;
  remarks: Remark[];
  /** How many pull requests it was made on. */
  pulls: number;
  /** Made on two pull requests within `REPEAT_DAYS` days of each other. */
  soon: boolean;
}
/**
 * Group remarks that say the same, oldest first: each joins the group whose first remark it is
 * most like (`sameWords`), else starts one. Only first remarks are compared, so groups never
 * drift through a chain of near matches. Remarks too short, or only thanks, stay out.
 */
export function groupRemarks(remarks: Remark[]): RemarkGroup[] {
  const sorted = [...remarks].sort(
    (a, b) => a.at - b.at || a.pull - b.pull || (a.text < b.text ? -1 : 1),
  );
  const groups: { words: string[]; remarks: Remark[] }[] = [];
  const byWord = new Map<string, number[]>();
  for (const remark of sorted) {
    const words = remarkWords(remark.text);
    if (!worthGrouping(words)) continue;
    let best = -1;
    let score = 0;
    for (const g of new Set(words.flatMap((w) => byWord.get(w) ?? []))) {
      const other = groups[g]!.words;
      if (!sameWords(words, other)) continue;
      const shared = words.filter((w) => other.includes(w)).length / (words.length + other.length);
      if (shared > score) [best, score] = [g, shared];
    }
    if (best >= 0) {
      groups[best]!.remarks.push(remark);
      continue;
    }
    groups.push({ words, remarks: [remark] });
    for (const w of words) byWord.set(w, [...(byWord.get(w) ?? []), groups.length - 1]);
  }
  return groups.map(({ remarks: list }) => ({
    example: list[0]!,
    remarks: list,
    pulls: new Set(list.map((r) => r.pull)).size,
    soon: list.some((a, i) =>
      list.slice(i + 1).some((b) => b.pull !== a.pull && b.at - a.at <= REPEAT_DAYS * DAY),
    ),
  }));
}
/**
 * Where a rule from these remarks applies: the folder all its inline comments' files share, as
 * `tests/`. Null when none was inline, or they share no folder: it then applies everywhere.
 */
export function commonFolder(paths: (string | null)[]): string | null {
  const folders = paths.filter((p): p is string => !!p).map((p) => p.split('/').slice(0, -1));
  if (!folders.length) return null;
  let common = folders[0]!;
  for (const folder of folders.slice(1)) {
    let i = 0;
    while (i < common.length && common[i] === folder[i]) i++;
    common = common.slice(0, i);
  }
  const pattern = `${common.join('/')}/`;
  return common.length && !pathsProblem([pattern]) ? pattern : null;
}

export interface Repeats {
  repo: string;
  days: number;
  remarks: number;
  pulls: number;
  /** Remarks made on more than one pull request. */
  repeated: number;
  /** Of those, the ones made on two of them within `REPEAT_DAYS` days. */
  soon: number;
  /** The remarks made on more than one pull request, most often first (`TOP` at most). */
  top: RemarkGroup[];
  cut: boolean;
}
export function repeatsOf(repo: string, days: number, remarks: Remark[], cut = false): Repeats {
  const groups = groupRemarks(remarks);
  const latest = (g: RemarkGroup) => g.remarks.at(-1)!.at;
  const repeated = groups.filter((g) => g.pulls > 1);
  return {
    repo,
    days,
    remarks: groups.reduce((n, g) => n + g.remarks.length, 0),
    pulls: new Set(groups.flatMap((g) => g.remarks.map((r) => r.pull))).size,
    repeated: repeated.length,
    soon: repeated.filter((g) => g.soon).length,
    top: repeated
      .sort(
        (a, b) => b.remarks.length - a.remarks.length || b.pulls - a.pulls || latest(b) - latest(a),
      )
      .slice(0, TOP),
    cut,
  };
}
const times = (n: number) => (n === 1 ? 'once' : `${n} times`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** How often, on how many pull requests: "3 times on 2 pull requests". */
const said = (g: RemarkGroup) => `${times(g.remarks.length)} on ${plural(g.pulls, 'pull request')}`;
/**
 * How many remarks were made on more than one pull request, and how many of those within 30 days:
 * the same groups the list shows.
 */
function againLine(r: Repeats) {
  if (!r.repeated) return 'No remark was made on more than one pull request.';
  if (r.repeated === 1)
    return `1 remark was made on more than one pull request, ${r.soon ? `within ${REPEAT_DAYS} days` : `over ${REPEAT_DAYS} days apart`}.`;
  return `${r.repeated} remarks were made on more than one pull request; ${r.soon} of them within ${REPEAT_DAYS} days.`;
}
/** The printout: what was read, how many were said again, then the top groups. */
export function repeatsLines(r: Repeats): string[] {
  if (!r.remarks) return [`No review remarks on ${r.repo} in the last ${r.days} days.`];
  const lines = [
    `Read ${plural(r.remarks, 'review remark')} on ${plural(r.pulls, 'pull request')} of ${r.repo}, from the last ${r.days} days.`,
    ...(r.cut ? ['That is as far as MyPi reads; older ones were left out.'] : []),
    againLine(r),
  ];
  if (!r.top.length) return lines;
  return [
    ...lines,
    '',
    'Said most often:',
    ...r.top.map((g) => `  ${said(g)}: ${truncate(firstLine(g.example.text), 90)}`),
  ];
}

// ---- The command -------------------------------------------------------------------------------

/** `gh api PATH` with the person's own `gh`, as JSON; a clear sentence when it cannot. */
export const ghApi: GhApi = (path) =>
  new Promise((resolve, reject) =>
    execFile(
      'gh',
      ['api', path],
      {
        maxBuffer: 256 * 1024 * 1024,
        timeout: 120_000,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        if (!error) {
          try {
            return resolve(stdout.trim() ? JSON.parse(stdout) : []);
          } catch {
            return reject(new UserError('`gh api` answered with something other than JSON.'));
          }
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return reject(
            new UserError(
              "Install GitHub's `gh` command and sign in with `gh auth login`, then run this again.",
            ),
          );
        const message = String(stderr);
        if (error.code === 4 || /gh auth login|HTTP 401|Bad credentials/i.test(message))
          return reject(
            new UserError('Sign in to GitHub with `gh auth login`, then run this again.'),
          );
        const first = message.trim().split('\n')[0] ?? '';
        reject(
          new UserError(
            `\`gh\` could not read the reviews${first ? `: ${truncate(first, 200)}` : '.'}`,
            /HTTP 404|Not Found/i.test(message)
              ? 'Check the repository with --repo OWNER/NAME, and that `gh` is signed in as someone who can read it.'
              : undefined,
          ),
        );
      },
    ),
  );
/** OWNER/NAME from `--repo`, or from this folder's `origin` on GitHub. */
export function repoOf(given: string | undefined, cwd: string): string {
  const named = (value: string) => {
    const repo = /^(?:(?:https?:\/\/)?github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
      value.trim(),
    )?.[1];
    // A name of dots only would be a folder of the address, not a repository.
    return repo?.split('/').some((part) => /^\.+$/.test(part)) ? undefined : repo;
  };
  if (given) {
    const repo = named(given);
    if (!repo)
      throw new UserError(`"${given}" is not a repository.`, 'Give it as --repo OWNER/NAME.');
    return repo;
  }
  const remote = remoteOf(cwd);
  const repo = remote?.startsWith('github.com/') ? named(remote) : undefined;
  if (!repo)
    throw new UserError(
      "This folder's origin is not on GitHub.",
      'Run this in a clone of the repository, or name it with --repo OWNER/NAME.',
    );
  return repo;
}
const terminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
interface TeamStatus {
  projects: { project: string; personal: boolean; workspace: string | null }[];
  workspaces: { id: string; name: string }[];
}

/**
 * `mypi team review-repeats [--repo OWNER/NAME] [--days 90] [--handbook [TEAM]]`. In a terminal,
 * each repeated remark can become a rule in this repository's project (STEP2 R4), saved as
 * `mypi remember --project --paths` saves one; with `--handbook`, in the team's handbook instead.
 */
export async function reviewRepeats(cli: Cli, gh: GhApi = ghApi) {
  const cwd = process.cwd();
  const repo = repoOf(cli.flag('repo'), cwd);
  const days = Number(cli.flag('days') ?? 90);
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new UserError('Give --days a whole number of days, from 1 to 365.');
  const { remarks, cut } = await readRemarks(repo, days, gh);
  const found = repeatsOf(repo, days, remarks, cut);
  cli.out(repeatsLines(found).join('\n'));
  if (!found.top.length) return;
  if (!terminal())
    return cli.out(
      [
        '',
        'Nothing from these reviews was kept or sent.',
        `To make these team rules, run \`${cli.command} team review-repeats\` yourself in a terminal.`,
      ].join('\n'),
    );
  const handbook = cli.flags.values.get('handbook');
  // A pattern such as `tests/` means a folder of one repository: the rule goes to its project, and
  // only a clone of that repository knows which project that is.
  const here = projectIdentity(cwd);
  if (handbook === undefined && here.remote !== `github.com/${repo.toLowerCase()}`)
    return cli.out(
      [
        '',
        'Nothing from these reviews was kept or sent.',
        `To make rules for ${repo}, run this in its clone; --handbook makes rules for every repository of your team.`,
      ].join('\n'),
    );
  cli.out('\nNothing is kept or sent unless you say yes.');
  let team: string | undefined;
  let saved = 0;
  for (const group of found.top) {
    const text = truncate(firstLine(group.example.text), LIMITS.noteText);
    // A handbook rule applies in every repository of the team, so a folder would mean nothing.
    const folder = handbook === undefined ? commonFolder(group.remarks.map((r) => r.path)) : null;
    const where =
      handbook !== undefined
        ? 'In the handbook it applies to every repository.'
        : folder
          ? `It would apply to ${folder}, where it was said.`
          : `It would apply everywhere in ${here.name}.`;
    cli.out(['', text, `  Said ${said(group)}. ${where}`].join('\n'));
    const question =
      handbook === undefined
        ? `Make this a rule for ${here.name}?`
        : 'Make this a rule for every repository of your team?';
    if (!(await cli.confirm(question, false))) continue;
    const keep = (id: number) => `keep it back with \`${cli.command} memory private ${id}\`.`;
    if (handbook !== undefined) {
      // The same as `mypi remember --team`, without paths.
      const made = await cli.call<{
        item: { id: number };
        team: { name: string };
        looksPersonal?: boolean;
      }>('/team/handbook/add', {
        text,
        cwd,
        ...(typeof handbook === 'string' ? { team: handbook } : {}),
      });
      cli.out(
        `Saved #${made.item.id} to ${made.team.name}'s handbook, for every repository. ${
          made.looksPersonal
            ? staysYours(made.item.id, cli.command)
            : `It reaches ${made.team.name} in a few minutes; ${keep(made.item.id)}`
        }`,
      );
    } else {
      // The same as `mypi remember --project --paths …` in this repository.
      const item = await cli.call<{
        id: number;
        projectName?: string | null;
        looksPersonal?: boolean;
      }>('/memory/save', {
        text,
        cwd,
        kind: 'project',
        type: 'convention',
        ...(folder ? { paths: [folder] } : {}),
      });
      team ??= await teamOf(cli, here.id);
      const name = item.projectName ?? here.name;
      cli.out(
        `Saved #${item.id} to ${name}${folder ? `, for ${folder}` : ''}. ${
          item.looksPersonal
            ? staysYours(item.id, cli.command)
            : team
              ? `It reaches ${team} in a few minutes; ${keep(item.id)}`
              : `Only you have it until you share ${name} with a team: \`${cli.command} team share\`.`
        }`,
      );
    }
    saved++;
  }
  cli.out(
    saved
      ? `\nSaved ${saved === 1 ? '1 rule' : `${saved} rules`}. Nothing else from these reviews was kept or sent.`
      : '\nNothing from these reviews was kept or sent.',
  );
}
/** The name of the team a project is shared with, or '' when it is not shared with one. */
async function teamOf(cli: Cli, project: string) {
  const status = await cli.call<TeamStatus>('/team/status').catch(() => null);
  const row = status?.projects.find((p) => p.project === project && !p.personal);
  if (!row) return '';
  return status!.workspaces.find((w) => w.id === row.workspace)?.name ?? 'the team';
}
