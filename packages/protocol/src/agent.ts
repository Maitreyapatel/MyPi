import { sha256Hex } from './digest.js';
import { hasHidden, withoutHidden } from './evidence.js';
import { keyKind, LIMITS } from './records.js';

/**
 * Your MyPi (0.35, STEP3 A1, feature `agent-page`): the page about you, and the rules for what your
 * MyPi may use and for whom. Each is one record of kind `agent` in your own `me:` project, so your
 * computers share them and nobody else gets them.
 *
 * A record is one whole thing: it is written and replaced as a whole, never field by field, and the
 * newest `at` wins wherever two meet (`mergeOp` on the server, the same rule on each computer). A
 * rule taken back is a deleted record that keeps only `what` and `at`, so it wins the same way.
 */
export const AGENT_WHATS = ['page', 'team', 'project', 'allow'] as const;
export type AgentWhat = (typeof AGENT_WHATS)[number];
/**
 * Who gets an answer from a project's shared notes without you: its `people`, anyone in the `team`,
 * nobody (`ask`: the question comes to you with a draft), or not even a draft (`never`).
 */
export const AGENT_USES = ['people', 'team', 'ask', 'never'] as const;
export type AgentUse = (typeof AGENT_USES)[number];
/** The `person` of a "who gets more" rule for everyone in its project. */
export const EVERYONE = 'people';

/** The page: plain text, line breaks and tabs allowed. Empty: no page. */
export interface AgentPage {
  what: 'page';
  text: string;
  at: number;
}
/** One team's switch, and what your MyPi does there: answers, looks in your code, takes on work. */
export interface AgentTeam {
  what: 'team';
  team: string;
  on: boolean;
  answers: boolean;
  code: boolean;
  work: boolean;
  at: number;
}
/** One project, by its key (`keyKind`): who gets an answer from it. */
export interface AgentProject {
  what: 'project';
  project: string;
  use: AgentUse;
  at: number;
}
/**
 * "Who gets more": what one person of a team (or `EVERYONE` in the project) gets an answer from
 * besides the shared notes. `notes`: the notes you keep to your own computers and the session
 * summaries of that project. `about`: notes about you.
 */
export interface AgentAllow {
  what: 'allow';
  team: string;
  person: string;
  project: string;
  notes: boolean;
  about: boolean;
  at: number;
}
export type AgentRecord = AgentPage | AgentTeam | AgentProject | AgentAllow;
/** A record without its time, as it is made. */
export type AgentDraft =
  | Omit<AgentPage, 'at'>
  | Omit<AgentTeam, 'at'>
  | Omit<AgentProject, 'at'>
  | Omit<AgentAllow, 'at'>;

/** The fields of each record, besides `what` and `at`: exactly these. */
export const AGENT_FIELDS: Record<AgentWhat, readonly string[]> = {
  page: ['text'],
  team: ['team', 'on', 'answers', 'code', 'work'],
  project: ['project', 'use'],
  allow: ['team', 'person', 'project', 'notes', 'about'],
};
/** The latest time a date can hold. Room stays above it for "one later than the newest". */
const LATEST = 8.64e15;
export const isAgentTime = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= LATEST;
/**
 * How far past a clock the time of a record may lie. The newest one wins, so nobody could ever change or
 * take back one that is dated years ahead. A server refuses it, as it refuses such a stamp, with the
 * code `CLOCK_AHEAD`; a computer counts it as none.
 */
export const AGENT_AHEAD = 86_400_000;
export const isAhead = (at: unknown, now: number): boolean =>
  typeof at === 'number' && at > now + AGENT_AHEAD;
/**
 * The `code` of that refusal, of a record in a push, of a claim and of a switch: the clock of the computer
 * that sent it is ahead. What was refused is sent again once that is set right.
 */
export const CLOCK_AHEAD = 'clock-ahead';
/** The id of a person or a team, as servers make them. */
export const isPlainId = (v: unknown): v is string =>
  typeof v === 'string' && /^[\w-]{1,64}$/.test(v);
