import { reviewFlag } from './review.js';
import {
  commandName,
  ITEM_KINDS,
  ITEM_TYPES,
  pathsProblem,
  UserError,
  redact,
  type ItemKind,
  type ItemStatus,
  type ItemType,
  type JournalEntry,
  type MemoryItem,
  type ShareState,
} from '@mypi/shared';
import { newBatch, transaction, type Db, type Row } from './db.js';
import { labelItems, resolveProject, undoProjectChange } from './projects.js';

export interface NewItem {
  kind: ItemKind;
  type: ItemType;
  project: string | null;
  text: string;
  quote?: string | null;
  source: string;
  status?: ItemStatus;
  confidence?: number;
  created?: number;
  /** Built by code from what a run measured (0.30). */
  measured?: boolean;
  /** Where it applies (0.34): 1 to 8 patterns; none or an empty list: everywhere. */
  paths?: readonly string[] | null;
  /** Kept from the team from the start: to your own computers, or on this one. */
  kept?: Kept;
}
/** How its person keeps a note from the team: `me`, to their computers; `here`, on this one. */
export type Kept = 'me' | 'here' | null;
export const keptOf = (item: Pick<MemoryItem, 'share' | 'privateTo'>): Kept =>
  item.privateTo === 'me' ? 'me' : item.share === 'private' ? 'here' : null;
export type ItemPatch = Partial<
  Pick<
    MemoryItem,
    | 'text'
    | 'quote'
    | 'status'
    | 'supersededBy'
    | 'confidence'
    | 'type'
    | 'kind'
    | 'project'
    | 'share'
    | 'privateTo'
    | 'held'
    | 'paths'
  >
>;
const columns: Record<string, string> = {
  text: 'text',
  quote: 'quote',
  status: 'status',
  supersededBy: 'superseded_by',
  confidence: 'confidence',
  type: 'type',
  kind: 'kind',
  project: 'project',
  share: 'share',
  held: 'held',
  privateTo: 'private_to',
  paths: 'paths',
};
/**
 * A note's paths as the table keeps them (0.34): a JSON list, or null for none, which an empty list
 * also means. A list that cannot be kept is refused in words.
 */
export function storedPaths(paths: readonly string[] | null | undefined): string | null {
  if (!paths || !paths.length) return null;
  const problem = pathsProblem(paths);
  if (problem) throw new UserError(problem, 'Write paths like tests/** or src/db/*.ts.');
  return JSON.stringify(paths);
}
/** A note's paths from the table: the list, or null when there is none or it cannot be read. */
function readPaths(value: unknown): string[] | null {
  if (typeof value !== 'string') return null;
  try {
    const list: unknown = JSON.parse(value);
    return Array.isArray(list) && list.length && list.every((p) => typeof p === 'string')
      ? (list as string[])
      : null;
  } catch {
    return null;
  }
}
/** Paths from elsewhere (a server, the journal), kept when valid: never an error mid-pull. */
const remotePaths = (paths: readonly string[] | null) =>
  paths && paths.length && !pathsProblem(paths) ? JSON.stringify(paths) : null;
/** What a person may change on a teammate's note (the rest is theirs). */
const TEAMMATE_FIELDS = new Set(['status', 'supersededBy', 'held', 'share']);
/** A note as it arrives from a server: a teammate's, or your own from another computer. */
export interface RemoteNote {
  /** Notes about you have no project (0.20; default 'project'). */
  kind?: ItemKind;
  project: string | null;
  /** 'me': kept to your own computers (it came from your `me:` project). */
  privateTo?: 'me' | null;
  text: string;
  type: ItemType;
  status: ItemStatus;
  supersededBy: number | null;
  held: boolean;
  /** null: your own note (from another computer). */
  author: string | null;
  /** When it was learned. A note already here takes it only when it is earlier (0.34). */
  created: number;
  /**
   * Where it applies (0.34): a list, or null when they were cleared. Left out (undefined): the
   * server said nothing about them, and the paths here stay as they are.
   */
  paths?: string[] | null;
}
const SELECT = `SELECT i.*, coalesce(p.label, p.name) AS project_name, u.name AS author_name FROM items i
  LEFT JOIN projects p ON p.id = i.project LEFT JOIN team_users u ON u.id = i.author`;
