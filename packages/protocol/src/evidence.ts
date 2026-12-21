import { keyKind } from './records.js';
import { findSecret, forTeam, secretInPath } from './secrets.js';

/**
 * Evidence for one change (0.33): what was checked, on exactly which code, and what nobody
 * checked. A computer builds it from what MyPi recorded there, a run or a plain session, and a
 * server renders the card from its fields. Every line is computed; none is written by an agent.
 */
export const EVIDENCE_VERSION = 1;

/** One changed file and the git blob id of its content ('' when the file was deleted). */
export interface EvidenceFile {
  path: string;
  id: string;
}

/**
 * The kinds of check. Coverage is a kind of its own: it runs the tests, and a plain test run does
 * not measure it. 'other' is a check MyPi cannot name closer, such as `make check`.
 */
export const EVIDENCE_CHECK_KINDS = [
  'test',
  'bench',
  'lint',
  'types',
  'build',
  'coverage',
  'other',
] as const;
export type EvidenceCheckKind = (typeof EVIDENCE_CHECK_KINDS)[number];

export interface EvidenceCheck {
  command: string;
  kind: EvidenceCheckKind;
  result: 'passed' | 'failed' | 'unknown';
  /**
   * Why the result is unknown: 'hidden' (its exit code was hidden), 'refused', 'no-result'.
   * Null exactly when the result is known.
   */
  why: 'hidden' | 'refused' | 'no-result' | null;
  /** A session only: it ran after the last recorded edit. Always true for a run. */
  afterLastEdit: boolean;
  at: number;
}

export interface EvidenceMeasure {
  metric: string | null;
  direction: 'minimize' | 'maximize' | null;
  /** The value before and after the change: measured side by side when `pairs` is not 0. */
  baseline: number | null;
  best: number | null;
  /** How many base-and-change pairs were measured, and the spread of one measurement. */
  pairs: number | null;
  noise: number | null;
  verdict: 'confirmed' | 'not confirmed' | 'worse' | 'incomplete' | null;
  /** The one-line result as the report words it. */
  line: string | null;
}

export interface EvidenceTried {
  change: string;
  expected: number | null;
  measured: number | null;
  result: 'kept' | 'discarded' | 'rejected';
}

export interface EvidenceOpinion {
  model: string | null;
  verdict: 'pass' | 'fail' | 'error' | 'kept';
  reasons: string[];
  commit: string | null;
}

/** A shared note the work relied on: its first line, its author's name, when it was written. */
export interface EvidenceNote {
  text: string;
  author: string | null;
  at: number | null;
}

export interface EvidenceRepeat {
  by: string;
  at: number;
  base: number | null;
  head: number | null;
  noise: number | null;
  verdict: 'confirmed' | 'not confirmed' | 'worse' | 'incomplete' | 'passed' | 'failed';
}

/**
 * What nobody checked. Codes, never sentences: the card's renderer writes the words. A command
 * that cannot be shared is sent as '', so the gap itself is never lost.
 */
export type EvidenceGap =
  | { kind: 'check-not-run'; check: EvidenceCheckKind; command: string }
  | { kind: 'result-hidden'; command: string }
  | { kind: 'no-opinion' }
  | { kind: 'not-repeated' }
  | { kind: 'no-test-change' };

export interface EvidenceV1 {
  v: 1;
  source: 'run' | 'session';
  /** A run's name, or a session's id. */
  ref: string;
  /** A run's goal. Null for a session: the card uses the pull request's title. */
  goal: string | null;
  /** The project's key, such as `github.com/acme/api`, or null. */
  repo: string | null;
  branch: string | null;
  /** The commit the work started from. */
  base: string | null;
  /**
   * The code the check saw: a commit when there is one, and every changed file's content id.
   * `files` lists at most 200 of them, in path order; `total` counts them all, so a list that
   * was cut never reads as the whole change.
   */
  covers: { commit: string | null; files: EvidenceFile[]; total: number };
  checks: EvidenceCheck[];
  measure: EvidenceMeasure | null;
  tried: EvidenceTried[];
  /** How many attempts there were in all, and how many were kept. */
  attempts: number;
  kept: number;
  opinion: EvidenceOpinion | null;
  /**
   * The notes the work relied on: the shared ones by their first line, the private ones as a
   * count. `shown` is how many notes the agent was shown in all.
   */
  relied: { shared: EvidenceNote[]; private: number; shown: number };
  repeats: EvidenceRepeat[];
  gaps: EvidenceGap[];
  who: { person: string | null; agent: string | null; model: string | null };
  made: number;
  /** The MyPi version that built it. */
  client: string;
}

