import {
  localProjectId,
  redact,
  slugOf,
  UserError,
  type Expert,
  type ExpertNote,
} from '@mypi/shared';
import type { Db, Row } from './db.js';
import { resolveProject } from './projects.js';
import { projectsOf } from './topic-read.js';

/**
 * Your experts on all your computers (0.39, STEP2B in the plans, ADR 0016). One made here keeps its record's uid and the two
 * parts it last said, each with its time, in its own row of `experts`. One that came from another of your computers lives in
 * `expert_records`: it has no topic here, and goes by a number below zero. The fields are those of the protocol's
 * `ExpertRecord`, copied here so that memory needs no protocol.
 */
export interface ExpertWritten {
  scope: string;
  scopeName: string | null;
  topicName: string | null;
  summary: string | null;
  notes: string[];
  size: {
    notes: number;
    sessions: number;
    first: number | null;
    last: number | null;
    used: number;
  };
  reason: string | null;
}
export interface ExpertChosen {
  state: Expert['state'];
  decided: number | null;
  name: string | null;
  slug: string | null;
  own: string | null;
}
export type ExpertRecordData = ExpertWritten &
  ExpertChosen & { writtenAt: number; chosenAt: number };
export const WRITTEN_KEYS = [
  'scope',
  'scopeName',
  'topicName',
  'summary',
  'notes',
  'size',
  'reason',
] as const satisfies readonly (keyof ExpertWritten)[];
export const CHOSEN_KEYS = [
  'state',
  'decided',
  'name',
  'slug',
  'own',
] as const satisfies readonly (keyof ExpertChosen)[];
/** At most this many notes travel with an expert (the protocol's `LIMITS.expertNotes`). */
export const EXPERT_NOTES_SENT = 300;

const pick = <K extends string>(data: object, keys: readonly K[]) =>
  Object.fromEntries(
    keys.map((key) => [key, (data as Record<string, unknown>)[key] ?? null]),
  ) as Record<K, unknown>;
/** The two parts of a record, each as one string: what is compared to see what changed. */
export const partsOfRecord = (data: object) => ({
  written: JSON.stringify(pick(data, WRITTEN_KEYS)),
  chosen: JSON.stringify(pick(data, CHOSEN_KEYS)),
});

/** The project here that a key names, if this memory knows it. */
export function projectOfKey(db: Db, key: string): string | null {
  if (!key) return null;
  const row = db
    .prepare('SELECT id FROM projects WHERE key = ? OR id = ? ORDER BY id = ? DESC LIMIT 1')
    .get(key, localProjectId(key), localProjectId(key)) as Row | undefined;
  return row ? resolveProject(db, String(row.id)) : null;
}

/** Notes an agent may read of a project, by uid: active or pinned, neither held nor hidden. */
const NOTE = `i.kind = 'project' AND i.status IN ('active','pinned') AND i.held = 0 AND i.hidden = 0`;
function notesHere(db: Db, uids: string[], mine: Set<string>): Row[] {
  if (!uids.length) return [];
  return (
    db
      .prepare(
        `SELECT i.*, u.name AS author_name FROM items i LEFT JOIN team_users u ON u.id = i.author
         WHERE ${NOTE} AND i.uid IN (SELECT value FROM json_each(?))
         ORDER BY i.status = 'pinned' DESC, i.updated DESC, i.id DESC`,
      )
      .all(JSON.stringify(uids)) as Row[]
  ).filter((r) => mine.has(String(r.project)));
}
const dataOf = (row: Row) => JSON.parse(String(row.data)) as ExpertRecordData;

