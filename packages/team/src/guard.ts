import {
  fromKept,
  handbookFor,
  Items,
  keptIn,
  keptOf,
  keptWords,
  readIn,
  resolveProject,
  saysAgain,
  teamRuleProjects,
  toItem,
  type Db,
  type Row,
} from '@mypi/memory';
import {
  evidenceV1,
  findSecret,
  forTeam,
  getMeta,
  ITEM_STATUSES,
  looksPersonal as personal,
  runSessionId,
  type Evidence,
  type MemoryItem,
  type ShareState,
} from '@mypi/shared';

/**
 * Words that passed a question of this file, for the place they go to (0.34.2). What carries words off
 * this computer takes no others (`TeamSync.put`, a card, a live run), and only this file makes them. So a
 * new way out has to ask here first, or it does not compile. A test holds the list of calls to the server.
 */
declare const passed: unique symbol;
export type Passed<T> = T & { readonly [passed]: true };
const pass = <T>(words: T) => words as Passed<T>;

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
 * stay with you, and those of a run that read all your notes (`memory share N` overrides it).
 */
export function shareCheck(
  item: MemoryItem,
  target: 'team' | 'personal' | boolean | null,
  names: string[] = [],
  /** It was learned by a run that read all your notes (`fromFullRun`, 0.35), so it may repeat one. */
  readAll = false,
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
  if (where === 'team' && (item.share === 'local' || item.share === 'pending')) {
    if (looksPersonal(item, names)) return { share: 'private', why: 'looks personal', keep: true };
    if (readAll) return { share: 'private', why: 'its run read all your notes', keep: true };
  }
  return { share: 'shared', text: forTeam(item.text) };
}
/**
 * Whether a run read more than the team of `workspace` has (0.35): a private one, or one that began in
 * your private workspace or in a project that did not sync. Null: it is not on this computer any more.
 */
export function readMore(db: Db, run: string, workspace: string | null): boolean | null {
  const row = db.prepare('SELECT private, reads FROM tasks WHERE id = ?').get(run) as
    | Row
    | undefined;
  return row ? !!row.private || row.reads !== `team:${workspace ?? ''}` : null;
}
/** Whether such a run learned this note, or one of which nothing is known. */
export const fromFullRun = (db: Db, item: MemoryItem, workspace: string | null): boolean =>
  !item.author &&
  item.source.startsWith('research') &&
  readMore(db, item.source.slice('research:'.length), workspace) !== false;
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
  /** Its author's name, yours too; null when it is not known. */
  author: string | null;
  /** When it was learned. */
  at: number;
}
/** The notes that stand in these projects of the server now. One of yours that you keep is not there. */
export function notesAt(db: Db, projects: readonly string[]): TheirNote[] {
  return (
    db
      .prepare(
        `SELECT r.uid, r.data, u.name, r.created FROM team_records r
         LEFT JOIN team_users u ON u.id = r.author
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
      author: typeof row.name === 'string' ? row.name : null,
      at: Math.min(Number(data.learned ?? row.created), Number(row.created)),
    };
  });
}
/**
 * Projects that went to a team while this computer did not look (`TeamSync.addProject`): what it knows of
 * their notes is from when only you saw them, until the next pull.
 */
export const UNREAD = 'team.unread';
/** The server's ids of a project a team has, and of that team's handbook. None for any other project. */
const teamPlaces = (db: Db, project: string | null): string[] => {
  const unread = getMeta<string[]>(db, UNREAD) ?? [];
  return (
    db
      .prepare(
        `SELECT id FROM team_projects WHERE personal = 0 AND remote != 'me:'
           AND project IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(teamRuleProjects(db, project) ?? [])) as Row[]
  )
    .map((row) => String(row.id))
    .filter((id) => !unread.includes(id));
};
/** What a project's team has of a note, by its number here: its words, or null for nothing. */
export type TeamHas = (note: number) => TheirNote | null;
/**
 * **The one question of what is said of a note** (0.34.2): what the team of this project has of it. Only a
 * note that stands on its server now, in that project or in the team's handbook, and in the server's
 * words. Nothing for one you keep, one about you, one on its way, one of another team, and for every note
 * when no team has the project.
 */