/** The most a record may hold. `fitEvidence` cuts to these; `evidenceProblem` refuses more. */
export const EVIDENCE_LIMITS = {
  /** The whole record, in JSON characters. */
  record: 24_000,
  /** Changed files listed (`covers.total` counts them all), and a path's length. */
  files: 200,
  path: 300,
  checks: 8,
  command: 300,
  /** Attempts listed (`attempts` and `kept` count them all), and the length of one change. */
  tried: 12,
  change: 200,
  /** A second opinion's reasons. */
  reasons: 3,
  reason: 300,
  /** Shared notes, by their first line. */
  notes: 6,
  note: 200,
  repeats: 6,
  gaps: 12,
  goal: 600,
  /** The one-line result. */
  line: 600,
  /** A person, an agent, a model or a metric. */
  name: 120,
  ref: 200,
  branch: 300,
  repo: 300,
  client: 40,
};
const L = EVIDENCE_LIMITS;

/** A full commit or blob id (SHA-1 or SHA-256): too regular to read as a secret. */
const HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isId = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);
/**
 * Control characters (C0 with tab and line breaks, DEL, C1, the line and paragraph separators),
 * and formatting characters no one sees: bidirectional marks, embeddings, overrides and isolates,
 * zero-width spaces and joiners, the soft hyphen, the byte-order mark and invisible tags. Each can
 * make text show other than it is, on a terminal or a page (0.33).
 */
const CONTROL = '\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029';
const INVISIBLE =
  '\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u206f\\ufeff\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}';
const HIDDEN = new RegExp(`[${CONTROL}${INVISIBLE}]`, 'u');
/** Whether text holds a character that hides or turns text around (`CONTROL`, `INVISIBLE`). */
export const hasHidden = (text: string): boolean => HIDDEN.test(text);
/** The text without them: a control character becomes a space, a formatting one goes. */
export const withoutHidden = (text: string): string =>
  text
    .replace(new RegExp(`[${CONTROL}]`, 'gu'), ' ')
    .replace(new RegExp(`[${INVISIBLE}]`, 'gu'), '');
/**
 * The text with each such character written out (`\x1b`, `\u{202e}`), for a terminal that shows a
 * command before it runs: what runs is what the person reads.
 */