/** A project a rule may be about: any that can hold notes but your own `me:` project. */
export const isRuleProject = (v: unknown): v is string =>
  typeof v === 'string' && !['me', null].includes(keyKind(v));
/** Text of several lines with no other control character, and none that hides or turns text. */
export const isPlainText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length <= max && !hasHidden(v.replace(/[\n\t]/g, ' '));
/**
 * Text as a person typed or pasted it, made fit for `isPlainText`: line breaks as `\n`, what hides
 * or turns text removed, other control characters as spaces, and no space at the ends of lines.
 */
export const cleanLines = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.split('\t').map(withoutHidden).join('\t').trimEnd())
    .join('\n')
    .trim();
export const isPageText = (v: unknown) => isPlainText(v, LIMITS.agentPage);
const isWhat = (v: unknown): v is AgentWhat => (AGENT_WHATS as readonly unknown[]).includes(v);

/**
 * The id of a record: the person's id, `what`, and for all but the page a hash of what the record
 * is about (a project's key holds `/`, which an id cannot). The person's id is in it because ids
 * are unique across a server. The same rule made on two computers has the same id.
 */
export function agentUid(user: string, record: AgentDraft | AgentRecord): string {
  if (record.what === 'page') return `${user}:page`;
  const about =
    record.what === 'team'
      ? [record.team]
      : record.what === 'project'
        ? [record.project]
        : [record.team, record.person, record.project];
  return `${user}:${record.what}:${sha256Hex(JSON.stringify(about)).slice(0, 40)}`;
}
/** What a record's id says it is, when the id is one of this person's; else null. */
export function agentUidWhat(user: string, uid: string): AgentWhat | null {
  if (!uid.startsWith(`${user}:`)) return null;
  const rest = uid.slice(user.length + 1);
  if (rest === 'page') return 'page';
  const [what, hash, more] = rest.split(':');
  return isWhat(what) && what !== 'page' && !more && /^[0-9a-f]{40}$/.test(hash ?? '')
    ? what
    : null;
}
/** Why these are not the fields of one whole record, or null (each value is judged by `FIELDS`). */
export function agentShapeProblem(patch: Record<string, unknown>): string | null {
  if (!isWhat(patch.what)) return 'Say what the record is: page, team, project or allow.';
  const wanted = ['what', 'at', ...AGENT_FIELDS[patch.what]];
  const missing = wanted.find((key) => !(key in patch));
  if (missing) return `A record of "${patch.what}" needs "${missing}".`;
  const extra = Object.keys(patch).find((key) => !wanted.includes(key));
  return extra ? `A record of "${patch.what}" has no "${extra}".` : null;
}
/** Why a deletion of a record cannot be taken, or null: it carries `what` and `at`, and no more. */
export function agentDeletionProblem(patch: Record<string, unknown>): string | null {
  if (!isWhat(patch.what) || !isAgentTime(patch.at))
    return 'A rule taken back says what it was and when.';
  return Object.keys(patch).length === 2 ? null : 'A rule taken back keeps nothing else.';
}
/**
 * One line that stands for all of a person's rules and their page: the SHA-256 of every record,
 * sorted by uid, as `[uid, at, deleted, fields]`: its fields by name as `[name, value]`, or null for
 * a rule taken back, which counts too. The order of records and of fields never matters. Two
 * computers with the same records have the same print, and a record that one of them lacks,
 * whenever it was made, gives another. The stamp (the newest `at`) cannot say that: a rule made
 * earlier on a computer that was off arrives after a newer change made elsewhere. What a record
 * says counts too, since two computers that were off may change one rule at the same `at`.
 */
export function rulesPrint(
  records: readonly {
    uid: string;
    at: number;
    deleted: boolean;
    data: Readonly<Record<string, unknown>>;
  }[],
): string {
  const byName = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);
  const rows = records.map(
    (r) =>
      [r.uid, r.at, r.deleted, r.deleted ? null : Object.entries(r.data).sort(byName)] as const,
  );
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256Hex(JSON.stringify(rows));
}