export function teamHas(db: Db, project: string | null): TeamHas {
  const theirs = new Map(notesAt(db, teamPlaces(db, project)).map((note) => [note.uid, note]));
  const uid = db.prepare('SELECT uid FROM items WHERE id = ?');
  return (note) => theirs.get(String((uid.get(note) as Row | undefined)?.uid)) ?? null;
}
/**
 * Your notes no team may have a word of: those about you, and those you keep in this project or in the
 * handbook of its team, where an agent that works in it reads them.
 */
export function privateNotes(db: Db, project: string | null): MemoryItem[] {
  const places = [project, handbookFor(db, project)];
  const now = db
    .prepare(
      `SELECT * FROM items WHERE author IS NULL
         AND (kind = 'profile' OR private_to = 'me' OR share = 'private')`,
    )
    .all() as Row[];
  // An entry of the journal names the project as it was: it may be merged since.
  const home = (note: MemoryItem) => (note.project ? resolveProject(db, note.project) : null);
  // One that you shared since, with the same words, is private no more.
  const open = db.prepare(
    `SELECT 1 FROM items WHERE id = ? AND text = ? AND author IS NULL AND kind = 'project'
       AND private_to IS NULL AND share = 'shared'`,
  );
  const gone = [...earlier(db)].filter((note) => !open.get(note.id, note.text));
  return [...now.map(toItem), ...gone].filter(
    (note) => note.kind === 'profile' || places.includes(home(note)),
  );
}
/** What was private once, by the last entry of the journal read for it: read once, then only what is new. */
const before = new WeakMap<Db, { last: number; notes: Map<string, MemoryItem> }>();
/**
 * Notes and words that were private and are gone, or are other words now: an agent may have read them
 * then, and a run that waited may say them still. The journal has them, unless they were deleted for good.
 */
function earlier(db: Db): Iterable<MemoryItem> {
  let seen = before.get(db);
  if (!seen) before.set(db, (seen = { last: 0, notes: new Map() }));
  const rows = db
    .prepare('SELECT id, before, after FROM journal WHERE id > ? ORDER BY id')
    .all(seen.last) as Row[];
  for (const row of rows) {
    seen.last = Number(row.id);
    for (const json of [row.before, row.after]) {
      if (!json || !/"kind":"profile"|"privateTo":"me"|"share":"private"/.test(String(json)))
        continue;
      const note = JSON.parse(String(json)) as MemoryItem;
      if (typeof note.text !== 'string' || note.author) continue;
      if (note.kind === 'profile' || keptOf(note))
        seen.notes.set(`${note.project} ${note.text}`, note);
    }
  }
  return seen.notes.values();
}
/**
 * Whether a text that a team has beside a note, its other version, says a note of the project again that you keep
 * (0.35.6). Only a tidy-up joins two notes, so no words of a note about you are there.
 */
export const saysKept = (db: Db, project: string, text: string): boolean =>
  saysAgain(
    text,
    new Items(db)
      .list({ project, kind: 'project', status: [...ITEM_STATUSES], limit: 100_000 })
      .filter((note) => !note.author && keptOf(note) !== null),
    notesAt(db, teamPlaces(db, project)).map((note) => note.text),
  );
/**
 * Whether a text that an agent proposes says a note again that no team may have a word of (0.36): one about its person, or
 * one they keep in this project. Its person is then asked before it goes.
 */
export const saysPrivate = (db: Db, project: string, text: string): boolean =>
  saysAgain(
    text,
    privateNotes(db, project),
    notesAt(db, teamPlaces(db, project)).map((note) => note.text),
  );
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
/** Evidence as the team of its project may have it, asked again at the moment it goes. */
export const cardWords = <T extends Evidence>(db: Db, project: string | null, evidence: T) =>
  pass(evidenceWords(evidence, notesAt(db, teamPlaces(db, project))));
/** The same for a server from before 0.34, which reads the first shape only. */
export const cardV1 = (evidence: Passed<Evidence>) => pass<Evidence>(evidenceV1(evidence));
/** A note was deleted for good since then: nobody can tell its words here any more, in a run that has them. */
export const deletedSince = (db: Db, at: number) =>
  !!db.prepare("SELECT 1 FROM journal WHERE op = 'forget' AND before IS NULL AND at >= ?").get(at);
