import {
  evidenceProblem,
  withoutHidden,
  type Evidence,
  type EvidenceCheck,
  type EvidenceCheckKind,
  type EvidenceFile,
  type EvidenceGap,
  type EvidenceMeasure,
  type EvidenceV1,
} from './evidence.js';

/**
 * The evidence card (0.33, STEP1 E2, E3): the markdown a computer prints with `mypi evidence
 * --print` and a server posts on a pull request, rendered from an `EvidenceV1` or (0.34) an
 * `EvidenceV2` record.
 *
 * Servers vendor this file and render with it, so it is pure: no clock, no locale, no
 * environment, and nothing imported from outside this package. The same input gives the same
 * text everywhere.
 *
 * Nothing from a record becomes anything but plain text on GitHub. Commands, paths, commits,
 * branches and run names go in code spans. Every other string is escaped for markdown and HTML,
 * and cannot form a mention, a reference, a link, an image, a table cell or a new line.
 */

/** What is known about the code in the pull request now. */
export type CardNow =
  /**
   * The author's computer: the commit checked out now (null when there is none), the files
   * changed against the base now with their content ids (200 at most, in path order), and
   * how many changed in all.
   */
  | { by: 'computer'; head: string | null; files: EvidenceFile[]; total: number }
  /** The server: the pull request's newest commit, and how many commits follow the covered one. */
  | { by: 'server'; head: string; after: number | null }
  /** Nothing is known: judge the record alone. */
  | { by: 'record' };

export interface CardView {
  now: CardNow;
  /** A session's card shows the pull request's title. Null when there is none yet. */
  title: string | null;
  /** The pull request's number, for the repeat line. Null when there is none yet. */
  pr: number | null;
  /**
   * How "Relied on" shows the team's notes: `lines` (first line and author) or `count`
   * ("Relied on 3 team notes"). A card anyone can read gets `count` (E6).
   */
  notes: 'lines' | 'count';
}

export type CardStatus = 'complete' | 'partial' | 'none';
/**
 * Why a card reads as it does, as codes. `none` has `no-check` or `no-pass` first; every other
 * code makes a card partial.
 */
export type CardWhy =
  /** No check ran, and there is no measured result. */
  | 'no-check'
  /** Checks ran, but none passed (their results failed or are unknown), and nothing was measured. */
  | 'no-pass'
  /** A check's newest result is failed. */
  | 'failed'
  /** A changed file differs from what the check covered, or changed and the check never saw it. */
  | 'files-changed'
  /** Too many files changed to compare one by one, and the covered commit is not the one now. */
  | 'files-uncounted'
  /** The pull request's newest commit is not the covered one. */
  | 'commits-after'
  /** The check covered changes that were not committed: no commit can be matched to them. */
  | 'uncommitted'
  /** A session edited a file after its last passing check. */
  | 'edited-after'
  /** A run's result was not confirmed: not confirmed, worse, incomplete, or never measured again. */
  | 'unconfirmed';
export interface CardVerdict {
  status: CardStatus;
  /** Codes, most important first. */
  why: CardWhy[];
}

/** The most characters a card may have: a GitHub comment holds 65 536. */
export const CARD_LIMIT = 60_000;
/** The first line of every card: how a server finds its comment on a pull request. */
export const CARD_MARKER = '<!-- mypi-evidence v1 -->';
/** Opens the HTML comment at the end of a card that holds the record. */
const RECORD_OPEN = '<!-- mypi-evidence-record';

// ---------------------------------------------------------------------------------------------
// Numbers, dates and units, without a locale.