/** The experts that came from your other computers, of one project here or of all. */
export function receivedExperts(db: Db, only?: string): Expert[] {
  const wanted = only === undefined ? null : projectsOf(db, resolveProject(db, only));
  const rows = db
    .prepare('SELECT * FROM expert_records WHERE deleted = 0 ORDER BY id')
    .all() as Row[];
  return rows.flatMap((row): Expert[] => {
    const data = dataOf(row);
    const scope = projectOfKey(db, data.scope);
    // Of a project this computer does not know: listed with all, never with one project.
    if (wanted && (!scope || !wanted.has(scope))) return [];
    const id = -Number(row.id);
    const name = data.name ?? data.topicName ?? 'An expert';
    const uids = Array.isArray(data.notes) ? data.notes.map(String) : [];
    const here = scope ? notesHere(db, uids, projectsOf(db, scope)) : [];
    // Its summary was written from these notes: agents read it only while each of them is here and may be read.
    const all = here.length === uids.length;
    const words = data.own ?? (all ? data.summary : null) ?? '';
    const size = data.size ?? { notes: 0, sessions: 0, first: null, last: null, used: 0 };
    const seen = Number(row.seen);
    return [
      {
        id,
        scope: scope ?? data.scope,
        topic: 0,
        name,
        slug: data.slug ?? (slugOf(name) || `expert-${row.id}`),
        summary: redact(String(words)).replace(/\s+/g, ' ').trim(),
        from: here.map((r) => Number(r.id)),
        state: data.state,
        reason: data.reason ?? null,
        notes: size.notes,
        sessions: size.sessions,
        first: size.first,
        last: size.last,
        fresh: seen > 0 ? Math.max(0, size.notes - seen) : 0,
        changed: { name: data.name != null, summary: data.own != null },
        lost: false,
        ...(data.state === 'used' && data.slug == null ? { unnamed: true as const } : {}),
        created: Number(row.written_at),
        decided: data.decided ?? null,
        received: true,
      },
    ];
  });
}
/** The notes of one from another computer that are here: pinned first, then the newest. */
export function receivedNotes(db: Db, expert: Expert): ExpertNote[] {
  const row = db.prepare('SELECT data FROM expert_records WHERE id = ?').get(-expert.id) as
    | Row
    | undefined;
  if (!row) return [];
  const data = dataOf(row);
  const scope = projectOfKey(db, data.scope);
  if (!scope) return [];
  return notesHere(db, (data.notes ?? []).map(String), projectsOf(db, scope)).map((r) => ({
    id: Number(r.id),
    type: String(r.type),
    text: String(r.text),
    source: String(r.source),
    created: Number(r.created),
    updated: Number(r.updated),
    pinned: r.status === 'pinned',
    author: r.author ? String(r.author_name ?? '') || 'a teammate' : null,
  }));
}

/**
 * A record from the server: of each part the newer one counts, as there. One made here takes its person's choice from it;
 * one from another computer is kept whole. Returns whether anything changed here.
 */
export function applyExpertRecord(
  db: Db,
  r: { uid: string; deleted: boolean; data: Record<string, unknown> },
  now = Date.now(),
): boolean {
  const local = db.prepare('SELECT * FROM experts WHERE uid = ?').get(r.uid) as Row | undefined;
  if (local) return local && !r.deleted ? takeChoice(db, local, r.data, now) : false;
  const there = db.prepare('SELECT * FROM expert_records WHERE uid = ?').get(r.uid) as
    | Row
    | undefined;
  if (r.deleted) {
    if (!there || Number(there.deleted)) return false;
    db.prepare('UPDATE expert_records SET deleted = 1, updated = ? WHERE id = ?').run(
      now,
      Number(there.id),
    );
    return true;
  }
  const incoming = r.data as Partial<ExpertRecordData>;
  const old = there && !Number(there.deleted) ? dataOf(there) : null;
  const data: Record<string, unknown> = { ...(old ?? {}) };
  let changed = !old;
  for (const [time, keys] of [
    ['writtenAt', WRITTEN_KEYS],
    ['chosenAt', CHOSEN_KEYS],
  ] as const) {
    const at = Number(incoming[time] ?? 0);
    if (!at || (old && at <= Number(old[time] ?? 0))) continue;
    for (const key of [time, ...keys])
      data[key] = (incoming as Record<string, unknown>)[key] ?? null;
    changed = true;
  }
  if (!changed || typeof data.scope !== 'string' || !data.writtenAt || !data.chosenAt) return false;
  db.prepare(
    `INSERT INTO expert_records(uid, scope, data, written_at, chosen_at, deleted, updated) VALUES (?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(uid) DO UPDATE SET scope = excluded.scope, data = excluded.data, written_at = excluded.written_at,
       chosen_at = excluded.chosen_at, deleted = 0, updated = excluded.updated`,
  ).run(
    r.uid,
    String(data.scope),
    JSON.stringify(data),
    Number(data.writtenAt),
    Number(data.chosenAt),
    now,
  );
  return true;
}
/** One made here: its person chose on another computer, or on the dashboard, later than here. */
function takeChoice(db: Db, row: Row, data: Record<string, unknown>, now: number): boolean {
  const at = Number(data.chosenAt ?? 0);
  if (!at || at <= Number(row.chosen_at ?? 0)) return false;
  const chosen = pick(data, CHOSEN_KEYS) as unknown as ExpertChosen;
  if (!['proposed', 'used', 'aside'].includes(String(chosen.state))) return false;
  db.prepare(
    `UPDATE experts SET state = ?, decided = ?, name = ?, slug = ?, summary = ?, reason = CASE WHEN state = ? THEN reason ELSE NULL END,
       chosen = ?, chosen_at = ?, updated = ? WHERE id = ?`,
  ).run(
    chosen.state,
    chosen.decided,
    chosen.name,
    chosen.slug,
    chosen.own,
    chosen.state,
    JSON.stringify(pick(data, CHOSEN_KEYS)),
    at,
    now,
    Number(row.id),
  );
  return true;
}

