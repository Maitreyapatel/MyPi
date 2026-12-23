import { keptOf, keptWords, toItem, type Db, type Row } from '@mypi/memory';
import {
  findSecret,
  forTeam,
  looksPersonal as personal,
  runSessionId,
  type Evidence,
  type MemoryItem,
  type ShareState,
} from '@mypi/shared';

export interface Decision {
  share: ShareState;
  /** It looks personal: keep it to your own computers instead (0.20). */
  keep?: boolean;
  /** Why a note stays here, in a few words. */
  why?: string;
  /** The text as teammates see it (home folders become ~). */
  text?: string;
}
/** The same check as the server's (it lives in the protocol): a note that reads as about you. */
export const looksPersonal = (item: Pick<MemoryItem, 'type' | 'text'>, names: string[] = []) =>
  personal(item, names);
/**
 * Whether a project note may go to where its project syncs, checked every time before it is sent.
 * One you keep goes to neither: it stays on this computer, or travels in your own `me:` project (me.ts),
 * where notes about you are too. `personal`: your private workspace, which only you see; everything else
 * goes but notes with secrets. `team`: notes with secrets and, the first time, notes that look personal
 * stay with you (`memory share N` overrides it).
 */
export function shareCheck(
  item: MemoryItem,
  target: 'team' | 'personal' | boolean | null,
  names: string[] = [],
): Decision {
  const where = target === true ? 'team' : target === false ? null : target;
  if (item.kind !== 'project' || !where) return { share: 'local' };
  if (item.author) return { share: 'shared' };
  const kept = keptOf(item);
  if (kept)
    return {
      share: 'private',
      why: kept === 'me' ? 'kept to your computers' : 'kept on this computer',
    };
  const secret = findSecret(item.text);
  if (secret) return { share: 'blocked', why: `contains ${secret}` };
  if (
    where === 'team' &&
    (item.share === 'local' || item.share === 'pending') &&
    looksPersonal(item, names)
  )
    return { share: 'private', why: 'looks personal', keep: true };
  return { share: 'shared', text: forTeam(item.text) };
}
/** Where a note came from, as teammates see it (research and web notes wait for an OK). */
export const sourceKind = (source: string) =>
  source.startsWith('research')
    ? 'research'
    : /^(web|ask)/.test(source)
      ? 'web'
      : source.startsWith('import')
        ? 'import'
        : /^(user|tool|owner|manual)/.test(source)
          ? 'manual'
          : 'session';

/** A note as a team has it: the words of its record on the server, never those of the copy here. */
export interface TheirNote {
  uid: string;
  text: string;
  /** Its author's id on the server. */
  author: string;
  /** When it was learned. */
  at: number;
}
/** The notes that stand in these projects of the server now. One of yours that you keep is not there. */
export function notesAt(db: Db, projects: readonly string[]): TheirNote[] {
  return (
    db
      .prepare(
        `SELECT r.uid, r.data, r.author, r.created FROM team_records r
         LEFT JOIN items i ON i.uid = r.uid AND i.author IS NULL
         WHERE r.kind = 'note' AND r.deleted = 0 AND r.version > 0
           AND r.team IN (SELECT value FROM json_each(?))
           AND (i.id IS NULL OR (i.kind = 'project' AND i.private_to IS NULL AND i.share != 'private'))`,
      )
      .all(JSON.stringify(projects)) as Row[]
  ).map((row) => {
    const data = JSON.parse(String(row.data)) as { text?: unknown; learned?: unknown };
    return {
      uid: String(row.uid),
      text: String(data.text ?? ''),
      author: String(row.author),
      at: Math.min(Number(data.learned ?? row.created), Number(row.created)),
    };
  });
}
/** Your notes no team may have a word of: those about you, and those you keep in this project. */
export const privateNotes = (db: Db, project: string | null): MemoryItem[] =>
  (
    db
      .prepare(
        `SELECT * FROM items WHERE author IS NULL AND (kind = 'profile'
           OR (project = ? AND (private_to = 'me' OR share = 'private')))`,
      )
      .all(project) as Row[]
  ).map(toItem);