/** A plain decimal from the digits `toPrecision` gives ("1.23e-7", "412.0"), with no exponent. */
function decimal(written: string): string {
  const parts = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(written);
  if (!parts) return written;
  const digits = `${parts[1]}${parts[2] ?? ''}`;
  const point = parts[1]!.length + Number(parts[3] ?? 0);
  const whole =
    point <= 0
      ? '0'
      : digits
          .slice(0, point)
          .padEnd(point, '0')
          .replace(/^0+(?=\d)/, '');
  const fraction = (
    point < 0 ? '0'.repeat(-point) + digits : digits.slice(Math.max(point, 0))
  ).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
/** Thousands apart by commas: 1234567.5 → 1,234,567.5. */
const grouped = (plain: string) => {
  const [whole = '', fraction] = plain.split('.');
  const out = whole.replace(/\B(?=(\d{3})+$)/g, ',');
  return fraction ? `${out}.${fraction}` : out;
};
/** A number at this many significant digits, but never fewer than its whole part has. */
function numberAt(value: number, digits: number): string {
  if (!Number.isFinite(value)) return '—';
  // Negative zero, and zero, read "0".
  if (value === 0) return '0';
  const abs = Math.abs(value);
  // A double holds 17 significant digits: past them a whole number reads as zeros, not noise.
  const whole = abs >= 1000 ? Math.floor(Math.log10(abs)) + 1 : 0;
  const plain = decimal(abs.toPrecision(Math.min(17, Math.max(digits, whole))));
  if (/^0(?:\.0*)?$/.test(plain)) return '0';
  return `${value < 0 ? '−' : ''}${grouped(plain)}`;
}
/**
 * A number as a card writes it: 3 significant digits, never fewer than its whole part has, with
 * commas between thousands and a minus sign (−). No exponent and no locale: "1,235", "0.000123".
 */
export const cardNumber = (value: number) => numberAt(value, 3);
/** Numbers read side by side: each as `cardNumber` says it, with more digits where two would read the same. */
export function cardNumbers(values: readonly (number | null)[]): (string | null)[] {
  const known = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return values.map((value) => {
    if (value === null) return null;
    let digits = 3;
    while (
      digits < 17 &&
      known.some((other) => other !== value && numberAt(other, digits) === numberAt(value, digits))
    )
      digits++;
    return numberAt(value, digits);
  });
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A day as a card writes it, in UTC: "3 Nov 2026". Worked out from the number, without a clock. */
export function cardDate(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  // Days since 1970-01-01 to a civil date (H. Hinnant's algorithm).
  const z = Math.floor(ms / 86_400_000) + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return `${day} ${MONTHS[month - 1]} ${yoe + era * 400 + (month <= 2 ? 1 : 0)}`;
}
/** The unit a metric's name ends in: `test_seconds` → s. */
function unitOf(metric: string | null): string {
  const unit = /(?:^|[_\s.-])(ms|s|sec|seconds|us|ns|kb|mb|gb|bytes|pct|percent)$/i.exec(
    metric ?? '',
  )?.[1];
  if (!unit) return '';
  const lower = unit.toLowerCase();
  if (lower === 'pct' || lower === 'percent') return '%';
  if (lower === 'sec' || lower === 'seconds') return 's';
  return ['kb', 'mb', 'gb'].includes(lower) ? lower.toUpperCase() : lower;
}
const UNIT_WORDS: Record<string, string> = {
  s: 'seconds',
  ms: 'milliseconds',
  us: 'microseconds',
  ns: 'nanoseconds',
  KB: 'KB',
  MB: 'MB',
  GB: 'GB',
  bytes: 'bytes',
  '%': 'percent',
};
const withUnit = (written: string, unit: string) =>
  unit === '%' ? `${written}%` : unit ? `${written} ${unit}` : written;

// ---------------------------------------------------------------------------------------------
// Escaping: every string from a record is plain text on GitHub.

const ZW = '\u200b';
/**
 * One line: control characters and line breaks become spaces, and the marks that hide or turn
 * text around are dropped (`withoutHidden`, the rule `evidenceProblem` keeps). Runs of space
 * become one space.
 */
function oneLine(value: unknown): string {
  return withoutHidden(String(value ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
}
/** At most `max` characters, the last one an ellipsis when it was cut. */
function cut(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max
    ? value
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}
/** Characters markdown or HTML would read as anything but text, wherever they are. */
const MARKDOWN = /[\\`*_[\]<>|~&$#]/g;
/**
 * Text for any place in a card's markdown: a table cell, a list item, a sentence. On one line,
 * with markdown and HTML escaped. A zero-width space goes where GitHub would otherwise make a
 * mention or a team mention (`@`), a reference (`#12`, `GH-12`, a commit's id), an emoji, or a
 * link (`https://`, `www.`, whatever comes before them). Text that starts a list item (`start`) cannot start a list in it.
 * Exported (0.34): a server escapes a rule's words in its reply exactly as the card does (K2).
 */
export function escapeText(value: string, start = false): string {
  const broken = value
    .replace(/@/g, `@${ZW}`)
    .replace(/#/g, `#${ZW}`)
    .replace(/(?<![a-z\d])(gh)-(?=\d)/gi, `$1-${ZW}`)
    .replace(/:(?=\/\/)/g, `:${ZW}`)
    .replace(/(www)\./gi, `$1${ZW}.`)
    .replace(/:(?=[\w+-]+:)/g, `:${ZW}`)
    .replace(/[0-9a-f]{7,}/gi, (run) =>
      /\d/.test(run) ? run.replace(/.{6}(?=.)/g, `$&${ZW}`) : run,
    );
  const escaped = broken.replace(MARKDOWN, '\\$&');
  return start ? escaped.replace(/^([-+])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2') : escaped;
}
/**
 * A command, path, commit, branch or run name in a code span: on one line, with a fence longer
 * than any run of backticks inside. In a table cell a pipe is escaped, as GitHub reads it there.
 */
function codeSpan(value: string, cell = false): string {
  // A backslash just before a pipe gets a zero-width space after it, so no reader takes `\\|` as
  // an escaped backslash and the cell's end (0.33).
  const content = cell ? value.replace(/\\(?=\|)/g, `\\${ZW}`).replace(/\|/g, '\\|') : value;
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = content.startsWith('`') || content.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${content}${pad}${fence}`;
}

// ---------------------------------------------------------------------------------------------
// The status.

const short = (commit: string) => commit.slice(0, 7);
const sameCommit = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
/** The paths whose content differs between what a check covered and the code now, in path order. */
function differing(covered: EvidenceFile[], now: EvidenceFile[]): string[] {
  const before = new Map(covered.map((f) => [f.path, f.id]));
  const after = new Map(now.map((f) => [f.path, f.id]));
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths]
    .filter((path) => before.get(path) !== after.get(path))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
/** A list that was cut short cannot show, file by file, that nothing else changed. */
const cutShort = (e: Evidence, now: CardNow) =>
  now.by === 'computer' && (e.covers.files.length < e.covers.total || now.files.length < now.total);
/**
 * The changed files a check did not see as they are now, in path order: on the author's computer
 * only, and only when both lists are whole. Empty when nothing differs or nobody can compare.
 */
export function uncoveredFiles(e: Evidence, now: CardNow): string[] {
  if (now.by !== 'computer' || cutShort(e, now)) return [];
  return differing(e.covers.files, now.files);
}
/** A run measured its result: it kept a change, or measured it again at the end. */
const measured = (e: Evidence) =>
  e.source === 'run' &&
  e.measure !== null &&
  (e.measure.verdict !== null || (e.checks.length > 0 && e.measure.best !== null));

/**
 * The card's one word (STEP1 E2), and why.
 * - none: no check passed and nothing was measured. An unknown result is not a pass.
 * - partial: a check failed; the code differs from what was checked (files on the author's
 *   computer, commits on the server); a session edited a file after its last passing check; or a
 *   run's result was not confirmed.
 * - complete: a check passed, or a result was confirmed, on exactly this code.
 */
export function cardStatus(e: Evidence, now: CardNow): CardVerdict {
  const passed = e.checks.filter((c) => c.result === 'passed');
  const failed = e.checks.some((c) => c.result === 'failed');
  if (!passed.length && !measured(e))
    return {
      status: 'none',
      why: [e.checks.length ? 'no-pass' : 'no-check', ...(failed ? ['failed' as const] : [])],
    };
  const why: CardWhy[] = [];
  if (failed) why.push('failed');
  if (now.by === 'computer') {
    if (cutShort(e, now)) {
      // A cut list can never show it file by file: only the very commit does.
      if (!sameCommit(e.covers.commit, now.head)) why.push('files-uncounted');
    } else if (differing(e.covers.files, now.files).length) why.push('files-changed');
  } else if (now.by === 'server') {
    if (e.covers.commit === null) why.push('uncommitted');
    else if (!sameCommit(e.covers.commit, now.head)) why.push('commits-after');
  }
  if (passed.length && !passed.some((c) => c.afterLastEdit)) why.push('edited-after');
  if (measured(e) && e.measure!.verdict !== 'confirmed') why.push('unconfirmed');
  return { status: why.length ? 'partial' : 'complete', why };
}

// ---------------------------------------------------------------------------------------------
// The words.

/** How long a shown string may be: the record's own limits first, shorter when a card is too long. */
interface Room {
  show: number;
}
const plural = (n: number, one: string, many = `${one}s`) =>
  `${cardNumber(n)} ${n === 1 ? one : many}`;
/** "a, b and c" */
const and = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const KIND: Record<EvidenceCheckKind, string> = {
  test: 'Tests',
  bench: 'The benchmark',
  lint: 'Lint',
  types: 'The type check',
  build: 'The build',
  coverage: 'Coverage',
  other: 'A check',
};
const AGENTS: Record<string, string> = { pi: 'Pi', 'claude-code': 'Claude Code', codex: 'Codex' };
/** A table's own entry for a name from a record: `constructor` or `__proto__` is no entry (0.33). */
const known = <T>(table: Record<string, T>, name: string): T | undefined =>
  Object.hasOwn(table, name) ? table[name] : undefined;
/** Changes to the code after the check: the record's numbers are for other code. */
const MOVED: CardWhy[] = ['files-changed', 'files-uncounted', 'commits-after', 'uncommitted'];
const AGAIN = 'Run the checks again, then run `mypi evidence`.';

interface Reason {
  /** Said first, in bold on the card. */
  lead: string;
  /** Said after it on the card. */
  rest: string;
  /** Further lines on the card only. */
  more: string[];
}
/** Everything a card is written from, worked out once. */
interface Facts {
  e: Evidence;
  view: CardView;
  room: Room;
  verdict: CardVerdict;
  moved: boolean;
  unit: string;
  /** The files that differ now, for the words; all of them. */
  changed: string[];
  /** Text from the record, escaped; `start` when it starts a list item. */
  text: (value: string | null | undefined, start?: boolean) => string;
  code: (value: string | null | undefined, cell?: boolean) => string;
}

function facts(e: Evidence, view: CardView, room: Room): Facts {
  const verdict = cardStatus(e, view.now);
  const show = (value: string | null | undefined) => cut(oneLine(value), room.show);
  return {
    e,
    view,
    room,
    verdict,
    moved: verdict.why.some((w) => MOVED.includes(w)),
    unit: unitOf(e.measure?.metric ?? null),
    changed: uncoveredFiles(e, view.now),
    text: (value, start = false) => escapeText(show(value), start),
    code: (value, cell = false) => {
      const content = show(value);
      return content ? codeSpan(content, cell) : '';
    },
  };
}

function reasons(f: Facts): Reason[] {
  const { e, view, verdict } = f;
  const now = view.now;
  const out: Reason[] = [];
  const commit = e.covers.commit;
  const isRun = e.source === 'run';
  // It starts a line of its own.
  const author = e.who.person
    ? `${f.text(e.who.person, true)}’s computer`
    : 'The author’s computer';
  const failed = e.checks.filter((c) => c.result === 'failed');
  for (const why of verdict.why) {
    if (why === 'no-check')
      out.push({ lead: 'MyPi saw no check of this change.', rest: '', more: [] });
    else if (why === 'no-pass')
      out.push({
        lead: 'Checks ran, but none passed.',
        rest: e.checks.some((c) => c.result === 'unknown')
          ? ' An unknown result is not a pass.'
          : '',
        more: [],
      });
    else if (why === 'failed') {
      // A run's own check fails only with its result, which `unconfirmed` words.
      if (isRun && verdict.why.includes('unconfirmed')) continue;
      out.push(
        failed.length === 1
          ? { lead: `${f.code(failed[0]!.command)} failed.`, rest: '', more: [AGAIN] }
          : {
              lead: `${plural(failed.length, 'check')} failed:`,
              rest: ` ${and(failed.map((c) => f.code(c.command)))}.`,
              more: [AGAIN],
            },
      );
    } else if (why === 'files-changed') {
      const named = f.changed.slice(0, 5).map((path) => f.code(path));
      const rest = f.changed.length - named.length;
      out.push({
        lead: `${plural(f.changed.length, 'file')} changed after the check:`,
        rest: ` ${rest ? `${named.join(', ')} and ${cardNumber(rest)} more` : and(named)}.`,
        more: [
          isRun && commit
            ? `The numbers below are for commit ${f.code(short(commit))}, not for the code here now.`
            : 'The checks below did not see these changes.',
          AGAIN,
        ],
      });
    } else if (why === 'files-uncounted')
      out.push({
        lead: 'Too many files changed to compare them one by one.',
        rest: '',
        more: [
          commit
            ? `The check covered commit ${f.code(short(commit))}, and the code here now is not that commit.`
            : 'The check covered changes that were not committed.',
          'Commit the work, run the checks again, then run `mypi evidence`.',
        ],
      });
    else if (why === 'commits-after' && now.by === 'server' && commit) {
      const after = now.after;
      out.push({
        lead:
          after === null || after < 1
            ? 'Newer commits were pushed after the checked one.'
            : `${plural(after, 'commit')} ${after === 1 ? 'was' : 'were'} pushed after the checked one.`,
        rest: '',
        more: [
          `${isRun ? 'The numbers below are' : 'The checks below were'} for commit ${f.code(short(commit))}. The newest commit here is ${f.code(short(now.head))}.`,
          `${author} will name the changed files when it is next on.`,
        ],
      });
    } else if (why === 'uncommitted' && now.by === 'server')
      out.push({
        lead: 'The check saw changes that were not committed.',
        rest: '',
        more: [
          `MyPi’s server cannot tell whether commit ${f.code(short(now.head))} holds them.`,
          `${author} will compare them when it is next on.`,
        ],
      });
    else if (why === 'edited-after')
      out.push({
        lead: 'A file was edited after the last check that passed.',
        rest: '',
        more: [AGAIN],
      });
    else if (why === 'unconfirmed') {
      const said = {
        'not confirmed': 'The result was not confirmed when it was measured again at the end.',
        worse: 'The result measured worse when it was measured again at the end.',
        incomplete: 'The final check stopped before it finished.',
      } as const;
      const v = e.measure?.verdict;
      out.push({
        lead: v && v !== 'confirmed' ? said[v] : 'The result was not measured again at the end.',
        rest: '',
        more: oneLine(e.ref)
          ? [`To measure it again: ${f.code(`mypi research confirm ${e.ref}`)}`]
          : [],
      });
    }
  }
  return out;
}

/** "Not checked", from the gap codes: one sentence a line. */
function notChecked(f: Facts): string[] {
  const { e, view, verdict } = f;
  const lines: string[] = [];
  const now = view.now;
  if (verdict.why.includes('files-changed'))
    lines.push(
      `The code as it is now: ${plural(f.changed.length, 'file')} changed after the check.`,
    );
  else if (verdict.why.includes('files-uncounted'))
    lines.push('The code as it is now: too many files changed to compare them.');
  else if (verdict.why.includes('commits-after') && now.by === 'server')
    lines.push(
      now.after && now.after > 0
        ? `The code as it is now: ${plural(now.after, 'commit')} came after the check.`
        : 'The code as it is now: newer commits came after the check.',
    );
  else if (verdict.why.includes('uncommitted'))
    lines.push('The code as it is now: it cannot be matched to the check.');
  const has = (kind: EvidenceGap['kind']) => e.gaps.some((g) => g.kind === kind);
  const repeat =
    view.pr !== null && Number.isSafeInteger(view.pr) && view.pr > 0
      ? ` To repeat it: \`mypi evidence repeat ${view.pr}\``
      : '';
  const testsPassed = e.checks.some(
    (c) => (c.kind === 'test' || c.kind === 'coverage') && c.result === 'passed' && c.afterLastEdit,
  );
  for (const gap of e.gaps) {
    if (gap.kind === 'check-not-run') {
      const command = f.code(gap.command);
      const kind = known(KIND, gap.check) ?? KIND.other;
      lines.push(
        `${kind}${command ? ` (${command})` : ''} ${gap.check === 'coverage' ? 'was not measured' : 'did not run'} on this code.`,
      );
    } else if (gap.kind === 'result-hidden') {
      const command = f.code(gap.command);
      lines.push(
        command
          ? `The result of ${command} is unknown: the shell hid its exit code.`
          : 'A check’s result is unknown: the shell hid its exit code.',
      );
    } else if (gap.kind === 'no-opinion')
      lines.push(
        has('not-repeated')
          ? `No second opinion, and not repeated on a second computer.${repeat}`
          : 'No second opinion.',
      );
    else if (gap.kind === 'not-repeated') {
      if (!has('no-opinion')) lines.push(`Not repeated on a second computer.${repeat}`);
    } else if (gap.kind === 'no-test-change')
      lines.push(
        `No test was added or changed.${testsPassed ? ' The tests that exist passed.' : ''}`,
      );
  }
  return [...new Set(lines)];
}

/** "**Check:** `pnpm test`, in seconds, lower is better." */
function checkLine(f: Facts): string {
  const { e } = f;
  const command = f.code(e.checks[0]?.command);
  if (!command) return '';
  const m = e.measure;
  const parts = [command];
  if (f.unit) parts.push(`in ${UNIT_WORDS[f.unit]}`);
  else if (m?.metric) parts.push(`measuring ${f.text(m.metric)}`);
  if (m?.direction) parts.push(`${m.direction === 'minimize' ? 'lower' : 'higher'} is better`);
  return `**Check:** ${parts.join(', ')}.`;
}
const ending = (sentence: string) => (/[.!?…]$/.test(sentence) ? sentence : `${sentence}.`);

function runResult(f: Facts): string[] {
  const { e } = f;
  const m = e.measure;
  const out: string[] = [];
  const goal = e.goal ? `**Goal:** ${ending(f.text(e.goal))}` : '';
  const check = checkLine(f);
  if (goal || check) out.push([goal, check].filter(Boolean).join(' '));
  if (!m) return out;
  const commit = e.covers.commit;
  const [before = null, after = null] = cardNumbers([m.baseline, m.best]);
  if (before !== null && after !== null && m.baseline !== null && m.best !== null) {
    const diff = m.best - m.baseline;
    const sign = diff < 0 ? '−' : diff > 0 ? '+' : '';
    const change =
      m.baseline !== 0
        ? `${sign}${cardNumber(Math.abs((diff / Math.abs(m.baseline)) * 100))}%`
        : `${sign}${withUnit(cardNumber(Math.abs(diff)), f.unit)}`;
    out.push(
      [
        '| | Before | After | Change |',
        '|:--|--:|--:|--:|',
        `| ${m.metric ? f.text(m.metric) : 'Result'} | ${withUnit(before, f.unit)} | ${withUnit(after, f.unit)} | **${change}** |`,
      ].join('\n'),
    );
  } else if (m.line) out.push(ending(f.text(m.line)));
  const sentences: string[] = [];
  const at = commit ? f.code(short(commit)) : '';
  if (!f.moved && at) sentences.push(`Covers commit ${at}.`);
  const pairs = m.pairs ?? 0;
  if (pairs > 0)
    sentences.push(
      `Measured ${pairs === 1 ? 'once' : `${cardNumber(pairs)} times`} each, in pairs${f.moved && at ? `, on ${at}` : ''}.`,
    );
  else if (f.moved && at) sentences.push(`Measured on ${at}.`);
  const confirmed = m.verdict === 'confirmed';
  if (m.noise !== null) {
    const gain = m.baseline !== null && m.best !== null ? Math.abs(m.best - m.baseline) : null;
    const times =
      confirmed && !f.moved && gain !== null && m.noise > 0
        ? `, so the gain is ${numberAt(gain / m.noise, 2)} times the noise`
        : '';
    sentences.push(`The noise is ±${withUnit(cardNumber(m.noise), f.unit)}${times}.`);
  }
  if (m.verdict)
    sentences.push(
      confirmed
        ? f.moved
          ? '**Confirmed for that commit.**'
          : '**Confirmed.**'
        : `**${VERDICT[m.verdict]}.**`,
    );
  if (sentences.length) out.push(sentences.join(' '));
  return out;
}

const VERDICT: Record<NonNullable<EvidenceMeasure['verdict']>, string> = {
  confirmed: 'Confirmed',
  'not confirmed': 'Not confirmed',
  worse: 'Worse',
  incomplete: 'Incomplete',
};
const UNKNOWN: Record<NonNullable<EvidenceCheck['why']>, string> = {
  hidden: 'the shell hid its exit code',
  refused: 'it was refused',
  'no-result': 'no result arrived',
};
function sessionResult(f: Facts): string[] {
  const { e, view } = f;
  const out: string[] = [];
  if (view.title) out.push(`**Pull request:** ${f.text(view.title)}`);
  // One line that held several checks shows once for each: its kind tells them apart (0.33).
  const twice = (c: EvidenceCheck) => e.checks.filter((o) => o.command === c.command).length > 1;
  if (e.checks.length)
    out.push(
      [
        '| Check | Result | When |',
        '|:--|:--|:--|',
        ...e.checks.map(
          (c) =>
            `| ${twice(c) ? `${known(KIND, c.kind) ?? KIND.other}: ` : ''}${f.code(c.command, true)} | ${c.result} | ${
              c.result === 'unknown'
                ? (known(UNKNOWN, c.why ?? 'no-result') ?? UNKNOWN['no-result'])
                : c.afterLastEdit
                  ? 'after the last edit'
                  : 'before the last edit'
            } |`,
        ),
      ].join('\n'),
    );
  if (!e.checks.some((c) => c.result === 'passed')) return out;
  const n = e.covers.total;
  const commit = e.covers.commit ? f.code(short(e.covers.commit)) : '';
  if (f.moved)
    out.push(`The checks saw ${plural(n, 'changed file')}${commit ? ` at commit ${commit}` : ''}.`);
  else if (n > 0)
    out.push(
      `Covers ${n > 1 && e.covers.files.length === n ? 'all ' : ''}${plural(n, 'changed file')}${
        commit ? `, exactly as they are in commit ${commit}` : ''
      }.`,
    );
  else if (commit) out.push(`Covers commit ${commit}.`);
  return out;
}

const TRIED: Record<'kept' | 'rejected', string> = { kept: 'kept', rejected: 'broke' };
function triedPart(f: Facts): string[] {
  const { e, verdict } = f;
  const attempts = Math.max(e.attempts, e.tried.length);
  if (!attempts) return [];
  const m = e.measure;
  const word = (t: EvidenceV1['tried'][number]) => {
    if (t.result !== 'discarded') return TRIED[t.result];
    const base = m?.baseline ?? null;
    if (t.measured === null || base === null || !m?.direction) return 'not kept';
    const worse = m.direction === 'minimize' ? t.measured > base : t.measured < base;
    return worse ? 'worse' : 'no real gain';
  };
  const value = (v: number | null) => (v === null ? '—' : withUnit(cardNumber(v), f.unit));
  const lines = [
    `<details${verdict.status === 'complete' ? ' open' : ''}><summary><b>Also tried:</b> ${plural(attempts, 'change')}, ${cardNumber(e.kept)} kept</summary>`,
  ];
  // Of a check that passes or fails there are no numbers.
  const numbers = e.tried.some((t) => t.expected !== null || t.measured !== null);
  if (e.tried.length && numbers)
    lines.push(
      '',
      '| Change | Expected | Measured | Result |',
      '|:--|--:|--:|:--|',
      ...e.tried.map(
        (t) => `| ${f.text(t.change)} | ${value(t.expected)} | ${value(t.measured)} | ${word(t)} |`,
      ),
    );
  else if (e.tried.length)
    lines.push(
      '',
      '| Change | Result |',
      '|:--|:--|',
      ...e.tried.map((t) => `| ${f.text(t.change)} | ${word(t)} |`),
    );
  if (attempts > e.tried.length)
    lines.push('', `${plural(attempts - e.tried.length, 'more attempt')} not listed.`);
  lines.push('', '</details>');
  return [lines.join('\n')];
}

/** An agent's or a model's name: Claude Code and Codex by their names, any other as written. */
function modelName(f: Facts, model: string): string {
  const [first = '', ...rest] = model.split('/');
  const label = known(AGENTS, first);
  if (!label) return f.text(model);
  const tail = rest.join('/');
  return tail && tail !== 'default' ? `${label}, ${f.text(tail)}` : label;
}

function opinionPart(f: Facts): string[] {
  const o = f.e.opinion;
  if (!o) return [];
  const said = {
    pass: 'agrees',
    fail: 'disagrees',
    error: 'could not give one',
    kept: 'disagrees, and the change was kept over its objection',
  }[o.verdict];
  const commit = o.commit ? f.code(short(o.commit)) : '';
  const where = !commit
    ? ''
    : f.moved
      ? `, for ${commit}`
      : !sameCommit(o.commit, f.e.covers.commit)
        ? `, on commit ${commit}`
        : '';
  const unread = f.verdict.why.includes('files-changed')
    ? ` It has not read the ${plural(f.changed.length, 'changed file')}.`
    : f.verdict.why.includes('commits-after')
      ? ' It has not read the later commits.'
      : '';
  return [
    [
      `**Second opinion**${o.model ? ` (${modelName(f, o.model)})` : ''}: ${said}${where}.${unread}`,
      ...o.reasons.map((reason) => `- ${f.text(reason, true)}`),
    ].join('\n'),
  ];
}

function reliedPart(f: Facts): string[] {
  const { e, view } = f;
  const shared = e.relied.shared;
  const all = shared.length + e.relied.private;
  if (!all) return [];
  if (view.notes === 'count') {
    const team =
      shared.length === 0
        ? ''
        : shared.length === all
          ? all === 1
            ? ', shared with the team'
            : ', all shared with the team'
          : `, ${cardNumber(shared.length)} of them shared with the team`;
    return [`**Relied on** ${plural(all, 'note')} from MyPi’s memory${team}.`];
  }
  const counts = [
    ...(shared.length ? [plural(shared.length, 'team note')] : []),
    ...(e.relied.private ? [plural(e.relied.private, 'private note')] : []),
  ];
  return [
    [
      `**Relied on:** ${counts.join(' and ')}.`,
      ...shared.map((note) => {
        const by = note.author ? ` ${f.text(note.author)}` : '';
        const at = note.at !== null ? `${by ? ',' : ''} ${cardDate(note.at)}` : '';
        return `- “${f.text(note.text)}”${by}${at}`;
      }),
    ].join('\n'),
  ];
}

const REPEAT_VERDICT: Record<EvidenceV1['repeats'][number]['verdict'], string> = {
  ...VERDICT,
  passed: 'The check passed',
  failed: 'The check failed',
};
function repeatPart(f: Facts): string[] {
  const { e } = f;
  if (!e.repeats.length) return [];
  return [
    [
      '**Repeated**',
      ...e.repeats.map((r) => {
        const [base = null, head = null] = cardNumbers([r.base, r.head]);
        const numbers = [
          ...(base !== null ? [`${withUnit(base, f.unit)} before`] : []),
          ...(head !== null ? [`${withUnit(head, f.unit)} after`] : []),
          ...(r.noise !== null ? [`noise ±${withUnit(cardNumber(r.noise), f.unit)}`] : []),
        ];
        return `- On ${f.text(r.by)}’s computer, ${cardDate(r.at)}${numbers.length ? `: ${numbers.join(', ')}` : ''}. ${known(REPEAT_VERDICT, r.verdict) ?? 'Done'}.`;
      }),
    ].join('\n'),
  ];
}

function lastLine(f: Facts): string {
  const { e, view, verdict } = f;
  const who = e.who.person ? `${f.text(e.who.person)}’s agent` : 'An agent';
  const agent = e.who.agent ? (known(AGENTS, e.who.agent) ?? f.text(e.who.agent)) : '';
  const model = e.who.model ? f.text(e.who.model) : '';
  const by = agent || model ? ` (${[agent, model].filter(Boolean).join(', ')})` : '';
  const what =
    e.source === 'run' ? `run ${f.code(e.ref) || 'with no name'}` : 'a plain session, not a run';
  const now = view.now;
  const when =
    now.by === 'record'
      ? 'judged from the record alone'
      : verdict.status === 'complete'
        ? 'Later commits are not covered until this card is refreshed'
        : now.by === 'server'
          ? `marked by MyPi’s server when commit ${f.code(short(now.head))} was pushed`
          : now.head
            ? `compared with commit ${f.code(short(now.head))} on the author’s computer`
            : 'compared with the code on the author’s computer';
  const client = oneLine(e.client) ? ` ${f.text(e.client)}` : '';
  return `<sub>${who}${by} · ${what} · ${when} · MyPi${client}</sub>`;
}

/**
 * "Team rules for these files" (0.34, STEP2 R10): each rule by its number, for `/mypi again N`,
 * with its author and whether it reached the agent. With `count`, one line with how many.
 */
function rulesPart(f: Facts): string[] {
  const { e, view } = f;
  if (e.v !== 2 || !e.rules.length) return [];
  const n = e.rules.length;
  if (view.notes === 'count')
    return [`${plural(n, 'team rule')} ${n === 1 ? 'applies' : 'apply'} to these files.`];
  return [
    [
      '**Team rules for these files**',
      ...e.rules.map((rule, i) => {
        // The rule's own full stop goes: the author and the line's end follow it.
        const words = f.text(oneLine(rule.first).replace(/\.+$/, ''), true);
        const by = rule.author ? ` (${f.text(rule.author)})` : '';
        return `${i + 1}. ${words}${by} — the agent ${rule.had ? 'had' : 'did not have'} it.`;
      }),
    ].join('\n'),
  ];
}
/**
 * "Knows this area" (0.34, STEP2 R10, R11): up to 2 teammates by plain name, with why. Left out
 * with `count`.
 */
function knowsPart(f: Facts): string[] {
  const { e, view } = f;
  if (e.v !== 2 || !e.knows.length || view.notes === 'count') return [];
  const people = e.knows.map((k) => `${f.text(k.name)} (${f.text(k.why)})`);
  return [`**Knows this area:** ${and(people)}.`];
}

/**
 * The record as the card keeps it: with `count`, no note's text and no author, and (0.34) none of
 * version 2's lists.
 */
function kept(e: Evidence, view: CardView): Evidence {
  if (view.notes !== 'count') return e;
  const relied = {
    shared: [],
    private: e.relied.shared.length + e.relied.private,
    shown: e.relied.shown,
  };
  return e.v === 2 ? { ...e, relied, rules: [], knows: [] } : { ...e, relied };
}
/**
 * The record in an HTML comment, as JSON on one line. No string in it can end the comment or
 * open a tag: `<` and `>` are written as JSON escapes, which `JSON.parse` reads back.
 */
function hidden(e: Evidence | null): string {
  if (!e) return '';
  const json = JSON.stringify(e).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `${RECORD_OPEN}\n${json}\n-->`;
}

function build(e: Evidence, view: CardView, room: Room, record: Evidence | null): string {
  const f = facts(e, view, room);
  const parts: string[] = [`${CARD_MARKER}\n### MyPi evidence: ${f.verdict.status}`];
  const said = reasons(f);
  // A further line said by two reasons is said once.
  const seen = new Set<string>();
  for (const r of said) {
    const more = r.more.filter((line) => !seen.has(line) && seen.add(line));
    parts.push([`**${r.lead}**${r.rest}`, ...more].join('\n'));
  }
  parts.push(...(e.source === 'run' ? runResult(f) : sessionResult(f)));
  parts.push(...triedPart(f), ...opinionPart(f), ...reliedPart(f), ...repeatPart(f));
  const gaps = notChecked(f);
  if (gaps.length) parts.push(['**Not checked**', ...gaps.map((line) => `- ${line}`)].join('\n'));
  parts.push(...rulesPart(f), ...knowsPart(f));
  parts.push(lastLine(f));
  const keep = hidden(record);
  if (keep) parts.push(keep);
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

/** Ways to make the kept record smaller, in order, each on top of the one before. */
const SMALLER: ((e: Evidence) => void)[] = [
  (e) => void (e.covers.files = []),
  (e) => void (e.tried = []),
  (e) => {
    e.relied.private += e.relied.shared.length;
    e.relied.shared = [];
  },
  (e) => void (e.opinion &&= { ...e.opinion, reasons: [] }),
  (e) => void (e.repeats = []),
  (e) => void (e.gaps = e.gaps.map((g) => ('command' in g ? { ...g, command: '' } : g))),
  (e) => {
    if (e.v !== 2) return;
    e.knows = [];
    e.rules = [];
  },
];

/**
 * The card for a record, as markdown: the marker, the word, the reasons when partial, the goal or
 * the pull request's title, the result, what else was tried, a second opinion, the notes relied
 * on, repeats, what nobody checked, (0.34, version 2) the team rules for these files and who knows
 * the area, a small last line, and the record in an HTML comment.
 *
 * It stays under `CARD_LIMIT` characters: when a record would make it longer, shown text is cut
 * shorter first, then the kept record loses its file list and the other long lists.
 */
export function renderCard(e: Evidence, view: CardView): string {
  // With `count`, what is shown is only numbers; what is kept has no note at all.
  const record = kept(e, view);
  for (const show of [Number.POSITIVE_INFINITY, 120, 40]) {
    const card = build(e, view, { show }, record);
    if (card.length < CARD_LIMIT) return card;
  }
  const smaller = JSON.parse(JSON.stringify(record)) as Evidence;
  for (const step of SMALLER) {
    step(smaller);
    const card = build(e, view, { show: 40 }, smaller);
    if (card.length < CARD_LIMIT) return card;
  }
  return build(e, view, { show: 40 }, null);
}

/**
 * The card's word, its reasons and "Not checked" as short lines, for an agent or a terminal
 * (`evidence_show`): "MyPi evidence: partial", then one line for each.
 */
export function cardSummary(e: Evidence, view: CardView): string[] {
  const f = facts(e, view, { show: 120 });
  const gaps = notChecked(f);
  return [
    `MyPi evidence: ${f.verdict.status}`,
    ...reasons(f).map((r) => `- ${r.lead}${r.rest}`),
    ...(gaps.length ? ['Not checked:', ...gaps.map((line) => `- ${line}`)] : []),
  ];
}

/** A card without the record kept at its end: what a person reads, for an agent or a terminal. */
export function cardText(card: string): string {
  const at = card.lastIndexOf(`\n${RECORD_OPEN}\n`);
  return (at >= 0 ? card.slice(0, at) : card).trimEnd();
}

/**
 * The record inside a card's text, or null. For tools, and for the server's own edits. Only a
 * record that `evidenceProblem` accepts is returned.
 */
export function readCard(markdown: string): Evidence | null {
  if (typeof markdown !== 'string') return null;
  // A comment edited on GitHub may come back with Windows line ends.
  markdown = markdown.replace(/\r\n?/g, '\n');
  // At the start of a line: no text from a record ever starts one.
  const at = markdown.lastIndexOf(`\n${RECORD_OPEN}\n`);
  const start = at >= 0 ? at + 1 : markdown.startsWith(`${RECORD_OPEN}\n`) ? 0 : -1;
  if (start < 0) return null;
  const from = start + RECORD_OPEN.length + 1;
  const end = markdown.indexOf('\n-->', from);
  if (end < 0) return null;
  try {
    const value: unknown = JSON.parse(markdown.slice(from, end));
    return evidenceProblem(value) === null ? (value as Evidence) : null;
  } catch {
    return null;
  }
}