export const showHidden = (text: string): string =>
  text.replace(new RegExp(`[${CONTROL}${INVISIBLE}]`, 'gu'), (ch) => {
    const code = ch.codePointAt(0)!;
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u{${code.toString(16)}}`;
  });
/** A terminal's escape sequences whole: CSI (`ESC [ … m`, or C1 CSI) and OSC (`ESC ] … BEL`). */
const ESCAPES =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]/g;
/**
 * Text from a server, fit to print on a terminal: one line, no control character and no mark
 * that hides or turns text around (0.33). For a message, an address, a live event.
 */
export const serverText = (text: unknown): string =>
  withoutHidden((typeof text === 'string' ? text : '').replace(ESCAPES, ''))
    .replace(/\s+/g, ' ')
    .trim();
/**
 * The address of a pull request of the project, fit to link to, or null (0.33). Only
 * `https://HOST/OWNER/REPO/pull/N`, with an optional `#…`, where `HOST/OWNER/REPO` is the
 * project's key. Anything else a server sends is shown as plain text, never as a link.
 */
export function pullLink(url: unknown, key: string | null | undefined): string | null {
  if (typeof url !== 'string' || typeof key !== 'string' || hasHidden(url)) return null;
  if (keyKind(key) !== 'address') return null;
  const match = /^https:\/\/([^\s/?#]+\/[^\s?#]+)\/pull\/[1-9]\d{0,9}(?:#[\w.-]{1,200})?$/.exec(
    url,
  );
  return match && match[1]!.toLowerCase() === key.toLowerCase() ? url : null;
}
/** A path inside the repository: relative, without `..` or hidden characters. */
const isPath = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= L.path &&
  !v.startsWith('/') &&
  !hasHidden(v) &&
  !v.split('/').includes('..');
/** A git branch: no spaces, and never a path from the root of a disk. */
const isBranch = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= L.branch &&
  !v.startsWith('/') &&
  !v.endsWith('/') &&
  !hasHidden(v) &&
  !/\s/.test(v);
const isRepo = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= L.repo && keyKind(v) !== null;
type Rule = (value: unknown, at: string) => string | null;
const bad = (at: string) => `The evidence field "${at}" is not valid.`;
const when =
  (test: (value: unknown) => boolean): Rule =>
  (v, at) =>
    test(v) ? null : bad(at);
const text = (max: number, min = 0) =>
  when((v) => typeof v === 'string' && v.length >= min && v.length <= max);
const oneOf = (...values: readonly unknown[]) => when((v) => values.includes(v));
const orNull =
  (rule: Rule): Rule =>
  (v, at) =>
    v === null ? null : rule(v, at);
const number = when((v) => typeof v === 'number' && Number.isFinite(v));
const count = when((v) => typeof v === 'number' && Number.isInteger(v) && v >= 0);
const flag = oneOf(true, false);
const list =
  (max: number, item: Rule): Rule =>
  (v, at) => {
    if (!Array.isArray(v) || v.length > max) return bad(at);
    for (let i = 0; i < v.length; i++) {
      const problem = item(v[i], `${at}[${i}]`);
      if (problem) return problem;
    }
    return null;
  };
/** An object with exactly these fields: one more or one fewer is refused. */
const shape =
  (fields: Record<string, Rule>): Rule =>
  (v, at) => {
    if (!v || typeof v !== 'object' || Array.isArray(v))
      return at ? bad(at) : 'The evidence is not an object.';
    // A name is said back in the refusal, so an unknown one is cut short.
    const name = (key: string) => `${at ? `${at}.` : ''}${key.slice(0, 60)}`;
    for (const key of Object.keys(v))
      if (!Object.hasOwn(fields, key)) return `The evidence has no field "${name(key)}".`;
    for (const [key, rule] of Object.entries(fields)) {
      if (!Object.hasOwn(v, key)) return `The evidence lacks the field "${name(key)}".`;
      const problem = rule((v as Record<string, unknown>)[key], name(key));
      if (problem) return problem;
    }
    return null;
  };
const VERDICTS = ['confirmed', 'not confirmed', 'worse', 'incomplete'] as const;
const commit = orNull(when(isId));
const covers = shape({
  commit,
  files: list(L.files, shape({ path: when(isPath), id: when((id) => id === '' || isId(id)) })),
  total: count,
});
const check = shape({
  command: text(L.command, 1),
  kind: oneOf(...EVIDENCE_CHECK_KINDS),
  result: oneOf('passed', 'failed', 'unknown'),
  why: oneOf('hidden', 'refused', 'no-result', null),
  afterLastEdit: flag,
  at: number,
});
const GAPS: Record<EvidenceGap['kind'], Rule> = {
  'check-not-run': shape({
    kind: oneOf('check-not-run'),
    check: oneOf(...EVIDENCE_CHECK_KINDS),
    command: text(L.command),
  }),
  'result-hidden': shape({ kind: oneOf('result-hidden'), command: text(L.command) }),
  'no-opinion': shape({ kind: oneOf('no-opinion') }),
  'not-repeated': shape({ kind: oneOf('not-repeated') }),
  'no-test-change': shape({ kind: oneOf('no-test-change') }),
};
const RECORD = shape({
  v: oneOf(EVIDENCE_VERSION),
  source: oneOf('run', 'session'),
  ref: text(L.ref),
  goal: orNull(text(L.goal)),
  repo: orNull(when(isRepo)),
  branch: orNull(when(isBranch)),
  base: commit,
  // `total` counts every changed file, so it is never under the number listed.
  covers: (v, at) =>
    covers(v, at) ??
    ((v as EvidenceV1['covers']).total < (v as EvidenceV1['covers']).files.length
      ? bad(`${at}.total`)
      : null),
  // `why` is set exactly when the result is unknown.
  checks: list(
    L.checks,
    (v, at) =>
      check(v, at) ??
      (((v as EvidenceCheck).result === 'unknown') === ((v as EvidenceCheck).why !== null)
        ? null
        : bad(`${at}.why`)),
  ),
  measure: orNull(
    shape({
      metric: orNull(text(L.name)),
      direction: oneOf('minimize', 'maximize', null),
      baseline: orNull(number),
      best: orNull(number),
      pairs: orNull(count),
      noise: orNull(when((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)),
      verdict: oneOf(...VERDICTS, null),
      line: orNull(text(L.line)),
    }),
  ),
  tried: list(
    L.tried,
    shape({
      change: text(L.change, 1),
      expected: orNull(number),
      measured: orNull(number),
      result: oneOf('kept', 'discarded', 'rejected'),
    }),
  ),
  attempts: count,
  kept: count,
  opinion: orNull(
    shape({
      model: orNull(text(L.name)),
      verdict: oneOf('pass', 'fail', 'error', 'kept'),
      reasons: list(L.reasons, text(L.reason, 1)),
      commit,
    }),
  ),
  relied: shape({
    shared: list(
      L.notes,
      shape({ text: text(L.note, 1), author: orNull(text(L.name)), at: orNull(number) }),
    ),
    private: count,
    shown: count,
  }),
  repeats: list(
    L.repeats,
    shape({
      by: text(L.name, 1),
      at: number,
      base: orNull(number),
      head: orNull(number),
      noise: orNull(number),
      verdict: oneOf(...VERDICTS, 'passed', 'failed'),
    }),
  ),
  gaps: list(L.gaps, (v, at) => {
    const kind = v && typeof v === 'object' ? (v as { kind?: unknown }).kind : undefined;
    return typeof kind === 'string' && Object.hasOwn(GAPS, kind)
      ? GAPS[kind as EvidenceGap['kind']](v, at)
      : bad(at);
  }),
  who: shape({
    person: orNull(text(L.name)),
    agent: orNull(text(L.name)),
    model: orNull(text(L.name)),
  }),
  made: number,
  client: text(L.client),
});

/** Every string in a value, with where it is: `checks[0].command`. */
function strings(value: unknown, at = '', out: [string, string][] = []): [string, string][] {
  if (typeof value === 'string') out.push([at, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, `${at}[${i}]`, out));
  else if (value && typeof value === 'object')
    for (const [key, v] of Object.entries(value)) strings(v, at ? `${at}.${key}` : key, out);
  return out;
}
/** Fields that hold a path, a branch or a project key: judged one folder name at a time. */
const PATH_FIELD = /^(?:repo|branch|covers\.files\[\d+\]\.path)$/;

/**
 * Why a value cannot be taken as evidence, in one sentence that names the first problem, or null
 * when it is a well-formed `EvidenceV1` within `EVIDENCE_LIMITS`. Refused: a field it does not
 * know, a missing field, a wrong type, a list or a string over its limit, a session's record with
 * a goal (a card never quotes what the person typed), and any string that seems to hold a secret.
 */
export function evidenceProblem(value: unknown): string | null {
  const problem = RECORD(value, '');
  if (problem) return problem;
  const e = value as EvidenceV1;
  if (e.source === 'session' && e.goal !== null) return 'The evidence of a session has no goal.';
  for (const [at, string] of strings(e)) {
    if (hasHidden(string))
      return `The evidence field "${at}" holds a control character or one that hides text.`;
    const secret = PATH_FIELD.test(at) ? secretInPath(string) : findSecret(string);
    if (secret) return `The evidence field "${at}" seems to contain ${secret}.`;
  }
  return JSON.stringify(e).length > L.record
    ? `The evidence is too long: the limit is ${L.record} characters.`
    : null;
}

/** One line fit to share: home folders as ~, no line breaks, cut at `max` with an ellipsis. */
function line(value: string, max: number): string {
  // Until nothing changes: one pass can leave a home folder that the next one finds.
  let team = forTeam(String(value));
  while (forTeam(team) !== team) team = forTeam(team);
  const out = withoutHidden(team).replace(/\s+/g, ' ').trim();
  if (out.length <= max) return out;
  // Never half of a character that takes two code units.
  const half = (code: number) => code >= 0xd800 && code <= 0xdbff;
  const head = out.slice(0, max - 1);
  return `${(half(head.charCodeAt(head.length - 1)) ? head.slice(0, -1) : head).trimEnd()}…`;
}
/** That line, or null when the text is empty or seems to hold a secret, cut or whole. */
function clean(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string' || findSecret(value)) return null;
  const out = line(value, max);
  return out && !findSecret(out) ? out : null;
}
const finite = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const whole = (value: number | null | undefined) => Math.max(0, Math.trunc(finite(value) ?? 0));
const pick = <T>(value: unknown, values: readonly T[], fallback: T): T =>
  values.includes(value as T) ? (value as T) : fallback;
/** The same list with its newest item first (by `at`); items of one time keep their order. */
const newestFirst = <T extends { at: number }>(items: T[]) =>
  [...items].sort((a, b) => b.at - a.at);
const unique = <T>(items: T[], key: (item: T) => string) => {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
};

/**
 * The record cut down to `EVIDENCE_LIMITS`, so a builder never makes one `evidenceProblem`
 * refuses. Text passes through `forTeam` and is cut with an ellipsis. Lists keep what matters
 * most: the newest checks and repeats, kept attempts before the rest, files in path order.
 *
 * Nothing that seems to hold a secret stays: such a check, attempt, note, reason or file is left
 * out, and such a goal, branch or name becomes null. A gap is never left out for its command:
 * the command becomes ''. Left-out files still count in `covers.total`.
 *
 * A path, a branch and the project's key are identifiers, so they are kept exact or left out,
 * never rewritten: a rewritten one would no longer match the repository.
 */
export function fitEvidence(e: EvidenceV1): EvidenceV1 {
  const session = e.source === 'session';
  const id = (value: string | null | undefined) => (isId(value) ? value : null);
  const files = unique(
    e.covers.files.filter(
      (f) => isPath(f.path) && (f.id === '' || isId(f.id)) && !secretInPath(f.path),
    ),
    (f) => f.path,
  ).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const checks = newestFirst(
    e.checks.flatMap((c): EvidenceCheck[] => {
      const command = clean(c.command, L.command);
      if (!command) return [];
      const result = pick(c.result, ['passed', 'failed', 'unknown'] as const, 'unknown');
      const why = pick(c.why, ['hidden', 'refused', 'no-result'] as const, 'no-result');
      return [
        {
          command,
          kind: pick(c.kind, EVIDENCE_CHECK_KINDS, 'other'),
          result,
          why: result === 'unknown' ? why : null,
          afterLastEdit: c.afterLastEdit === true,
          at: finite(c.at) ?? 0,
        },
      ];
    }),
  );
  const tried = e.tried.flatMap((t): EvidenceTried[] => {
    const change = clean(t.change, L.change);
    return change
      ? [
          {
            change,
            expected: finite(t.expected),
            measured: finite(t.measured),
            result: pick(t.result, ['kept', 'discarded', 'rejected'] as const, 'discarded'),
          },
        ]
      : [];
  });
  const notes = e.relied.shared.flatMap((n): EvidenceNote[] => {
    const text = clean(n.text, L.note);
    return text ? [{ text, author: clean(n.author, L.name), at: finite(n.at) }] : [];
  });
  const repeats = newestFirst(
    e.repeats.flatMap((r): EvidenceRepeat[] => {
      const by = clean(r.by, L.name);
      return by
        ? [
            {
              by,
              at: finite(r.at) ?? 0,
              base: finite(r.base),
              head: finite(r.head),
              noise: finite(r.noise),
              verdict: pick(r.verdict, [...VERDICTS, 'passed', 'failed'] as const, 'incomplete'),
            },
          ]
        : [];
    }),
  );
  const gaps = unique(
    e.gaps.flatMap((g): EvidenceGap[] => {
      if (g.kind === 'check-not-run')
        return [
          {
            kind: g.kind,
            check: pick(g.check, EVIDENCE_CHECK_KINDS, 'other'),
            command: clean(g.command, L.command) ?? '',
          },
        ];
      if (g.kind === 'result-hidden')
        return [{ kind: g.kind, command: clean(g.command, L.command) ?? '' }];
      return Object.hasOwn(GAPS, g.kind) ? [{ kind: g.kind }] : [];
    }),
    (g) => JSON.stringify(g),
  );
  // The gaps without a command are at most three, and each says a whole kind of check is
  // missing: they stay, and gaps that name a command fill the rest of the room.
  const plain = gaps.filter((g) => !('command' in g));
  const named = gaps.filter((g) => 'command' in g).slice(0, L.gaps - plain.length);
  const m = e.measure;
  const noise = finite(m?.noise);
  const out: EvidenceV1 = {
    v: EVIDENCE_VERSION,
    source: session ? 'session' : 'run',
    ref: clean(e.ref, L.ref) ?? '',
    goal: session ? null : clean(e.goal, L.goal),
    repo: isRepo(e.repo) && !secretInPath(e.repo) ? e.repo : null,
    branch: isBranch(e.branch) && !secretInPath(e.branch) ? e.branch : null,
    base: id(e.base),
    covers: {
      commit: id(e.covers.commit),
      files: files.slice(0, L.files),
      total: Math.max(whole(e.covers.total), e.covers.files.length),
    },
    checks: checks.slice(0, L.checks),
    measure: m
      ? {
          metric: clean(m.metric, L.name),
          direction: pick(m.direction, ['minimize', 'maximize'] as const, null),
          baseline: finite(m.baseline),
          best: finite(m.best),
          pairs: m.pairs === null ? null : whole(m.pairs),
          noise: noise === null ? null : Math.abs(noise),
          verdict: pick(m.verdict, VERDICTS, null),
          line: clean(m.line, L.line),
        }
      : null,
    tried: [
      ...tried.filter((t) => t.result === 'kept'),
      ...tried.filter((t) => t.result !== 'kept'),
    ].slice(0, L.tried),
    attempts: whole(e.attempts),
    kept: whole(e.kept),
    opinion: e.opinion
      ? {
          model: clean(e.opinion.model, L.name),
          verdict: pick(e.opinion.verdict, ['pass', 'fail', 'error', 'kept'] as const, 'error'),
          reasons: e.opinion.reasons
            .flatMap((reason) => clean(reason, L.reason) ?? [])
            .slice(0, L.reasons),
          commit: id(e.opinion.commit),
        }
      : null,
    relied: {
      shared: notes.slice(0, L.notes),
      private: whole(e.relied.private),
      shown: whole(e.relied.shown),
    },
    repeats: repeats.slice(0, L.repeats),
    gaps: [...named, ...plain],
    who: {
      person: clean(e.who.person, L.name),
      agent: clean(e.who.agent, L.name),
      model: clean(e.who.model, L.name),
    },
    made: finite(e.made) ?? 0,
    client: clean(e.client, L.client) ?? '',
  };
  // The whole record has a limit too. What goes first: attempts, notes and reasons down to a
  // few, then files from the end of the list. The rest only goes for text made to be long.
  const over = () => JSON.stringify(out).length > L.record;
  const reasons = out.opinion?.reasons ?? [];
  const cuts: [unknown[], number][] = [
    [out.tried, 4],
    [out.relied.shared, 2],
    [reasons, 1],
    [out.covers.files, 0],
    [out.tried, 0],
    [out.relied.shared, 0],
    [reasons, 0],
    [out.repeats, 0],
  ];
  for (const [items, keep] of cuts) while (items.length > keep && over()) items.pop();
  for (const gap of out.gaps) if ('command' in gap && over()) gap.command = '';
  while (out.checks.length && over()) out.checks.pop();
  if (over()) out.goal = null;
  if (out.measure && over()) out.measure.line = null;
  return out;
}