export function toItem(row: Row): MemoryItem {
  return {
    id: Number(row.id),
    kind: row.kind as ItemKind,
    type: row.type as ItemType,
    project: (row.project as string | null) ?? null,
    projectName: (row.project_name as string | null | undefined) ?? null,
    text: String(row.text),
    quote: (row.quote as string | null) ?? null,
    source: String(row.source),
    status: row.status as ItemStatus,
    supersededBy: row.superseded_by == null ? null : Number(row.superseded_by),
    confidence: Number(row.confidence),
    created: Number(row.created),
    updated: Number(row.updated),
    lastUsed: row.last_used == null ? null : Number(row.last_used),
    useCount: Number(row.use_count),
    cited: Number(row.cited ?? 0),
    applied: Number(row.applied ?? 0),
    injected: Number(row.injected),
    helpful: Number(row.helpful),
    unhelpful: Number(row.unhelpful),
    topic: row.topic == null ? null : Number(row.topic),
    uid: String(row.uid ?? ''),
    author: (row.author as string | null) ?? null,
    authorName: (row.author_name as string | null | undefined) ?? null,
    share: (row.share as ShareState | undefined) ?? 'local',
    held: !!row.held,
    privateTo: row.private_to === 'me' ? 'me' : null,
    hidden: !!row.hidden,
    votes: Number(row.votes ?? 0),
    review: reviewFlag(row.review),
    measured: !!row.measured,
    paths: readPaths(row.paths),
  };
}
export function cleanText(text: string, max = 600): string {
  const value = redact(text).replace(/\s+/g, ' ').trim();
  if (!value) throw new UserError('Memory text is empty.');
  if (Array.from(value).length <= max) return value;
  const cut = Array.from(value).slice(0, max).join('');
  const sentence = cut.lastIndexOf('. ');
  return sentence > max * 0.5 ? cut.slice(0, sentence + 1) : `${cut.slice(0, max - 1)}…`;
}

/** Memory items with a journal: every change can be undone. */
export class Items {
  /** Called after every change a person or MyPi makes (not for teammates' changes or usage counts). */
  onChange?: ((before: MemoryItem | null, after: MemoryItem | null) => void) | undefined;
  /** Called instead of changing a teammate's note automatically. */
  onSuggest?: ((item: MemoryItem, patch: ItemPatch, cause: string) => void) | undefined;
  constructor(readonly db: Db) {}