/** What a run says in free words. The rest is numbers, names of things and words of a fixed list. */
const SAID = new Set(['name', 'goal', 'focus', 'report', 'findings', 'playbook', 'kept', 'tried']);
const FIXED = new Set(['section', 'status', 'result', 'agent', 'model']);
/**
 * What a run says, for a team (0.34.2). Its agents may have read your private notes, so a line, a finding
 * or an attempt that has words of one is left out. Notes the team has are no news there (`held`: other
 * places than its own, while its project moves), nor is what the run was asked to do: a person wrote that.
 * `here`: it ran on this computer. Of one that ran on another, nobody can tell here which notes its agents
 * read: its numbers go, and none of its words but its name and goal.
 *
 * A run that was given only what this team has (`tasks.reads`, 0.35) can repeat no other note: it is not looked
 * at again, which would only cost it ordinary lines.
 */
export function runWords(
  db: Db,
  {
    project,
    held,
    run,
    here = true,
  }: { project: string | null; held?: readonly string[]; run: string; here?: boolean },
  data: Record<string, unknown>,
): Passed<Record<string, unknown>> {
  const theirs = notesAt(db, held ?? teamPlaces(db, project));
  const line = (texts: unknown[]) =>
    texts
      .filter((text) => typeof text === 'string')
      .join(' ')
      .replace(/\s+/g, ' ');
  const asked = line([data.name, data.goal, data.metric]);
  // Its record may stand in another project than the one it ran in here: a merge was undone on this computer.
  const ran = db.prepare('SELECT project FROM tasks WHERE id = ?').get(run) as Row | undefined;
  const places = new Set([project, ran?.project ? String(ran.project) : project]);
  const items = new Items(db);
  const secret = keptWords(
    [...places].flatMap((place) => privateNotes(db, place)),
    {
      transcript: `user: ${asked}`,
      known: line(theirs.map((note) => note.text)),
      read: readIn(items, runSessionId(run)),
      byItself: (id) => items.keptByItself(id),
    },
  );
  const place = db
    .prepare('SELECT workspace FROM team_projects WHERE project = ? AND personal = 0')
    .get(project) as Row | undefined;
  const only = !!place && readMore(db, run, place.workspace as string | null) === false;
  const hers = (line: string) => !here || (!only && secret(line) !== null);
  const has = (value: unknown): boolean => {
    if (typeof value === 'string') return value.split('\n').some(hers);
    if (Array.isArray(value)) return value.some(has);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, part]) => !FIXED.has(key) && has(part));
  };
  const clean = (value: unknown) =>
    typeof value === 'string'
      ? value
          .split('\n')
          .filter((line) => !hers(line))
          .join('\n')
      : Array.isArray(value)
        ? value.filter((part) => !has(part))
        : value;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!here && (key === 'name' || key === 'goal')) out[key] = value;
    else if (SAID.has(key) || key === 'recent') out[key] = clean(value);
    else if (key !== 'evidence') out[key] = value;
    else if (value) {
      const e = evidenceWords(value as Evidence, theirs);
      // Evidence with a hole says something else: it goes whole, or not at all.
      if (!has([e.goal, e.tried.map((t) => t.change), e.opinion?.reasons ?? []])) out[key] = e;
    }
  }
  return pass(out);
}
/** What goes to your own `me:` project, or to your private workspace: only you see either. */
export const toHerself = (data: Record<string, unknown>) => pass(data);
/** What a person just typed for the team: a comment. */
export const typedWords = (data: { on: string; text: string; direction?: true }) =>
  pass({ ...data });
/** A vote says nothing but which note it is on; `TeamSync` sends it only where the team has that note. */
export const voteWords = (note: string, value: number) => pass({ note, value });
/** A hand-off as its author read it a moment ago (handoff.ts). */
export const shownWords = <T extends Record<string, unknown>>(draft: T) => pass(draft);
/**
 * What MyPi suggests for a teammate's note, or null when it may not say it. Never why: a model wrote the
 * reason, and it may have read all your notes. New words are looked at, as in learning.
 */
export function suggestionWords(
  items: Items,
  item: MemoryItem,
  patch: { status?: unknown; text?: unknown },
): Passed<{ on: string; text: string; suggestion: Record<string, unknown> }> | null {
  const says = (text: string, suggestion: Record<string, unknown>) =>
    pass({ on: `note:${item.uid}`, text, suggestion: { ...suggestion, cause: 'MyPi' } });
  if (patch.status === 'retired')
    return says('MyPi thinks this note is out of date.', { status: 'retired' });
  if (typeof patch.text !== 'string') return null;
  if (fromKept(patch.text, keptIn(items), { transcript: '', before: item.text })) return null;
  return says(`MyPi suggests: ${forTeam(patch.text)}`, { text: forTeam(patch.text) });
}