/** The person decides about one from another computer, here: its part of the record changes, and goes at the next sync. */
export function changeReceived(
  db: Db,
  expert: Expert,
  change: {
    state?: Expert['state'];
    name?: string | null;
    summary?: string | null;
    seen?: boolean;
  },
  others: Expert[],
  now = Date.now(),
): void {
  const row = db.prepare('SELECT * FROM expert_records WHERE id = ?').get(-expert.id) as
    | Row
    | undefined;
  if (!row) throw new UserError(`No expert ${expert.id}.`, undefined, 'NOT_FOUND');
  const data = dataOf(row);
  const next = { ...data };
  if (change.state !== undefined && change.state !== data.state) {
    next.state = change.state;
    next.decided = change.state === 'proposed' ? null : now;
    if (change.state === 'used' && !next.slug)
      next.slug = slugOf(data.name ?? data.topicName ?? '') || `expert-${row.id}`;
  }
  if (change.name !== undefined) {
    const name =
      change.name === null ? null : redact(change.name).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (name === '') throw new UserError('Give the expert a name.', undefined, 'BAD_REQUEST');
    const slug = name
      ? slugOf(name) || `expert-${row.id}`
      : next.state === 'used'
        ? slugOf(data.topicName ?? '') || `expert-${row.id}`
        : null;
    const clash = slug && others.find((e) => e.id !== expert.id && e.slug === slug);
    if (clash)
      throw new UserError(
        `Another expert of this project is called @${clash.slug}.`,
        'Pick another name.',
        'CONFLICT',
      );
    next.name = name;
    next.slug = slug;
  }
  if (change.summary !== undefined)
    next.own =
      change.summary === null
        ? null
        : redact(change.summary).replace(/\s+/g, ' ').trim().slice(0, 600) || null;
  const chosenChanged = partsOfRecord(next).chosen !== partsOfRecord(data).chosen;
  if (chosenChanged) next.chosenAt = Math.max(now, Number(data.chosenAt) + 1);
  const seen = change.seen || chosenChanged ? (data.size?.notes ?? 0) : Number(row.seen);
  db.prepare(
    'UPDATE expert_records SET data = ?, chosen_at = ?, seen = ?, updated = ? WHERE id = ?',
  ).run(JSON.stringify(next), Number(next.chosenAt), seen, now, Number(row.id));
}

/** The uid of an expert's record on the server, once it has one: made here, or from another computer. */
export function expertUid(db: Db, e: Pick<Expert, 'id'>): string | null {
  const row = (
    e.id < 0
      ? db.prepare('SELECT uid FROM expert_records WHERE id = ?').get(-e.id)
      : db.prepare('SELECT uid FROM experts WHERE id = ?').get(e.id)
  ) as Row | undefined;
  return typeof row?.uid === 'string' ? row.uid : null;
}

/** The uids of the experts of these projects, made here or on another computer: what goes when they are switched off. */
export function expertUidsIn(db: Db, ids: readonly string[]): string[] {
  const wanted = new Set(ids.flatMap((id) => [...projectsOf(db, resolveProject(db, id))]));
  const made = (
    db.prepare('SELECT uid, scope FROM experts WHERE uid IS NOT NULL').all() as Row[]
  ).filter((r) => wanted.has(resolveProject(db, String(r.scope))));
  const came = (db.prepare('SELECT uid, scope FROM expert_records').all() as Row[]).filter((r) => {
    const scope = projectOfKey(db, String(r.scope));
    return !!scope && wanted.has(scope);
  });
  return [...made, ...came].map((r) => String(r.uid));
}

/**
 * A3 (T71): a topic another of your computers proposed already, when half its notes are that one's. Its notes by uid; the
 * records' notes too.
 */
export function proposedElsewhere(db: Db, uids: string[]): boolean {
  if (!uids.length) return false;
  const mine = new Set(uids);
  for (const row of db
    .prepare('SELECT data FROM expert_records WHERE deleted = 0')
    .all() as Row[]) {
    const theirs = (dataOf(row).notes ?? []).map(String);
    const shared = theirs.filter((uid) => mine.has(uid)).length;
    if (shared * 2 >= uids.length) return true;
  }
  return false;
}
