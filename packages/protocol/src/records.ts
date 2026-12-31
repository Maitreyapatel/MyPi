import {
  AGENT_USES,
  AGENT_WHATS,
  agentShapeProblem,
  isAgentTime,
  isPageText,
  isPlainId,
  isRuleProject,
} from './agent.js';
import { EXPERT_RECORD_STATES, expertShapeProblem, isExpertSlug, isExpertTime } from './expert.js';
import { evidenceProblem, hasHidden } from './evidence.js';
import type { PartTimes } from './parts.js';
import { PATTERN_WILDCARDS, patternWildcards } from './paths.js';
import { findSecret, secretInPath } from './secrets.js';

/** What syncs between a person's computers and between teammates. */
export type RecordKind =
  | 'note'
  | 'vote'
  | 'run'
  | 'comment'
  | 'summary'
  | 'handoff'
  | 'agent'
  | 'expert';
export const RECORD_KINDS: readonly RecordKind[] = [
  'note',
  'vote',
  'run',
  'comment',
  'summary',
  'handoff',
  'agent',
  'expert',
];
/** The kinds a client older than API 3 knows: it never receives the others. */
export const LEGACY_KINDS: readonly RecordKind[] = ['note', 'vote', 'run', 'comment'];
export const ITEM_TYPES = [
  'preference',
  'convention',
  'decision',
  'lesson',
  'fact',
  'command',
] as const;
export const ITEM_STATUSES = ['active', 'pinned', 'retired', 'superseded'] as const;
/** Where a note came from, as others see it. Research and web notes wait for a teammate's OK. */
export const NOTE_SOURCES = ['session', 'manual', 'research', 'web', 'import'] as const;
export type NoteSource = (typeof NOTE_SOURCES)[number];
export const LIMITS = {
  pushOps: 200,
  noteText: 600,
  comment: 2000,
  /** A whole patch, in JSON characters. */
  patch: 8000,
  run: 64_000,
  report: 30_000,
  /** Measured attempts in one run record (0.30, feature `run-tried`). */
  tried: 40,
  /**
   * A run's evidence in its record (0.33, feature `run-evidence`), in JSON characters. The same
   * as `EVIDENCE_LIMITS.record`, which `evidenceProblem` holds it to.
   */
  evidence: 24_000,
  pullPage: 500,
  liveCard: 16_000,
  /** A session summary, in JSON characters (its text, decisions and open threads). */
  summary: 12_000,
  /** A hand-off to teammates (0.26), in JSON characters. */
  handoff: 12_000,
  /** Your MyPi's page or one of its rules (0.35), in JSON characters, and the page's text. */
  agent: 8000,
  agentPage: 4000,
  /** Records of kind `agent` a person may have, those taken back too. One that is there may change. */
  agentRecords: 1000,
  /**
   * One of your experts (0.39), in JSON characters, and the notes it may name. Its fields at their longest, 300 notes and as
   * many read, fit (about 29,000).
   */
  expert: 32_000,
  expertNotes: 300,
  /** Topic assignments in one `PUT /v1/topics/:project` (0.22). */
  topicsPerCall: 500,
  /** A topic's name. */
  topicName: 80,
  /** Patterns in a note's `paths` (0.34, feature `note-paths`), and the characters of each. */
  notePaths: 8,
  notePath: 200,
  /**
   * Notes in one `POST /v1/notes/use` (0.34, feature `note-use`), and the largest count it may
   * carry: each `reached` and `cited` is a whole number from 0 to this.
   */
  noteUsePerCall: 500,
  noteUseCount: 1_000_000,
  /**
   * Projects in one `POST /v1/switches` (0.35.8, feature `switches`), records of theirs that it names, and all projects
   * that a person has switched.
   */
  switchesPerCall: 100,
  switchedRecords: 1000,
  switches: 2000,
};
/** A record as the server stores and returns it. */
export interface TeamRecord {
  kind: RecordKind;
  uid: string;
  project: string;
  author: string;
  updatedBy: string;
  version: number;
  deleted: boolean;
  data: Record<string, unknown>;
  seq: number;
  created: number;
  updated: number;
  /**
   * When each part of this note of yours was changed last (parts.ts, 0.35.8): in a private workspace, where it was not all
   * at once, and only for a computer that asks (`times=1` in `GET /v1/pull`).
   */
  times?: PartTimes;
}
/** One change a client pushes: fields to set, and the values they had when the client last saw them. */
export interface PushOp {
  opId: string;
  kind: RecordKind;
  uid: string;
  project: string;
  patch?: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  deleted?: boolean;
  /**
   * The workspace the client believes the project is in (API 3). When the project has moved since,
   * the op is refused with code `moved`, so the client can check it again under the new rules.
   */
  workspace?: string;
  /** Bring back a note kept private by its author (API 3; older clients cannot, see `kept`). */
  unkeep?: boolean;
  /**
   * With a note of a private workspace (0.35.8): how long ago each part of it was changed (parts.ts). Another computer may
   * have sent the note already, with older words or newer ones.
   */
  ages?: PartTimes;
}
export interface PushResult {
  opId: string;
  ok: boolean;
  record?: TeamRecord;
  error?: string;
  /** Why it was refused, for a client to act on: `moved` (see PushOp.workspace). */
  code?: string;
}

