import { reviewFlag } from './review.js';
import {
  commandName,
  forTeam,
  ITEM_KINDS,
  ITEM_TYPES,
  looksPersonal,
  pathsProblem,
  truncate,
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
import { labelItems, resolveProject, teamSince, undoProjectChange } from './projects.js';
import { tellingWords } from './terms.js';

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
  /** No team has it before its person shares it (0.35.7): it was said before the team had the project, or so. */
  waits?: boolean;
}
/** How its person keeps a note from the team: `me`, to their computers; `here`, on this one. */
export type Kept = 'me' | 'here' | null;
export const keptOf = (item: Pick<MemoryItem, 'share' | 'privateTo'>): Kept =>
  item.privateTo === 'me' ? 'me' : item.share === 'private' ? 'here' : null;
/** What sync says of a note that is not kept: on its way, with the team, held back for a secret. */
export type OpenState = Exclude<ShareState, 'private'>;
/** An act of its person that keeps a note or shares it, by its name in the journal. */
const ACTS: readonly string[] = ['private', 'here', 'share'];
const isAct = (op: string) => ACTS.includes(op);
/**
 * What undo puts back. Of a note that is still here, only what that act changed: its words may be others
 * since, and a note that something else replaced later is still replaced.
 */
function asBefore({ before, after }: JournalEntry, now: MemoryItem | null | undefined): MemoryItem {
  const back = { ...before } as MemoryItem;
  if (!now || !after) return back;
  const [was, then] = [before, after] as Partial<MemoryItem>[] as [MemoryItem, MemoryItem];
  const kept = (...keys: (keyof MemoryItem)[]) => {
    if (keys.every((key) => JSON.stringify(was[key] ?? null) === JSON.stringify(then[key] ?? null)))
      for (const key of keys) Object.assign(back, { [key]: now[key] });
  };
  kept('status', 'supersededBy');
  for (const key of ['kind', 'type', 'project', 'text', 'quote'] as const) kept(key);
  for (const key of ['confidence', 'held', 'hidden', 'paths'] as const) kept(key);
  if (now.updated !== then.updated) back.updated = now.updated;
  return back;
}
/** Undo of a keep, refused: the note has words since that nobody shared. */
class StaysKept extends UserError {
  constructor(
    message: string,
    fix: string,
    /** Its place in the journal. */
    readonly at: number,
  ) {
    super(message, fix);
  }
}
/** What a model does of its person's notes, in the journal: Pi's agent, the others, a run, Ask MyPi. */
const BY_MODEL = /^(tool|research)\b|\((agent|assistant)\)$|^assistant$/;
/** How the journal names a note that MyPi keeps since it looks personal. */
const PERSONAL = 'looks personal';
/** What was last said of a note: that it is kept, or open; by its person here, or by another computer. */
export interface Said {
  how: 'me' | 'here' | 'open';
  by: 'user' | 'sync';
  /** Where the journal has it. */
  at?: number;
  /** The note as its person shared it. */
  shared?: MemoryItem;
  /** Its person shared it once, and took that back. */
  unshared?: boolean;
  /** Open only because its person took back what they had said: nobody said that a team may have it. */
  undone?: boolean;
  /** With `undone`: where it stood before the first of those acts. */
  was?: ShareState;
  /** MyPi keeps it since it looks personal: this computer's first look. */
  personal?: boolean;
}
/** What sync writes down of an open note (`Items.noted`). */
export type Noted = 'listed' | 'passed' | 'left';
/** How a note was written on this computer (`Items.born`). */
export interface Born {
  project: string | null;
  /** Where the journal has it, and when that was. */
  entry: number;
  at: number;
  /** It had to wait for its person from the start (`NewItem.waits`). */
  waits: boolean;
}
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
  held: 'held',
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
const TEAMMATE_FIELDS = new Set(['status', 'supersededBy', 'held']);
/** A note as it arrives from a server: a teammate's, or your own from another computer. */
export interface RemoteNote {
  /** Notes about you have no project (0.20; default 'project'). */
  kind?: ItemKind;
  project: string | null;
  /** A note this computer has not seen yet is kept so. One that is here stays as it is (`keep`). */
  kept?: Kept;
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
  /**
   * Called after every change a person or MyPi makes (not for teammates' changes or usage counts). `sync`:
   * a note is kept or open because another computer said so.
   */
  onChange?:
    | ((before: MemoryItem | null, after: MemoryItem | null, by?: 'sync') => void)
    | undefined;
  /** New words were written for a note, and the journal says so by now: they stand as it does (0.35.7). */
  onReworded?: ((next: MemoryItem) => void) | undefined;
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
      this.log(batch, 'add', item.id, null, input.waits ? { ...item, waits: true } : item, cause);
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
    /** Its words are of a note you keep, by a model that wrote it (`keptWhenWritten`). */
    kept: Kept = null,
    /** Or it waits for you to share it (`NewItem.waits`). */
    waits = false,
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
          kept: keptOf(old) ?? kept,
          waits,
        },
        cause,
        batch,
      );
      // A teammate's note is not replaced for the whole team by one that nobody there gets.
      if (old.author && (kept || waits)) return next;
      this.update(id, { status: 'superseded', supersededBy: next.id }, 'supersede', cause, batch);
      this.onReworded?.(next);
      return this.require(next.id);
    });
  }
  /**
   * **The one function that keeps a note from the team, or shares it.** `me`: to your own computers;
   * `here`: on this one; null: shared. Nothing else writes `share` or `private_to` of a kept note, and
   * `mark` passes over one.
   *
   * By its person, it is an act: journaled under its own name (`private`, `here`, `share`) with an undo.
   * By `sync` it follows what that person said on another computer, or keeps a note that looks personal.
   *
   * Keeping holds for the note's whole line: the notes it replaced, and those that replace it. Sharing is
   * for this note alone: earlier words that were kept stay so.
   */
  keep(
    id: number,
    how: Kept,
    {
      by = 'user',
      line = true,
      personal = false,
      batch,
    }: {
      by?: Said['by'];
      line?: boolean | readonly number[];
      /** MyPi keeps it since it looks personal. */
      personal?: boolean;
      batch?: string;
    } = {},
  ): MemoryItem {
    return transaction(this.db, () => {
      const item = this.require(id);
      if (item.author)
        throw new UserError(
          `[m:${id}] is ${item.authorName ?? 'a teammate'}'s note.`,
          'Only its author keeps it from the team.',
        );
      const act = how === 'me' ? 'private' : how === 'here' ? 'here' : 'share';
      const op = by === 'user' ? act : 'sync';
      const name = by === 'user' ? act : how ? 'kept' : 'shared';
      const into = batch ?? newBatch(name);
      const others = (how && line ? (line === true ? this.line(id) : line) : []).filter(
        (n) => n !== id,
      );
      const linked = by === 'sync' && others.length ? this.linkedAt([id, ...others]) : 0;
      for (const n of [id, ...others]) {
        const before = this.require(n);
        // Another computer's word is no news for a note of the line that its person shared by itself, as it
        // stands in this line, or kept by itself on this computer.
        const said = by === 'sync' && n !== id ? this.said(n) : null;
        if (said?.how === 'open' && (said.at ?? 0) > linked) continue;
        if (said?.how !== 'open' && said?.by === 'user') continue;
        const same = keptOf(before) === how && (how !== null || before.share === 'shared');
        // Kept already, but not by this person's word: now it is.
        if (same && (by === 'sync' || (n !== id && this.said(n)?.by === 'user'))) continue;
        this.setKept(n, how ? 'private' : 'shared', how === 'me' ? 'me' : null);
        if (n === id && by === 'user') this.touch(n);
        const after = this.require(n);
        this.log(into, op, n, before, after, by === 'user' ? 'user' : personal ? PERSONAL : name);
        if (op === 'sync') this.onChange?.(before, after, 'sync');
      }
      return this.require(id);
    });
  }
  private setKept(id: number, share: ShareState, privateTo: 'me' | null) {
    this.db
      .prepare('UPDATE items SET share = ?, private_to = ? WHERE id = ?')
      .run(share, privateTo, id);
  }
  /** What sync says of a note of yours. It says nothing of one you keep. */
  mark(id: number, state: OpenState) {
    this.db
      .prepare(
        `UPDATE items SET share = ? WHERE id = ? AND author IS NULL AND share != 'private'
           AND private_to IS NULL`,
      )
      .run(state, id);
  }
  /**
   * The notes a note replaced and those that replace it, its own number first. Yours only. `without`: not
   * by way of that one. One that the tidy put its words into counts as long as it has them, also when the
   * note was restored since.
   */
  line(id: number, without?: number): number[] {
    const next = this.db.prepare('SELECT superseded_by AS id FROM items WHERE id = ?');
    const last = this.db.prepare('SELECT id FROM items WHERE superseded_by = ?');
    const mine = this.db.prepare('SELECT 1 FROM items WHERE id = ? AND author IS NULL');
    const found = new Set<number>();
    const queue = [id];
    for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
      if (n === without || found.has(n) || !mine.get(n)) continue;
      found.add(n);
      for (const row of [...(next.all(n) as Row[]), ...(last.all(n) as Row[])])
        if (row.id !== null) queue.push(Number(row.id));
      queue.push(...this.tidiedInto(n));
    }
    return [...found];
  }
  /** The notes that the tidy merged this one into, and that still have words of it. */
  private tidiedInto(id: number): number[] {
    const rows = this.db
      .prepare(
        `SELECT json_extract(after, '$.supersededBy') AS id, json_extract(before, '$.text') AS text
         FROM journal WHERE batch GLOB 'tidy-model:*' AND op = 'supersede' AND item = ? AND undone = 0`,
      )
      .all(id) as Row[];
    return rows
      .filter((row) => {
        const into = row.id === null ? undefined : this.get(Number(row.id));
        const has = new Set(into ? tellingWords(into.text) : []);
        return tellingWords(String(row.text ?? '')).some((word) => has.has(word));
      })
      .map((row) => Number(row.id));
  }
  /** Where the journal has the last change of which of these notes replaces which. */
  private linkedAt(ids: readonly number[]): number {
    const row = this.db
      .prepare(
        `SELECT max(id) AS id FROM journal WHERE item IN (SELECT value FROM json_each(?))
           AND after IS NOT NULL
           AND json_extract(after, '$.supersededBy') IS NOT json_extract(before, '$.supersededBy')`,
      )
      .get(JSON.stringify(ids)) as Row;
    return Number(row.id ?? 0);
  }
  /**
   * Your notes that are open, though the last thing you said of them is that you keep them. MyPi before
   * 0.34.2 let undo, leaving a project or another computer take that back.
   */
  onceKept(): MemoryItem[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.id FROM journal j JOIN items i ON i.id = j.item
         WHERE (j.batch GLOB 'private:*' OR j.batch GLOB 'here:*') AND j.op IN ('private', 'here')
           AND j.undone = 0 AND i.author IS NULL AND i.kind = 'project' AND i.private_to IS NULL
           AND i.share != 'private' ORDER BY i.id`,
      )
      .all() as Row[];
    return rows
      .map((row) => this.require(Number(row.id)))
      .filter((item) => ['me', 'here'].includes(this.said(item.id)?.how ?? ''));
  }
  /** Its person shared this note by itself, as it stands in its line now: the others are kept, or may be. */
  sharedApart(id: number): boolean {
    const said = this.said(id);
    return said?.how === 'open' && (said.at ?? 0) > this.linkedAt(this.line(id));
  }
  /** When this computer began to keep a note for all of its person's, or 0. */
  keptSince(id: number): number {
    const row = this.db
      .prepare(
        `SELECT max(at) AS at FROM journal WHERE item = ? AND json_extract(after, '$.privateTo') = 'me'
           AND json_extract(before, '$.privateTo') IS NOT 'me'`,
      )
      .get(id) as Row;
    return Number(row.at ?? 0);
  }
  /** Another note of its line is one you keep. */
  fromLine = (id: number) => this.line(id).some((n) => keptOf(this.require(n)));
  /**
   * It was kept for this computer when its project came from elsewhere while that was off (`cloud-off`), by nobody's
   * word. Now the project is on again: the note is kept, or open, as it was before.
   */
  asBeforeOff(id: number): boolean {
    const [last] = this.acts(id).filter((row) => !row.undone);
    if (!String(last?.batch).startsWith('kept:cloud-off') || !last!.before) return false;
    const was = JSON.parse(String(last!.before)) as MemoryItem;
    const before = this.require(id);
    const how = keptOf(was);
    this.setKept(id, how ? 'private' : 'local', how === 'me' ? 'me' : null);
    this.log(newBatch(how ? 'kept' : 'again'), 'sync', id, before, this.require(id), 'cloud on');
    return true;
  }
  /** It was kept only since it left its project, by nobody's word, and is there again: as open as it was. */
  openAgain(id: number) {
    const before = this.require(id);
    this.setKept(id, 'shared', null);
    this.log(newBatch('again'), 'sync', id, before, this.require(id), 'again');
  }
  /** Its person shared it by itself on another computer, where it was open here already. */
  heardShared(id: number) {
    const item = this.require(id);
    if (!keptOf(item)) this.log(newBatch('shared'), 'sync', id, item, item, 'shared');
  }
  /** What was said of a note being kept or shared, the newest first. */
  private acts(id: number): Row[] {
    return this.db
      .prepare(
        `SELECT id, op, batch, cause, before, after, undone FROM journal WHERE item = ? AND (${[
          ...ACTS,
          'kept',
          'shared',
          'team-wide',
          'answer',
        ]
          .map((name) => `batch GLOB '${name}:*'`)
          .join(' OR ')}) AND op IN ('private', 'here', 'share', 'sync') ORDER BY id DESC`,
      )
      .all(id) as Row[];
  }
  /**
   * What sync writes down of an open note, for whether a team may have it (0.35.7). `listed`: its person read it on the
   * list of `mypi team share` and said yes. That is a word about many notes: it takes back none they said about this
   * one, also on a computer that this one has not heard of yet (`said`). `passed`: it was on its way there as new words
   * of a note that the team has, or by an older MyPi: what becomes of the first words since is no word about these.
   * `left`: the team had it, and has its project no more, or its person is out of it.
   */
  noted(what: Noted, id: number) {
    const item = this.require(id);
    if (!keptOf(item)) this.log(newBatch(what), 'sync', id, item, item, what);
  }
  /**
   * Whether what was said of a note, by that entry of the journal, is about the text it has now: the same, or one that
   * was written from it since. Not one from before, which undo brought back, nor what was made of that: nobody said that a
   * team may have those words.
   */
  isAbout({ id, text }: Pick<MemoryItem, 'id' | 'text'>, entry: number): boolean {
    const rows = this.db
      .prepare(
        `SELECT id, json_extract(before, '$.text') AS was, json_extract(coalesce(after, before), '$.text') AS now
         FROM journal WHERE item = ? AND (id = ? OR (id > ? AND undone = 0 AND after IS NOT NULL)) ORDER BY id`,
      )
      .all(id, entry, entry) as { id: number; was: string | null; now: string | null }[];
    if (Number(rows[0]?.id) !== entry) return false;
    let words = rows[0]!.now;
    for (const row of rows.slice(1)) if (row.was === words && row.now !== null) words = row.now;
    return words === text;
  }
  /** The last entry that says so of a note, in the project where it is now, or 0. `until`: before that one. */
  lastNoted(
    what: Noted,
    { id, project }: Pick<MemoryItem, 'id' | 'project'>,
    until = Number.MAX_SAFE_INTEGER,
  ): number {
    const row = this.db
      .prepare(
        `SELECT max(id) AS id FROM journal WHERE item = ? AND batch GLOB ? AND id < ? AND undone = 0
           AND json_extract(after, '$.project') IS ?`,
      )
      .get(id, `${what}:*`, until, project) as Row;
    return Number(row.id ?? 0);
  }
  /** How a note was written on this computer, and the entry that says so. Null: it came from another one. */
  born(id: number): Born | null {
    const row = this.db
      .prepare('SELECT id, at, op, after FROM journal WHERE item = ? ORDER BY id LIMIT 1')
      .get(id) as Row | undefined;
    if (row?.op !== 'add' || !row.after) return null;
    const { project, waits } = JSON.parse(String(row.after)) as MemoryItem & { waits?: boolean };
    return { project: project ?? null, entry: Number(row.id), at: Number(row.at), waits: !!waits };
  }
  /**
   * The note that this one was written for, to say it anew: by its person, or by what was learned (`supersede`).
   * Not one that it only took the place of, as a duplicate or by a choice: those are two notes. Also one that was
   * deleted for good since: nothing is left of its words, but that it was replaced as this one was written. `share`:
   * where the first one stood then, and in which project.
   */
  rewordingOf(id: number): { id: number; share: OpenState | null; project: string | null } | null {
    const row = this.db
      .prepare(
        `SELECT o.item, json_extract(o.before, '$.share') AS share, json_extract(o.before, '$.project') AS project
         FROM journal a
         JOIN journal o ON o.batch = a.batch AND o.op = 'supersede' AND o.item != a.item
           AND (o.after IS NULL OR json_extract(o.after, '$.supersededBy') = a.item)
         WHERE a.item = ? AND a.op = 'add' ORDER BY o.after IS NULL, o.id LIMIT 1`,
      )
      .get(id) as Row | undefined;
    if (!row) return null;
    const project = (row.project as string | null) ?? null;
    return { id: Number(row.item), share: (row.share as OpenState | null) ?? null, project };
  }
  /** A note as it is, or as it was when it was forgotten. Not one that was purged: nothing is left of that. */
  lastSeen(id: number): MemoryItem | undefined {
    const item = this.get(id);
    if (item) return item;
    // A 'topic' entry keeps where the note was put, not the note (0.38.3).
    const row = this.db
      .prepare(
        "SELECT id, coalesce(after, before) AS copy FROM journal WHERE item = ? AND op != 'topic' ORDER BY id DESC LIMIT 1",
      )
      .get(id) as Row | undefined;
    if (!row?.copy) return undefined;
    const copy = JSON.parse(String(row.copy)) as MemoryItem;
    return keptOf(copy) ? copy : { ...copy, share: this.stateOf(copy, Number(row.id)) };
  }
  /** What was last said of a note, or null: nobody kept it or shared it by itself. `until`: before that entry. */
  said(id: number, until = Number.MAX_SAFE_INTEGER): Said | null {
    const rows = this.acts(id).filter((row) => Number(row.id) < until);
    const unshared = rows.some((row) => row.op === 'share' && row.undone);
    for (const row of rows) {
      if (row.undone) continue;
      const by = row.op === 'sync' ? ('sync' as const) : ('user' as const);
      const after = row.after ? (JSON.parse(String(row.after)) as MemoryItem) : null;
      if (row.op === 'share' || String(row.batch).startsWith('shared:'))
        return { how: 'open', by, at: Number(row.id), ...(after ? { shared: after } : {}) };
      const how = (after ? keptOf(after) : null) ?? (row.op === 'here' ? 'here' : 'me');
      const personal = row.cause === PERSONAL;
      return { how, by, ...(unshared ? { unshared } : {}), ...(personal ? { personal } : {}) };
    }
    // All of it was undone: its person took it back. It is again what it was before the first of them.
    const first = rows.at(-1);
    const before = first?.before ? (JSON.parse(String(first.before)) as MemoryItem) : null;
    const was = before ? keptOf(before) : null;
    if (!first) return null;
    return was
      ? { how: was, by: 'sync', undone: true, ...(unshared ? { unshared } : {}) }
      : {
          how: 'open',
          by: 'user',
          at: Number(rows[0]!.id),
          undone: true,
          ...(unshared ? { unshared } : {}),
          ...(before?.share ? { was: before.share } : {}),
        };
  }
  /**
   * MyPi keeps this note by itself: it looks personal, or a model wrote it with words of one you keep
   * (`keptWhenWritten`). You said nothing of it, nor of a note of its line. When nobody can tell any more (it is
   * gone, it came from another computer), it counts as kept by you.
   */
  keptByItself(id: number): boolean {
    const item = this.get(id);
    if (!item || !keptOf(item)) return false;
    const said = this.said(id);
    if (said) return said.by === 'sync' && !!said.personal;
    if (this.line(id).some((n) => this.said(n)?.by === 'user')) return false;
    const first = this.db
      .prepare('SELECT op, cause, after FROM journal WHERE item = ? ORDER BY id LIMIT 1')
      .get(id) as Row | undefined;
    if (first?.op !== 'add') return false;
    const born = first.after ? keptOf(JSON.parse(String(first.after)) as MemoryItem) : null;
    // MyPi before 0.34.2 wrote nothing down when it kept one that looks personal.
    return born ? BY_MODEL.test(String(first.cause)) : looksPersonal(item);
  }
  /** A team has this note of yours: not only your private workspace, where any note is shared. */
  withTeam({ project, share }: MemoryItem): boolean {
    const team = this.db.prepare('SELECT 1 FROM team_projects WHERE project = ? AND personal = 0');
    return share === 'shared' && !!project && !!team.get(project);
  }
  /** How a note was kept that its person shared since with other words than these. */
  private keptWith({ id, text }: MemoryItem): Kept {
    const said = this.said(id);
    if (said?.how !== 'open' || !said.shared || said.shared.text === text) return null;
    const copies = this.acts(id)
      .filter((row) => !row.undone)
      .flatMap((row) => [row.after, row.before])
      .map((copy) => (copy ? keptOf(JSON.parse(String(copy)) as MemoryItem) : null));
    return copies.find((how) => how !== null) ?? null;
  }
  /** Whether a note had these words before, on this computer (as a team reads them). */
  hadText(id: number, text: string): boolean {
    const rows = this.db
      .prepare(
        `SELECT json_extract(before, '$.text') AS a, json_extract(after, '$.text') AS b FROM journal
         WHERE item = ?`,
      )
      .all(id) as { a: string | null; b: string | null }[];
    return rows.some((row) => [row.a, row.b].some((had) => had !== null && forTeam(had) === text));
  }
  /**
   * When each part of a note was changed last, by this computer's clock, and what it was here at any time before (0.35.8).
   * An undo is a change as well. Before 0.35.8 it left no time: then that of the note has to do.
   */
  history(id: number) {
    const item = this.require(id);
    // A 'topic' entry keeps where the topic maker put the note, not the note (0.38.1): read as one, a push failed on it.
    const rows = this.db
      .prepare(
        "SELECT at, undone, before, after FROM journal WHERE item = ? AND op != 'topic' ORDER BY id",
      )
      .all(id) as Row[];
    const states = rows.map((row) => ({
      at: Number(row.at),
      undone: Number(row.undone),
      ...({
        before: row.before ? JSON.parse(String(row.before)) : null,
        after: row.after ? JSON.parse(String(row.after)) : null,
      } as Record<'before' | 'after', MemoryItem | null>),
    }));
    const part = (of: (state: MemoryItem) => unknown) => {
      const say = (state: MemoryItem) => JSON.stringify(of(state) ?? null);
      const now = say(item);
      const changes = states.filter(
        ({ before, after }) => after && (!before || say(before) !== say(after)),
      );
      const last = changes.at(-1);
      const stands = last && !last.undone && say(last.after!) === now;
      const undone = Math.max(0, ...changes.map((change) => change.undone));
      const had = states.flatMap(({ before, after }) => [before, after]).filter((one) => !!one);
      return {
        at: stands ? last.at : undone > 1 ? undone : last ? item.updated : item.created,
        had: new Set(had.map(say)),
      };
    };
    return {
      text: part((state) => forTeam(state.text)),
      type: part((state) => state.type),
      status: part((state) => state.status),
      paths: part((state) => (state.paths?.length ? state.paths : null)),
    };
  }
  /** Whether the words of a note were changed on this computer, in place. */
  rewritten(id: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM journal WHERE item = ? AND op != 'sync' AND before IS NOT NULL
           AND json_extract(before, '$.text') != json_extract(after, '$.text')`,
      )
      .get(id);
  }
  /** Delete an item (a teammate's note is hidden for you). The journal keeps a copy for undo unless purge is set. */
  forget(id: number, cause: string, purge = false, batch = newBatch('forget')): void {
    transaction(this.db, () => {
      const before = this.require(id);
      if (before.author) {
        this.db.prepare('UPDATE items SET hidden = 1 WHERE id = ?').run(id);
        return this.log(batch, 'hide', id, before, this.require(id), cause);
      }
      this.remove(id);
      // Sync hears which note went, also when no copy of it stays here (0.34.2).
      this.log(batch, 'forget', id, before, null, cause);
      if (!purge) return;
      this.db.prepare('UPDATE journal SET before = NULL, after = NULL WHERE item = ?').run(id);
      // Nor what a server had of it once, before its project went from there (0.35.8, `TeamSync.was`).
      this.db
        .prepare("DELETE FROM team_records WHERE kind = 'was' AND uid IN (?1, ?1 || '.me')")
        .run(before.uid ?? '');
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
  /**
   * Apply a change from the team server (journaled as 'sync'; not undoable). It never says whether a
   * note that is here is kept: only `keep` does.
   */
  applyRemote(uid: string, note: RemoteNote | null, batch: string): number | null {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
      const before = row ? this.require(Number(row.id)) : null;
      if (!note) {
        if (before) {
          this.remove(before.id);
          this.log(batch, 'sync', before.id, before, null, 'team');
        }
        return null;
      }
      const fields = [note.text, note.type, note.status, note.supersededBy, Number(note.held)];
      // Paths the server said nothing about stay as they are here (0.34).
      const paths = note.paths === undefined ? undefined : remotePaths(note.paths);
      const kind = note.kind ?? 'project';
      const project = kind === 'profile' ? null : note.project;
      let id = before?.id;
      if (before)
        this.db
          .prepare(
            `UPDATE items SET text = ?, type = ?, status = ?, superseded_by = ?, held = ?, updated = ?,
               kind = ?, project = ?, ${paths === undefined ? '' : 'paths = ?,'}
               created = min(created, ?) WHERE id = ?`,
          )
          .run(
            ...fields,
            Date.now(),
            kind,
            project,
            ...(paths === undefined ? [] : [paths]),
            note.created,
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
              note.kept ? 'private' : 'shared',
              note.kept === 'me' ? 'me' : null,
              note.created,
              Date.now(),
              paths ?? null,
            ).lastInsertRowid,
        );
      this.log(batch, 'sync', id!, before, this.require(id!), 'team');
      return id!;
    });
  }
  /** A note goes. What it replaced is replaced by what came after it, so that they stay one line. */
  private remove(id: number) {
    this.db
      .prepare(
        `UPDATE items SET superseded_by = (SELECT nullif(superseded_by, items.id) FROM items i WHERE i.id = ?1)
         WHERE superseded_by = ?1 AND EXISTS (SELECT 1 FROM items i
           JOIN items next ON next.id = i.superseded_by WHERE i.id = ?1)`,
      )
      .run(id);
    this.db.prepare('DELETE FROM items WHERE id = ?').run(id);
    this.db.prepare("DELETE FROM vectors WHERE owner = 'item' AND id = ?").run(id);
  }
  /** How a note was kept when it was last here, if it was here again under another number since. */
  private lastWas(item: MemoryItem): Kept {
    const row = this.db
      .prepare(
        `SELECT item, coalesce(after, before) AS copy FROM journal
         WHERE json_extract(coalesce(after, before), '$.uid') = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(item.uid ?? '') as Row | undefined;
    if (!row?.copy || Number(row.item) === item.id) return null;
    return keptOf(JSON.parse(String(row.copy)) as MemoryItem);
  }
  /**
   * A note was kept on another computer after it went from this one: if undo brings it back, it is kept.
   * Returns your note that had replaced it here, which may have its words; undefined: the journal has nothing
   * of it.
   */
  keepGone(uid: string, how: 'me' | 'here'): number | null | undefined {
    const row = this.db
      .prepare(
        `SELECT item, undone, coalesce(after, before) AS copy FROM journal
         WHERE json_extract(coalesce(after, before), '$.uid') = ?
           AND NOT EXISTS (SELECT 1 FROM items WHERE id = journal.item)
         ORDER BY undone > 0, id DESC LIMIT 1`,
      )
      .get(uid) as Row | undefined;
    const was = row ? (JSON.parse(String(row.copy)) as MemoryItem) : null;
    if (!row || !was) return undefined;
    if (was.author) return null;
    const kept = { ...was, share: 'private', privateTo: how === 'me' ? 'me' : null };
    // It may be here already by its kept copy, under another number.
    if (!this.db.prepare('SELECT 1 FROM items WHERE uid = ?').get(uid))
      this.log(newBatch('kept'), 'sync', Number(row.item), was, kept, 'kept');
    const next = row.undone || was.supersededBy === null ? undefined : this.get(was.supersededBy);
    if (!next || next.author) return null;
    // Unless its person shared that one by itself, with those words.
    const said = this.said(next.id);
    const apart =
      said?.how === 'open' && (said.at ?? 0) > this.linkedAt([Number(row.item), next.id]);
    return apart ? null : next.id;
  }
  /** Whether `note` replaces this one, by way of others or not. */
  replaces(note: number, from: number): boolean {
    const next = this.db.prepare('SELECT superseded_by AS id FROM items WHERE id = ?');
    const seen = new Set<number>();
    for (let id: number | null = from; id !== null && !seen.has(id); ) {
      if (id === note) return true;
      seen.add(id);
      const row = next.get(id) as Row | undefined;
      id = row?.id == null ? null : Number(row.id);
    }
    return false;
  }
  /** One of your notes was replaced by another on another computer (`applyRemote` came first). */
  join(id: number, next: number) {
    if (id === next) return;
    this.db.prepare('UPDATE items SET superseded_by = ? WHERE id = ?').run(next, id);
  }
  private log(
    batch: string,
    op: string,
    item: number,
    before: unknown,
    after: unknown,
    cause: string,
  ) {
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
    // Written down first: who hears of it asks what was said of the note, and this is the last word (0.35.7).
    if (!['feedback', 'topic', 'sync', 'hide'].includes(op))
      this.changed(before as MemoryItem | null, after as MemoryItem | null);
  }
  private changed(before: MemoryItem | null, after: MemoryItem | null) {
    if (this.onChange) this.onChange(before, after);
    else this.unheard(String((after ?? before)?.uid ?? ''));
  }
  /**
   * Nobody listens: this computer is signed out, or its service is not there. A change of a note that a server has waits
   * for the next sync all the same (0.35.7). What it is by then, and whether it goes, is asked there (`TeamSync`).
   */
  unheard(uid: string) {
    this.db
      .prepare(
        `INSERT INTO team_outbox(kind, uid, team, op, base, due)
         SELECT kind, uid, team, lower(hex(randomblob(12))), data, ?2 FROM team_records
         WHERE kind = 'note' AND uid IN (?1, ?1 || '.me') AND deleted = 0 AND version != 0
         ON CONFLICT(kind, uid) DO NOTHING`,
      )
      .run(uid, Date.now());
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
  /**
   * A teammate gave their note other words (0.35.7). Those before are not kept on this computer: the journal says the
   * new ones wherever it has a copy of the note, and what you did with it can be undone as ever.
   */
  authorReworded(id: number, text: string) {
    for (const copy of ['before', 'after'])
      this.db
        .prepare(
          `UPDATE journal SET ${copy} = json_set(${copy}, '$.text', ?)
           WHERE item = ? AND json_extract(${copy}, '$.text') != ?`,
        )
        .run(text, id, text);
  }
  /** A teammate took these notes back: their words go from the journal too, and undo cannot bring them back. */
  forgetWords(ids: number[]) {
    if (!ids.length) return;
    this.db
      .prepare(
        `UPDATE journal SET before = NULL, after = NULL, undone = 1
         WHERE item IN (SELECT value FROM json_each(?))`,
      )
      .run(JSON.stringify(ids));
  }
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
  /** Undo a batch (default: the most recent one that isn't undone yet). Returns the batch id. */
  undo(batch?: string): { batch: string; changes: number } {
    const older = (than: number) =>
      this.db
        .prepare(
          `SELECT id, batch FROM journal WHERE undone = 0 AND op NOT IN ('feedback','topic','sync')
             AND id < ? ORDER BY id DESC LIMIT 1`,
        )
        .get(than) as { id: number; batch: string } | undefined;
    const target = batch ?? older(Number.MAX_SAFE_INTEGER)?.batch;
    if (!target) throw new UserError('Nothing to undo.');
    try {
      return this.undoBatch(target);
    } catch (error) {
      if (!(error instanceof StaysKept)) throw error;
      // It would be in the way for good. What is older goes only by its name: its person may not mean it.
      const before = older(error.at);
      const entry = before && this.journal(1, before.batch)[0];
      if (!entry) throw error;
      const words = ((entry.before ?? entry.after) as Partial<MemoryItem> | null)?.text;
      const what = `"${entry.op}"${words ? ` of "${truncate(words, 60)}"` : ''}`;
      const command = `${commandName()} memory undo ${entry.batch.slice(-8)}`;
      throw new UserError(
        error.message,
        `${error.fix} The change before it is ${what}. To undo that one: \`${command}\`.`,
      );
    }
  }
  private undoBatch(batch: string): { batch: string; changes: number } {
    return transaction(this.db, () => {
      // A short id from `memory journal` is the end of a batch id.
      const full = (
        this.db
          .prepare(
            'SELECT batch FROM journal WHERE batch = ? OR substr(batch, -length(?)) = ? ORDER BY id DESC LIMIT 1',
          )
          .get(batch, batch, batch) as Row | undefined
      )?.batch;
      const target = full ? String(full) : batch;
      const entries = this.journal(10000, target).filter(
        (entry) => !entry.undone && entry.op !== 'sync',
      );
      if (!entries.length) throw new UserError(`Nothing to undo in ${target}.`);
      // When it was undone: any number but 0 says that it is (0.35.8).
      const undone = this.db.prepare('UPDATE journal SET undone = ? WHERE id = ?');
      for (const entry of entries) {
        const was = this.get(entry.item);
        if (entry.op === 'merge' || entry.op === 'rename') {
          undoProjectChange(this.db, entry.op, entry.before as Record<string, unknown>);
          undone.run(Date.now(), entry.id);
          continue;
        }
        if (entry.op === 'topic') {
          const before = (entry.before ?? {}) as { topic?: number | null; topicBy?: string | null };
          this.db
            .prepare('UPDATE items SET topic = ?, topic_by = ? WHERE id = ?')
            .run(before.topic ?? null, before.topicBy ?? null, entry.item);
        } else if (entry.op === 'add') this.remove(entry.item);
        else if (isAct(entry.op)) this.undoAct(entry);
        else if (entry.before) this.restore(asBefore(entry, was), entry.id);
        undone.run(Date.now(), entry.id);
        if (entry.op !== 'topic') this.changed(was ?? null, this.get(entry.item) ?? null);
      }
      for (const entry of entries) if (entry.op === 'share') this.takeBackPassed(entry);
      // Kept again: so are the words that came since, unless their person shared them by themselves.
      for (const entry of entries) {
        const now = entry.op === 'share' ? this.get(entry.item) : undefined;
        if (now && keptOf(now)) this.keepLine(now.id, keptOf(now));
      }
      return { batch: target, changes: entries.length };
    });
  }
  /**
   * Words that were written for a note since its person shared it went by that alone (`noted`). It is taken back, and so is
   * that: also when the first ones are deleted for good later, and nobody can ask them any more. The team gives back what
   * it has of them by now (`TeamSync.allowed`), but for words that their person shared by themselves.
   */
  private takeBackPassed({ item, id }: Pick<JournalEntry, 'item' | 'id'>) {
    const later = this.db.prepare(
      `SELECT DISTINCT a.item FROM journal o JOIN journal a ON a.batch = o.batch AND a.op = 'add' AND a.item != o.item
         AND (o.after IS NULL OR json_extract(o.after, '$.supersededBy') = a.item)
       WHERE o.item = ? AND o.op = 'supersede' AND o.id > ?`,
    );
    const drop = this.db.prepare(
      "UPDATE journal SET undone = 1 WHERE item = ? AND batch GLOB 'passed:*' AND id > ?",
    );
    const seen = new Set([item]);
    for (const one of seen)
      for (const row of later.all(one, id) as Row[]) {
        const next = this.get(Number(row.item));
        drop.run(Number(row.item), id);
        seen.add(Number(row.item));
        if (!next || keptOf(next) || next.share !== 'shared') continue;
        this.mark(next.id, 'local');
        this.changed(next, this.require(next.id));
      }
  }
  /**
   * Undo "keep" or "share" of one note: it is as open or as kept as before, and nothing else of it
   * changes. Words written since it was kept were never shared, so undoing the keep does not share them.
   */
  private undoAct(entry: JournalEntry) {
    const now = this.get(entry.item);
    const before = entry.before as MemoryItem | null;
    if (!now || !before) return;
    // What was said of it later stands.
    if (this.acts(now.id).some((row) => Number(row.id) > entry.id && !row.undone)) return;
    const after = entry.after as MemoryItem | null;
    const kept = keptOf(before);
    const next = now.supersededBy === after?.supersededBy ? null : now.supersededBy;
    const words = next === null ? null : this.get(next);
    if (!kept && ((words && keptOf(words)) || (after && now.text !== after.text)))
      throw new StaysKept(
        `[m:${words?.id ?? now.id}] has new words since you kept it, and they stay yours.`,
        `To share them: \`${commandName()} memory share ${words?.id ?? now.id}\`.`,
        entry.id,
      );
    this.setKept(
      now.id,
      kept ? 'private' : this.stateOf(before, entry.id),
      before.privateTo ?? null,
    );
  }
  /**
   * Where an open note of an earlier time stands now: nowhere yet, when its project has left the team. Nor when a
   * team has it only since, or the note was in another project then (0.35.7): "shared" said that your own private
   * workspace had it, or that place. `entry`: of the journal, whose earlier state this is.
   */
  private stateOf(item: MemoryItem, entry: number): ShareState {
    if (item.kind === 'profile') return item.share ?? 'local';
    const project = item.project && resolveProject(this.db, item.project);
    const syncs =
      project && this.db.prepare('SELECT 1 FROM team_projects WHERE project = ?').get(project);
    if (!syncs || project !== item.project) return 'local';
    return entry > (teamSince(this.db, project)?.entry ?? 0) ? (item.share ?? 'local') : 'local';
  }
  /** The notes of a kept note's line are kept as it is, but for those their person shared. */
  private keepLine(id: number, how: Kept) {
    if (how) this.keep(id, how, { by: 'sync' });
  }
  /**
   * Put a note back as it was. Whether it is kept is not part of that: a note that is here stays as
   * kept, or as open, as it is. One that was gone comes back as it was kept.
   */
  private restore(copy: MemoryItem, entry: number) {
    // It may have come back by itself since, under another number (it was changed on another computer).
    const same = copy.uid
      ? (this.db.prepare('SELECT id FROM items WHERE uid = ?').get(copy.uid) as Row | undefined)
      : undefined;
    const item = same ? { ...copy, id: Number(same.id) } : copy;
    const here = this.get(item.id);
    this.db
      .prepare(
        `INSERT INTO items(id, kind, type, project, text, quote, source, status, superseded_by, confidence,
           created, updated, last_used, use_count, injected, helpful, unhelpful, uid, author, share, private_to,
           held, hidden, measured, cited, applied, votes, paths)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, type = excluded.type, project = excluded.project,
           text = excluded.text, quote = excluded.quote, status = excluded.status,
           superseded_by = excluded.superseded_by, confidence = excluded.confidence, updated = excluded.updated,
           held = excluded.held, hidden = excluded.hidden,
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
        item.author || keptOf(item) ? (item.share ?? 'local') : this.stateOf(item, entry),
        item.privateTo ?? null,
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
    if (item.author) return;
    // Words from a time when it was kept come back to a note that is shared now: nobody shared those.
    if (here && keptOf(item) && !keptOf(here) && here.text !== item.text)
      return this.keepLine(item.id, keptOf(item));
    // So do words of a note that was kept, and shared since with others.
    if (!(here && (keptOf(here) || here.text === item.text))) {
      const unshared = this.keptWith(item);
      if (unshared) return this.keepLine(item.id, unshared);
    }
    if (here || keptOf(item)) return;
    // This copy is from before it was kept, and it was forgotten since. Or it comes back into a line that
    // is kept since: it has the earlier words of what is kept.
    const said = this.lastWas(item) ?? this.said(item.id)?.how;
    const line = this.line(item.id).map((id) => keptOf(this.require(id)));
    const how = said === 'me' || said === 'here' ? said : line.includes('me') ? 'me' : 'here';
    if (how === said || line.some((kept) => kept !== null))
      this.keep(item.id, how, { by: 'sync', line: false });
  }
}