/** The notes a run read, when this computer logged them; null: it may have read any. */
function runRead(db: Db, run: string): ReadonlySet<number> | null {
  const rows = db.prepare('SELECT refs FROM recalls WHERE session = ?').all(runSessionId(run));
  if (!rows.length) return null;
  const refs = (rows as Row[]).flatMap((row) => JSON.parse(String(row.refs)) as string[]);
  return new Set(refs.filter((ref) => ref.startsWith('m:')).map((ref) => Number(ref.slice(2))));
}
/** The first line of a note, as a card quotes it. */
const firstLine = (text: string) =>
  forTeam(text.split('\n').find((line) => line.trim()) ?? '').trim();
/**
 * Evidence with the notes a team has, and no other: a quote or a rule it does not have is left out, and
 * the quote is counted as private.
 */
export function evidenceWords<T extends Evidence>(evidence: T, theirs: readonly TheirNote[]): T {
  const lines = theirs.map((note) => firstLine(note.text));
  // A long line is cut on a card, with an ellipsis.
  const quoted = (text: string) => lines.some((line) => line.startsWith(text.replace(/…$/, '')));
  const shared = evidence.relied.shared.filter((note) => quoted(note.text));
  const relied = {
    ...evidence.relied,
    shared,
    private: evidence.relied.private + evidence.relied.shared.length - shared.length,
  };
  if (evidence.v !== 2) return { ...evidence, relied };
  const uids = new Set(theirs.map((note) => note.uid));
  const rules = evidence.rules
    .filter((rule) => uids.has(rule.uid))
    .map((rule, i) => ({ ...rule, n: i + 1 }));
  return { ...evidence, relied, rules };
}
/** What a run says in free words. The rest is numbers, names of things and words of a fixed list. */
const SAID = new Set(['name', 'goal', 'focus', 'report', 'findings', 'playbook', 'kept', 'tried']);
const FIXED = new Set(['section', 'status', 'result', 'agent', 'model']);
/**
 * What a run says, for a team (0.34.2). Its agents may have read your private notes, so a line, a finding
 * or an attempt that has words of one is left out. `held`: the team's projects on the server, whose notes
 * are no news there. What the run was asked to do is not either: its person wrote that.
 */
export function runWords(
  db: Db,
  { project, held, run }: { project: string | null; held: readonly string[]; run: string },
  data: Record<string, unknown>,
): Record<string, unknown> {
  const theirs = notesAt(db, held);
  const known = [data.name, data.goal, data.metric, ...theirs.map((note) => note.text)]
    .filter((text) => typeof text === 'string')
    .join(' ')
    .replace(/\s+/g, ' ');
  const hers = keptWords(privateNotes(db, project), {
    transcript: `user: ${known}`,
    read: runRead(db, run),
  });
  const has = (value: unknown): boolean => {
    if (typeof value === 'string') return value.split('\n').some((line) => hers(line) !== null);
    if (Array.isArray(value)) return value.some(has);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, part]) => !FIXED.has(key) && has(part));
  };
  const clean = (value: unknown) =>
    typeof value === 'string'
      ? value
          .split('\n')
          .filter((line) => hers(line) === null)
          .join('\n')
      : Array.isArray(value)
        ? value.filter((part) => !has(part))
        : value;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (SAID.has(key) || key === 'recent') out[key] = clean(value);
    else if (key !== 'evidence') out[key] = value;
    else if (value) {
      const e = evidenceWords(value as Evidence, theirs);
      // Evidence with a hole says something else: it goes whole, or not at all.
      if (!has([e.goal, e.tried.map((t) => t.change), e.opinion?.reasons ?? []])) out[key] = e;
    }
  }
  return out;
}