  get(id: number): MemoryItem | undefined {
    const row = this.db.prepare(`${SELECT} WHERE i.id = ?`).get(id) as Row | undefined;
    return row ? toItem(row) : undefined;
  }
  require(id: number): MemoryItem {
    const item = this.get(id);
    if (!item)
      throw new UserError(
        `No memory #${id}.`,
        `List memories with \`${commandName()} memory list\`.`,
        'NOT_FOUND',
      );
    return item;
  }
  /**
   * Notes of one type that name where they apply (0.34), in these projects: active or pinned, not
   * waiting for an OK or hidden, and not kept from the team. Newest first.
   */
  placed(projects: string[], type: ItemType): MemoryItem[] {
    return this.shared(projects, type, true);
  }
  /**
   * Notes of one type the team shares in these projects (0.34): as `placed`, with or without paths.
   * For conventions in a team's project and its handbook, these are its team rules.
   */
  shared(projects: string[], type: ItemType, placedOnly = false): MemoryItem[] {
    if (!projects.length) return [];
    return (
      this.db
        .prepare(
          `${SELECT} WHERE i.kind = 'project' AND i.project IN (${projects.map(() => '?').join(',')})
           AND i.type = ? ${placedOnly ? 'AND i.paths IS NOT NULL' : ''}
           AND i.status IN ('active', 'pinned')
           AND i.held = 0 AND i.hidden = 0 AND i.private_to IS NULL
           AND i.share NOT IN ('private', 'blocked')
           ORDER BY i.created DESC, i.id DESC LIMIT 500`,
        )
        .all(...projects, type) as Row[]
    ).map(toItem);
  }
  list(
    filter: {
      project?: string | null;
      status?: ItemStatus[];
      kind?: ItemKind;
      limit?: number;
      query?: string;
      /** Leave out notes waiting for a teammate's OK and notes you hid. */
      recall?: boolean;
      /** Only notes flagged for a look. */
      review?: boolean;
    } = {},
  ): MemoryItem[] {
    const where: string[] = [];
    const params: (string | number | null)[] = [];
    const statuses = filter.status ?? ['active', 'pinned'];
    where.push(`i.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
    if (filter.kind) {
      where.push('i.kind = ?');
      params.push(filter.kind);
    }
    if (filter.project !== undefined) {
      where.push("(i.kind = 'profile' OR i.project = ?)");
      params.push(filter.project);
    }
    if (filter.query) {
      where.push('i.text LIKE ?');
      params.push(`%${filter.query}%`);
    }
    if (filter.recall) where.push('i.held = 0 AND i.hidden = 0');
    if (filter.review) where.push(`json_extract(i.review, '$.reason') IS NOT NULL`);
    params.push(filter.limit ?? 200);
    const items = (
      this.db
        .prepare(
          `${SELECT} WHERE ${where.join(' AND ')} ORDER BY (i.status = 'pinned') DESC, i.updated DESC LIMIT ?`,
        )
        .all(...params) as Row[]
    ).map(toItem);
    return labelItems(this.db, items);
  }
  counts(): Record<ItemStatus, number> {
    const result = { active: 0, pinned: 0, retired: 0, superseded: 0 };
    for (const row of this.db
      .prepare('SELECT status, count(*) AS n FROM items GROUP BY status')
      .all() as Row[])
      result[row.status as ItemStatus] = Number(row.n);
    return result;
  }
  add(input: NewItem, cause: string, batch = newBatch('add')): MemoryItem {
    if (!ITEM_KINDS.includes(input.kind) || !ITEM_TYPES.includes(input.type))
      throw new UserError(`Unknown memory kind/type ${input.kind}/${input.type}.`);
    // A stale id (from before a merge) lands in the project its notes moved into.
    const project =
      input.kind === 'profile' || !input.project ? null : resolveProject(this.db, input.project);
    if (input.kind === 'project' && !project)
      throw new UserError('A project memory needs a project.');
    const now = Date.now();
    return transaction(this.db, () => {
      const result = this.db
        .prepare(
          `INSERT INTO items(kind, type, project, text, quote, source, status, confidence, created, updated,
             measured, paths, share, private_to)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.kind,
          input.type,
          project,
          cleanText(input.text),
          input.quote ? cleanText(input.quote, 300) : null,
          input.source,
          input.status ?? 'active',
          Math.min(1, Math.max(0, input.confidence ?? 0.7)),
          input.created ?? now,
          now,
          Number(input.measured ?? false),
          storedPaths(input.paths),
          input.kept ? 'private' : 'local',
          input.kept === 'me' ? 'me' : null,
        );
      const item = this.require(Number(result.lastInsertRowid));
      this.log(batch, 'add', item.id, null, item, cause);
      return item;
    });
  }
  update(
    id: number,
    patch: ItemPatch,
    op: string,
    cause: string,
    batch = newBatch(op),
  ): MemoryItem {
    return transaction(this.db, () => {
      const before = this.require(id);
      if (before.author) {
        // A teammate's note: MyPi suggests instead of changing it, and people correct it instead.
        if (!cause.startsWith('user')) {
          this.onSuggest?.(before, patch, cause);
          return before;
        }
        const theirs = Object.keys(patch).find((key) => !TEAMMATE_FIELDS.has(key));
        if (theirs)
          throw new UserError(
            `[m:${id}] is ${before.authorName ?? 'a teammate'}'s note.`,
            `Correct it instead (\`${commandName()} memory edit ${id} "…"\`); your correction replaces it for everyone.`,
          );
      }
      const sets: string[] = [];
      const params: (string | number | null)[] = [];
      for (const [key, value] of Object.entries(patch)) {
        const column = columns[key];
        if (!column || value === undefined) continue;
        sets.push(`${column} = ?`);
        params.push(
          key === 'text'
            ? cleanText(String(value))
            : key === 'paths'
              ? storedPaths(value as string[] | null)
              : typeof value === 'boolean'
                ? Number(value)
                : (value as string | number | null),
        );
      }
      if (sets.length) {
        // A corrected, retired or replaced note no longer needs a look.
        if ('text' in patch || 'status' in patch) sets.push('review = NULL');
        sets.push('updated = ?');
        params.push(Date.now(), id);
        this.db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      }
      const after = this.require(id);
      this.log(batch, op, id, before, after, cause);
      return after;
    });
  }
  /** Pin or unpin; a retired or replaced note must be restored first. */
  pin(id: number, pinned: boolean, cause: string, batch?: string): MemoryItem {
    const item = this.require(id);
    if (item.status === 'superseded' || item.status === 'retired')
      throw new UserError(`[m:${id}] is ${item.status}; restore it first.`);
    return this.update(
      id,
      { status: pinned ? 'pinned' : 'active' },
      pinned ? 'pin' : 'unpin',
      cause,
      batch,
    );
  }
  /**
   * Replace an item with corrected text: the old one is kept as superseded. The new one applies
   * where the old one did, unless `paths` says otherwise (0.34; null or an empty list: everywhere).
   */
  supersede(
    id: number,
    text: string,
    cause: string,
    batch = newBatch('supersede'),
    quote?: string | null,
    source?: string,
    paths?: readonly string[] | null,
  ) {
    return transaction(this.db, () => {
      const old = this.require(id);
      // An imported note's source is unique to it; its replacement says where the new text came from.
      const from =
        source ??
        (cause.startsWith('user') ? 'user' : old.source.startsWith('import:') ? cause : old.source);
      const next = this.add(
        {
          kind: old.kind,
          type: old.type,
          project: old.project,
          text,
          quote: quote ?? null,
          source: from,
          status: old.status === 'pinned' ? 'pinned' : 'active',
          confidence: Math.max(old.confidence, 0.8),
          paths: paths === undefined ? (old.paths ?? null) : paths,
          // A note kept from the team stays so in its new words: only its person shares it.
          kept: keptOf(old),
        },
        cause,
        batch,
      );
      this.update(id, { status: 'superseded', supersededBy: next.id }, 'supersede', cause, batch);
      return next;
    });
  }
  /** Delete an item (a teammate's note is hidden for you). The journal keeps a copy for undo unless purge is set. */
  forget(id: number, cause: string, purge = false, batch = newBatch('forget')): void {
    transaction(this.db, () => {
      const before = this.require(id);
      if (before.author) {
        this.db.prepare('UPDATE items SET hidden = 1 WHERE id = ?').run(id);
        return this.log(batch, 'hide', id, before, this.require(id), cause);
      }
      this.db.prepare('DELETE FROM items WHERE id = ?').run(id);
      this.db.prepare("DELETE FROM vectors WHERE owner = 'item' AND id = ?").run(id);
      if (purge)
        this.db.prepare('UPDATE journal SET before = NULL, after = NULL WHERE item = ?').run(id);
      this.log(batch, 'forget', id, purge ? null : before, null, cause);
    });
  }
  feedback(id: number, helpful: boolean, cause = 'user'): MemoryItem {
    const column = helpful ? 'helpful' : 'unhelpful';
    return transaction(this.db, () => {
      const before = this.require(id);
      this.db.prepare(`UPDATE items SET ${column} = ${column} + 1 WHERE id = ?`).run(id);
      const after = this.require(id);
      this.log(newBatch('feedback'), 'feedback', id, before, after, cause);
      return after;
    });
  }
  /** Usage counters change ranking only; they are not journaled. */
  markInjected(ids: number[], at = Date.now()) {
    const statement = this.db.prepare('UPDATE items SET injected = injected + 1 WHERE id = ?');
    transaction(this.db, () => ids.forEach((id) => statement.run(id)));
    void at;
  }
  markUsed(ids: number[], at = Date.now()) {
    const statement = this.db.prepare(
      'UPDATE items SET use_count = use_count + 1, last_used = ? WHERE id = ?',
    );
    transaction(this.db, () => ids.forEach((id) => statement.run(at, id)));
  }
  touch(id: number) {
    this.db.prepare('UPDATE items SET updated = ? WHERE id = ?').run(Date.now(), id);
  }
  /** Apply a teammate's change from the team server (journaled as 'sync'; not undoable). */
  applyRemote(uid: string, note: RemoteNote | null, batch: string): number | null {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
      const before = row ? this.require(Number(row.id)) : null;
      if (!note) {
        if (before) {
          this.db.prepare('DELETE FROM items WHERE id = ?').run(before.id);
          this.db.prepare("DELETE FROM vectors WHERE owner = 'item' AND id = ?").run(before.id);
          this.log(batch, 'sync', before.id, before, null, 'team');
        }
        return null;
      }
      const fields = [note.text, note.type, note.status, note.supersededBy, Number(note.held)];
      // Paths the server said nothing about stay as they are here (0.34).
      const paths = note.paths === undefined ? undefined : remotePaths(note.paths);
      const kind = note.kind ?? 'project';
      const project = kind === 'profile' ? null : note.project;
      const share = note.privateTo === 'me' ? 'private' : 'shared';
      let id = before?.id;
      if (before)
        this.db
          .prepare(
            `UPDATE items SET text = ?, type = ?, status = ?, superseded_by = ?, held = ?, updated = ?,
               kind = ?, project = ?, private_to = ?, ${paths === undefined ? '' : 'paths = ?,'}
               created = min(created, ?),
               share = CASE WHEN author IS NULL AND ? = 'shared' THEN share ELSE ? END WHERE id = ?`,
          )
          .run(
            ...fields,
            Date.now(),
            kind,
            project,
            note.privateTo ?? null,
            ...(paths === undefined ? [] : [paths]),
            note.created,
            share,
            share,
            before.id,
          );
      else
        id = Number(
          this.db
            .prepare(
              `INSERT INTO items(uid, kind, project, text, type, status, superseded_by, held, source, author,
                 share, private_to, confidence, created, updated, paths)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'team', ?, ?, ?, 0.8, ?, ?, ?)`,
            )
            .run(
              uid,
              kind,
              project,
              ...fields,
              note.author,
              share,
              note.privateTo ?? null,
              note.created,
              Date.now(),
              paths ?? null,
            ).lastInsertRowid,
        );
      this.log(batch, 'sync', id!, before, this.require(id!), 'team');
      return id!;
    });
  }
  private log(
    batch: string,
    op: string,
    item: number,
    before: unknown,
    after: unknown,
    cause: string,
  ) {
    if (!['feedback', 'topic', 'sync', 'hide'].includes(op))
      this.onChange?.(before as MemoryItem | null, after as MemoryItem | null);
    this.db
      .prepare(
        'INSERT INTO journal(batch, at, op, item, before, after, cause) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        batch,
        Date.now(),
        op,
        item,
        before ? JSON.stringify(before) : null,
        after ? JSON.stringify(after) : null,
        cause,
      );
  }
  journal(limit = 50, batch?: string): JournalEntry[] {
    const rows = (
      batch
        ? this.db.prepare('SELECT * FROM journal WHERE batch = ? ORDER BY id DESC').all(batch)
        : this.db.prepare('SELECT * FROM journal ORDER BY id DESC LIMIT ?').all(limit)
    ) as Row[];
    return rows.map((row) => ({
      id: Number(row.id),
      batch: String(row.batch),
      at: Number(row.at),
      op: String(row.op),
      item: Number(row.item),
      before: row.before ? (JSON.parse(String(row.before)) as Partial<MemoryItem>) : null,
      after: row.after ? (JSON.parse(String(row.after)) as Partial<MemoryItem>) : null,
      cause: String(row.cause),
      undone: Boolean(row.undone),
    }));
  }
  /** Undo a batch (default: the most recent one that isn't undone yet). Returns the batch id. */
  /**
   * Put notes into topics. Journaled as 'topic' entries (undone only by naming the batch) and
   * without touching `updated`, so recall ranking is unaffected.
   */
  setTopics(
    assignments: { id: number; topic: number | null; by: 'auto' | 'user' }[],
    batch: string,
    cause: string,
  ) {
    let changes = 0;
    for (const a of assignments) {
      const row = this.db.prepare('SELECT topic, topic_by FROM items WHERE id = ?').get(a.id) as
        | Row
        | undefined;
      if (!row) continue;
      const before = {
        topic: row.topic == null ? null : Number(row.topic),
        topicBy: row.topic_by ?? null,
      };
      if (before.topic === a.topic && before.topicBy === a.by) continue;
      this.db
        .prepare('UPDATE items SET topic = ?, topic_by = ? WHERE id = ?')
        .run(a.topic, a.by, a.id);
      this.log(batch, 'topic', a.id, before, { topic: a.topic, topicBy: a.by }, cause);
      changes++;
    }
    return changes;
  }
  undo(batch?: string): { batch: string; changes: number } {
    return transaction(this.db, () => {
      // A short id from `memory journal` is the end of a batch id.
      const full =
        batch &&
        (
          this.db
            .prepare(
              'SELECT batch FROM journal WHERE batch = ? OR substr(batch, -length(?)) = ? ORDER BY id DESC LIMIT 1',
            )
            .get(batch, batch, batch) as Row | undefined
        )?.batch;
      const target =
        (full ? String(full) : batch) ??
        (
          this.db
            .prepare(
              "SELECT batch FROM journal WHERE undone = 0 AND op NOT IN ('feedback','topic','sync') ORDER BY id DESC LIMIT 1",
            )
            .get() as Row | undefined
        )?.batch;
      if (!target) throw new UserError('Nothing to undo.');
      const entries = this.journal(10000, String(target)).filter(
        (entry) => !entry.undone && entry.op !== 'sync',
      );
      if (!entries.length) throw new UserError(`Nothing to undo in ${target}.`);
      for (const entry of entries) {
        if (entry.op === 'merge' || entry.op === 'rename') {
          undoProjectChange(this.db, entry.op, entry.before as Record<string, unknown>);
          this.db.prepare('UPDATE journal SET undone = 1 WHERE id = ?').run(entry.id);
          continue;
        }
        if (entry.op === 'topic') {
          const before = (entry.before ?? {}) as { topic?: number | null; topicBy?: string | null };
          this.db
            .prepare('UPDATE items SET topic = ?, topic_by = ? WHERE id = ?')
            .run(before.topic ?? null, before.topicBy ?? null, entry.item);
        } else if (entry.op === 'add')
          this.db.prepare('DELETE FROM items WHERE id = ?').run(entry.item);
        else if (entry.before) this.restore(entry.before as MemoryItem);
        this.db.prepare('UPDATE journal SET undone = 1 WHERE id = ?').run(entry.id);
        if (entry.op !== 'topic')
          this.onChange?.(entry.after as MemoryItem | null, this.get(entry.item) ?? null);
      }
      return { batch: String(target), changes: entries.length };
    });
  }
  private restore(item: MemoryItem) {
    this.db
      .prepare(
        `INSERT INTO items(id, kind, type, project, text, quote, source, status, superseded_by, confidence,
           created, updated, last_used, use_count, injected, helpful, unhelpful, uid, author, share, held, hidden,
           measured, cited, applied, votes, paths)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, type = excluded.type, project = excluded.project,
           text = excluded.text, quote = excluded.quote, status = excluded.status,
           superseded_by = excluded.superseded_by, confidence = excluded.confidence, updated = excluded.updated,
           share = excluded.share, held = excluded.held, hidden = excluded.hidden,
           paths = CASE WHEN ? THEN excluded.paths ELSE items.paths END`,
      )
      .run(
        item.id,
        item.kind,
        item.type,
        item.project && resolveProject(this.db, item.project),
        item.text,
        item.quote,
        item.source,
        item.status,
        item.supersededBy,
        item.confidence,
        item.created,
        item.updated,
        item.lastUsed,
        item.useCount,
        item.injected,
        item.helpful,
        item.unhelpful,
        item.uid || null,
        item.author ?? null,
        item.share ?? 'local',
        Number(item.held ?? false),
        Number(item.hidden ?? false),
        Number(item.measured ?? false),
        // A copy from before 0.30 has no split of its uses: they start again from none.
        item.cited ?? 0,
        item.applied ?? 0,
        item.votes ?? 0,
        remotePaths(item.paths ?? null),
        // A copy from before 0.34 says nothing of paths: the note keeps the ones it has.
        Number(item.paths !== undefined),
      );
  }
}