export const UID = /^[\w:.@-]{1,200}$/;
/** A note an expert's summary was written from (0.39): its uid, and a fingerprint of its words then. */
const EXPERT_READ = /^[\w:.@-]{1,200}:[0-9a-f]{12}$/;

/**
 * What identifies a project on every computer (stored as the project's `remote`):
 * - `address`: a git remote without its scheme, as `github.com/acme/api` (every API);
 * - `gitroot`: a git repository without a remote, by its first commit;
 * - `folder`: a folder that is not a git repository, by an id made when it first synced;
 * - `home`: your home folder; `legacy`: notes from an early MyPi that had no project;
 * - `me`: your own project, in your private workspace (notes about you, summaries, kept notes);
 * - `handbook`: a team's notes that are not about one repository.
 */
export type KeyKind = 'address' | 'gitroot' | 'folder' | 'home' | 'legacy' | 'me' | 'handbook';
export const ADDRESS = /^[\w.-]+(:\d+)?\/[\w./~-]+$/;
const KEYS: [KeyKind, RegExp][] = [
  ['gitroot', /^gitroot:([0-9a-f]{40}|[0-9a-f]{64})$/],
  ['folder', /^folder:[0-9a-z]{16,40}$/],
  ['home', /^home:$/],
  ['legacy', /^legacy:unknown$/],
  ['me', /^me:$/],
  ['handbook', /^handbook:[\w-]{1,80}$/],
];
/** The kind of a project key, or null when it is not one. */
export function keyKind(key: string): KeyKind | null {
  for (const [kind, pattern] of KEYS) if (pattern.test(key)) return kind;
  return ADDRESS.test(key) ? 'address' : null;
}
/** Keys that exist only in a private workspace, and never move to a team. */
export const PERSONAL_KEYS: readonly KeyKind[] = ['home', 'legacy', 'me'];
/** Keys a person can create (`me:` and handbooks are made by the server). */
export const OWN_KEYS: readonly KeyKind[] = ['address', 'gitroot', 'folder', 'home', 'legacy'];
/** A note kept to its author's computers moves to their `me:` project under this id. */
export const keptUid = (uid: string) => `${uid}.me`;
export const unkeptUid = (uid: string) => (uid.endsWith('.me') ? uid.slice(0, -3) : uid);
/** Preferences, first-person notes and notes about "the user" are usually about the person. */
const FIRST_PERSON = /\b(I|I'm|I've|I'd)\b/;
const ABOUT_YOU = /\b(me|my|mine|the user|user (prefers|likes|wants|has|had)|user['’]s)\b/i;
/**
 * Whether a note reads as being about its author. Clients keep such notes from a team the first
 * time; a server moving a private project into a team keeps them to the author's computers (0.20).
 */
export const looksPersonal = (note: { type?: unknown; text?: unknown }, names: string[] = []) => {
  const text = String(note.text ?? '');
  return (
    note.type === 'preference' ||
    FIRST_PERSON.test(text) ||
    ABOUT_YOU.test(text) ||
    names.some((name) => name.length > 2 && new RegExp(`\\b${name}\\b`, 'i').test(text))
  );
};
/** A person's name as the words that make a note about them. */
export const nameWords = (name: string) => name.split(/\s+/).filter((w) => /^[\p{L}'-]+$/u.test(w));
/** What a server built from this code offers (InfoResponse.features). */
/**
 * `run-agent` (0.23): run records may say which agent did the experiments. A server without it
 * refuses a record with that field, so clients send it only where it is offered.
 * `merge` (0.25): `POST /v1/projects/:id/merge {into, seen}` merges a project of your private
 * workspace into another of your projects, records and all; `me?merged=1` lists merged projects
 * with `mergedInto`, so your other computers follow. A push to a merged project is refused
 * (`moved`).
 * `handoff` (0.26): records of kind `handoff` in a team's project (ADR 0006). Clients from 0.20
 * store and ignore kinds they do not know, so only the sending side needs the feature.
 * `run-kind` (0.29): run records may say their kind (`optimize`, `build` or `explore`). As with
 * `run-agent`, clients send the field only where it is offered. Live cards may always carry it.
 * `run-tried` (0.30): run records may carry `tried`, the run's measured attempts (at most 40 flat
 * rows), so teammates' and the author's other computers' next runs start from them (ADR 0009).
 * As with `run-agent`, clients send the field only where it is offered. `findings` stays a list
 * of strings: clients 0.20 to 0.29 show each item as text.
 * `run-evidence` (0.33): run records may carry `evidence`, the run's `EvidenceV1`, checked with
 * `evidenceProblem`. As with `run-agent`, clients send the field only where it is offered.
 * `evidence-post` (0.33): the server posts a person's evidence card on a pull request (STEP1 E3):
 * `POST /v1/projects/:id/evidence` (`EvidencePostBody`, answered with `EvidencePostAnswer`),
 * `GET /v1/projects/:id/evidence?branch=…` (`EvidenceStateAnswer`) and the live event
 * `evidence` (`EvidenceEvent`). A client sends nothing there unless the server lists it.
 * `note-paths` (0.34): a note may carry `paths`, where it applies: 1 to 8 patterns that
 * `pathsProblem` accepts (matched by `pathMatches`), or null to clear them. As with `run-agent`,
 * clients send the field only where it is offered. Clients before 0.34 keep it in the record's
 * shadow and ignore it: the note applies everywhere there.
 * `note-use` (0.34, STEP2 R9): how often shared notes reached an agent and were cited, as totals.
 * A computer sends its own counts with `POST /v1/notes/use` (`NoteUseBody`, checked with
 * `noteUseProblem`) and reads the sums with `GET /v1/projects/:id/notes/use`; both are answered
 * with `NoteUseAnswer`. A server shows only sums, never one computer's or person's counts. A
 * client calls neither unless the server lists it.
 * `evidence-2` (0.34, STEP2 R10): evidence may be an `EvidenceV2`, version 1 with the team rules
 * for the changed files and up to 2 teammates who know the area, wherever version 1 goes: the
 * body of `POST /v1/projects/:id/evidence`, and a run record's `evidence`. `evidenceProblem` takes
 * both versions. A client sends version 2 only where the server lists it, and version 1 (the two
 * lists dropped, `evidenceV1`) to any other. A server reads rule N of a card as `rules[N - 1]`.
 * `agent-page` (0.35, STEP3 A1): records of kind `agent` in a person's own `me:` project: the page
 * about them and the rules of their MyPi (agent.ts). The newest `at` wins, deleted ones too, so a
 * server only needs `mergeOp`. A client sends one only where the server lists it. Clients from
 * 0.20 to 0.34 keep these records and ignore them.
 * `threads` (0.35, STEP3 A5): threads between two people of a team, through their MyPis: the routes,
 * sizes and allowed moves of threads.ts, and the live event `thread` to those two people. A client
 * calls none of them unless the server lists it. A server lists it once it answers those routes.
 * `switches` (0.35.8): `mypi cloud off` holds on all of a person's computers (switches.ts):
 * `POST /v1/switches`, and `switches` in `GET /v1/me`. While one is off, `POST /v1/projects` refuses that project
 * for their private workspace, with code `switched-off`. An older client shows the server's sentence.
 * `goals` (0.36, STEP4): a team's board: the routes, shapes and rules of goals.ts, and the live event `goal` to the people of
 * the goal's project. `files` (0.36): names of files that agents are about to change, with each person's yes for a project.
 * A server lists it from the day on which it takes them.
 * `results` (0.37): its dashboard has a page of what a team finished (`/app#/results`). A computer only links to it.
 * `experts` (0.39, STEP2B): records of kind `expert` in a person's own `me:` project (expert.ts), each part the newer one;
 * `GET /v1/pull?experts=1` brings them, and `GET /v1/experts` all of a person's at once. A pull without `experts=1` never
 * does: an app before 0.39 gets what it got. A server lists it from the day on which it keeps them.
 */
export const SYNC_FEATURES = [
  'keys',
  'me',
  'handbook',
  'topics',
  'run-agent',
  'merge',
  'handoff',
  'run-kind',
  'run-tried',
  'run-evidence',
  'evidence-post',
  'note-paths',
  'note-use',
  'evidence-2',
  'agent-page',
  'threads',
  'switches',
  'goals',
  'files',
  'results',
  'experts',
] as const;
/** The kinds of run: `ResearchKind` in @mypi/shared, copied here so this package needs nothing. */
export const RUN_KINDS = ['optimize', 'build', 'explore'] as const;
export const OP_ID = /^[\w-]{8,64}$/;
type Check = (value: unknown) => boolean;
const text =
  (max: number): Check =>
  (v) =>
    typeof v === 'string' && v.length <= max;
const oneOf =
  (...values: readonly unknown[]): Check =>
  (v) =>
    values.includes(v);
const flag = oneOf(true, false);
const textOrNull =
  (max: number): Check =>
  (v) =>
    v === null || text(max)(v);
const objectOrNull: Check = (v) => v === null || (typeof v === 'object' && !Array.isArray(v));
const numberOrNull: Check = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
const list =
  (max: number, item: Check): Check =>
  (v) =>
    Array.isArray(v) && v.length <= max && v.every(item);
const plain: Check = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
/** An object whose values are text, numbers or flags (one row of a table). */
const row: Check = (v) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(plain);
/** Why one pattern of a note's `paths` cannot be kept, or null. */
function patternProblem(pattern: unknown): string | null {
  if (typeof pattern !== 'string' || !pattern.length || pattern.length > LIMITS.notePath)
    return `A pattern has 1 to ${LIMITS.notePath} characters.`;
  if (hasHidden(pattern)) return 'A pattern holds a control character or one that hides text.';
  if (pattern.startsWith('/') || /^[A-Za-z]:/.test(pattern))
    return `"${pattern}" is not inside the repository. Start it with a folder or file name.`;
  if (pattern.includes('\\')) return `"${pattern}" uses \\. Put / between folders.`;
  // A last `/` means everything under that folder; anywhere else a part must have a name.
  const parts = (pattern.endsWith('/') ? pattern.slice(0, -1) : pattern).split('/');
  if (parts.includes('..') || parts.includes('.'))
    return `"${pattern}" has a . or .. part. Name the folders from the repository's top.`;
  if (parts.includes('')) return `"${pattern}" has an empty part between two slashes.`;
  if (patternWildcards(pattern) > PATTERN_WILDCARDS)
    return `"${pattern}" has more than ${PATTERN_WILDCARDS} wildcards. Use fewer * and ?.`;
  const secret = secretInPath(pattern);
  return secret ? `A pattern seems to contain ${secret}.` : null;
}
/**
 * Why a list cannot be a note's `paths` (0.34, feature `note-paths`), or null: 1 to 8 patterns,
 * each 1 to 200 characters, relative to the repository's top folder (no leading `/`, no drive
 * letter), with `/` between folders, no `.`, `..` or empty part, no control or hidden character,
 * at most 8 wildcards (`PATTERN_WILDCARDS`: each `?`, and each run of `*`), and no secret. The same
 * pattern twice is refused. `pathMatches` (paths.ts) reads them.
 */
export function pathsProblem(list: unknown): string | null {
  if (!Array.isArray(list) || !list.length || list.length > LIMITS.notePaths)
    return `Give 1 to ${LIMITS.notePaths} patterns.`;
  const seen = new Set<unknown>();
  for (const pattern of list) {
    const problem = patternProblem(pattern);
    if (problem) return problem;
    if (seen.has(pattern)) return `"${String(pattern)}" is there twice.`;
    seen.add(pattern);
  }
  return null;
}
/** The fields each kind may carry, and what each must look like. Anything else is refused. */
export const FIELDS: Record<RecordKind, Record<string, Check>> = {
  note: {
    text: text(LIMITS.noteText),
    type: oneOf(...ITEM_TYPES),
    status: oneOf(...ITEM_STATUSES),
    supersededBy: (v) => v === null || (typeof v === 'string' && UID.test(v)),
    held: flag,
    source: oneOf(...NOTE_SOURCES),
    conflict: objectOrNull,
    learned: (v) => typeof v === 'number',
    // In your `me:` project only: the project key a kept note belongs to ('' for notes about you).
    scope: (v) => v === '' || (typeof v === 'string' && keyKind(v) !== null),
    scopeName: textOrNull(200),
    /** Where it applies (0.34, feature `note-paths`); null clears them: it applies everywhere. */
    paths: (v) => v === null || pathsProblem(v) === null,
  },
  vote: { note: (v) => typeof v === 'string' && UID.test(v), value: oneOf(-1, 0, 1) },
  // A finished research run, as its author's computer summarised it. Shapes only: text is shown as text.
  run: {
    name: textOrNull(600),
    goal: textOrNull(2000),
    metric: textOrNull(600),
    direction: textOrNull(40),
    baseline: numberOrNull,
    best: numberOrNull,
    verdict: textOrNull(2000),
    line: textOrNull(2000),
    state: textOrNull(40),
    kept: (v) => numberOrNull(v) || list(60, (item) => plain(item) || row(item))(v),
    branch: textOrNull(600),
    playbook: list(60, row),
    findings: list(60, (item) => plain(item) || row(item)),
    report: textOrNull(LIMITS.report),
    experiments: (v) => numberOrNull(v) || list(60, row)(v),
    finished: numberOrNull,
    project: textOrNull(600),
    /** Who did the experiments (0.23): `claude-code/opus`, `codex/default`, a Pi model. */
    agent: textOrNull(120),
    /** What kind of run it was (0.29, feature `run-kind`). */
    kind: oneOf(...RUN_KINDS),
    /**
     * Its measured attempts (0.30, feature `run-tried`), newest first: one flat row each, with
     * the keys n, cause, change, expected, measured, base, result, gain, agent, model and at, and
     * `idea` (the title of the idea it was assigned) when it had one.
     */
    tried: list(LIMITS.tried, row),
    /**
     * Its evidence (0.33, feature `run-evidence`): one `EvidenceV1` that `evidenceProblem`
     * accepts, so a teammate's computer and the server can show its card. From 0.34 it may be an
     * `EvidenceV2`, sent only where the server offers `evidence-2`.
     */
    evidence: (v) => evidenceProblem(v) === null && JSON.stringify(v).length <= LIMITS.evidence,
  },
  comment: {
    on: (v) => typeof v === 'string' && /^(note|run):[\w:.@-]{1,200}$/.test(v),
    text: text(LIMITS.comment),
    direction: flag,
    used: flag,
    suggestion: objectOrNull,
  },
  // A session summary, in your `me:` project only: what a session was about and where it stopped.
  summary: {
    goal: textOrNull(600),
    summary: text(4000),
    decisions: list(40, text(600)),
    openThreads: list(40, text(600)),
    nextStep: textOrNull(600),
    started: numberOrNull,
    ended: numberOrNull,
    session: text(200),
    source: oneOf('compaction', 'extract', 'research', 'import'),
    scope: (v) => v === '' || (typeof v === 'string' && keyKind(v) !== null),
    scopeName: textOrNull(200),
  },
  /**
   * 0.26: work handed to teammates, in a team's project only. A copy its author made and previewed
   * (ADR 0006), never a session summary itself. `to`: one person's id, or null for the project.
   */
  handoff: {
    goal: textOrNull(600),
    done: text(4000),
    nextStep: textOrNull(600),
    openThreads: list(20, text(600)),
    to: (v) => v === null || (typeof v === 'string' && /^[\w-]{1,64}$/.test(v)),
  },
  /**
   * 0.35: your MyPi's page or one of its rules, in your `me:` project only (agent.ts). Which
   * fields go together is `agentShapeProblem`'s to say.
   */
  agent: {
    what: (v) => (AGENT_WHATS as readonly unknown[]).includes(v),
    text: (v) => isPageText(v),
    team: (v) => isPlainId(v),
    on: flag,
    answers: flag,
    code: flag,
    work: flag,
    project: (v) => isRuleProject(v),
    use: (v) => (AGENT_USES as readonly unknown[]).includes(v),
    /** A person's id, or `people`: everyone in the project. */
    person: (v) => isPlainId(v),
    notes: flag,
    about: flag,
    at: (v) => isAgentTime(v),
  },
  /** 0.39: one of your experts, in your `me:` project only (expert.ts). Which fields go together is `expertShapeProblem`'s to say. */
  expert: {
    scope: (v) => typeof v === 'string' && v.length <= 600 && ![null, 'me'].includes(keyKind(v)),
    scopeName: textOrNull(200),
    topicName: textOrNull(80),
    summary: textOrNull(4000),
    notes: list(LIMITS.expertNotes, (v) => typeof v === 'string' && UID.test(v)),
    size: (v) =>
      row(v) &&
      ['notes', 'sessions', 'used'].every((k) =>
        Number.isInteger((v as Record<string, unknown>)[k]),
      ) &&
      ['first', 'last'].every((k) => numberOrNull((v as Record<string, unknown>)[k] ?? null)),
    reason: textOrNull(300),
    lost: flag,
    named: flag,
    read: list(LIMITS.expertNotes, (v) => typeof v === 'string' && EXPERT_READ.test(v)),
    writtenAt: (v) => isExpertTime(v),
    state: oneOf(...EXPERT_RECORD_STATES),
    decided: numberOrNull,
    name: textOrNull(80),
    slug: isExpertSlug,
    own: textOrNull(600),
    chosenAt: (v) => isExpertTime(v),
  },
};
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}
/** Why a patch cannot be stored (an unknown field, a wrong value, a secret), or null. */
export function patchProblem(kind: RecordKind, patch: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(patch)) {
    const check = FIELDS[kind][key];
    if (!check) return `${kind === 'agent' ? 'An' : 'A'} ${kind} has no field "${key}".`;
    if (!check(value)) return `The ${kind} field "${key}" is not valid.`;
  }
  const shape =
    kind === 'agent'
      ? agentShapeProblem(patch)
      : kind === 'expert'
        ? expertShapeProblem(patch)
        : null;
  if (shape) return shape;
  // A run's evidence was judged by `evidenceProblem`, and a note's paths by `pathsProblem`: both
  // read paths one folder at a time. A rule's ids and project key are ones the server made or
  // already has, and a rule refused for its project's name would not reach your other computers.
  const judged =
    kind === 'run'
      ? ['evidence']
      : kind === 'note'
        ? ['paths']
        : kind === 'agent'
          ? ['team', 'person', 'project']
          : kind === 'expert'
            ? ['notes', 'scope']
            : [];
  const secret = strings(
    Object.entries(patch).flatMap(([key, v]) => (judged.includes(key) ? [] : [v])),
  )
    .map(findSecret)
    .find((s) => s);
  return secret ? `Not shared: it seems to contain ${secret}.` : null;
}
const isCount = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= LIMITS.noteUseCount;
/**
 * Why a computer's counts cannot be taken (`POST /v1/notes/use`, 0.34, feature `note-use`), or
 * null. The body is `{ counts }` and nothing else: 1 to 500 entries, each exactly `uid`, `reached`
 * and `cited`, with a note's uid once and whole numbers from 0 to 1,000,000.
 */
export function noteUseProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Send { counts }.';
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'counts') return 'Send { counts } and nothing else.';
  const counts = (body as { counts: unknown }).counts;
  if (!Array.isArray(counts) || !counts.length || counts.length > LIMITS.noteUsePerCall)
    return `Send 1 to ${LIMITS.noteUsePerCall} counts in one call.`;
  const seen = new Set<string>();
  for (const count of counts as unknown[]) {
    if (!count || typeof count !== 'object' || Array.isArray(count))
      return 'Each count is { uid, reached, cited }.';
    const entry = count as Record<string, unknown>;
    if (Object.keys(entry).sort().join() !== 'cited,reached,uid')
      return 'Each count is { uid, reached, cited } and nothing else.';
    if (typeof entry.uid !== 'string' || !UID.test(entry.uid)) return 'A count has a bad uid.';
    if (seen.has(entry.uid)) return `The note ${entry.uid} is there twice.`;
    seen.add(entry.uid);
    if (!isCount(entry.reached) || !isCount(entry.cited))
      return `Counts are whole numbers from 0 to ${LIMITS.noteUseCount.toLocaleString('en-US')}.`;
  }
  return null;
}
