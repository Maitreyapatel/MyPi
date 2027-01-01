// An import's draft (0.40, vision/import/PLAN.md T77 to T81). Sessions found in folders are indexed into a database of the
// draft's own, beside the memory, and learned there. The person's memory is only read, to skip what it has, until they
// keep notes: those join it in one journal batch that undo takes back. Drop deletes the draft and nothing else.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  UserError,
  type ForgetResult,
  type ImportFolder,
  type ImportInfo,
  type ImportPreview,
  type KeepChoice,
  type KeepResult,
  type PastImport,
  type PreviewGroup,
  type PreviewNote,
} from '@mypi/shared';
import { getMeta, newBatch, openDb, setMeta, transaction, type Db, type Row } from '../db.js';
import { addEpisode } from '../episodes.js';
import { curateScope } from '../curate.js';
import { proposeExperts } from '../experts.js';
import { extractSession, similarActive, type ExtractResult } from '../extract.js';
import { Items } from '../items.js';
import type { Embedder } from '../embeddings.js';
import type { Llm } from '../llm.js';
import { cachedProjectIdentity, resolveProject, upsertProject } from '../projects.js';
import { indexWhole, markExtracted, sessionWindow } from '../sessions.js';
import type { SourceAgent } from '../sources/types.js';
import { VectorIndex } from '../search.js';
import type { ImportAgent } from './conversation.js';
import { transcriptName, writeTranscript } from './transcript.js';
import { forgetSeen, openPlain, stillNames } from './plain.js';
import { findFiles, type Found } from './walk.js';

const empty = (): ImportInfo['found'] => ({
  sessions: 0,
  byAgent: {},
  known: 0,
  empty: 0,
  subagents: 0,
  unreadable: 0,
  projects: 0,
  since: null,
});

/** The person's memory as an import uses it: read until Keep. */
export interface MemoryParts {
  db: Db;
  items: Items;
  vectors?: VectorIndex | undefined;
  embedder?: Embedder | undefined;
}
const RUN_FILE = 'run.json';
/**
 * What one import brought into the memory, in `imports/kept/ID.json`: it stays after the draft is gone, so that Forget
 * can take it back.
 */
interface KeptRecord {
  id: string;
  at: number;
  /** The memory's notes Keep added, with when each was last changed then: one changed or seen again since stays. */
  items?: Record<string, number>;
  sessions: string[];
  /** How far into each session's transcript the import had read: daily learning may go on from there. */
  offsets?: Record<string, number>;
  notes: number;
}
const RUN_ID = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/;
const keptHome = (vault: string) => join(ImportRun.home(vault), 'kept');
async function keptRecord(vault: string, id: string): Promise<KeptRecord | null> {
  if (!RUN_ID.test(id)) return null;
  const text = await readFile(join(keptHome(vault), `${id}.json`), 'utf8').catch(() => null);
  return text ? (JSON.parse(text) as KeptRecord) : null;
}
/** What the preview showed, bound to this draft: a note with its words and project, or a project's sessions. */
const shownV = (...parts: (string | number | null)[]) =>
  createHash('sha256')
    .update(parts.map((p) => String(p ?? '')).join('\n'))
    .digest('hex')
    .slice(0, 16);

export class ImportRun {
  private items: Items;
  private vectors: VectorIndex;
  private constructor(
    readonly dir: string,
    readonly db: Db,
    public info: ImportInfo,
  ) {
    this.items = new Items(db);
    this.vectors = new VectorIndex(db);
  }
  /** The folder imports live in, beside the memory. */
  static home = (vault: string) => join(vault, 'imports');

  /** The open draft, or null. There is at most one. */
  static async open(vault: string): Promise<ImportRun | null> {
    const home = ImportRun.home(vault);
    const id = (await readFile(join(home, 'open'), 'utf8').catch(() => '')).trim();
    if (!/^[\w-]+$/.test(id)) return null;
    const dir = join(home, id);
    const info = await readFile(join(dir, RUN_FILE), 'utf8')
      .then((text) => JSON.parse(text) as ImportInfo)
      .catch(() => null);
    if (!info) return null;
    return new ImportRun(dir, openDb(join(dir, 'draft.sqlite')), info);
  }
  /** A new draft, empty. */
  static async create(vault: string, now = Date.now()): Promise<ImportRun> {
    const home = ImportRun.home(vault);
    const id = `${new Date(now).toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
    const dir = join(home, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info: ImportInfo = {
      id,
      created: now,
      folders: [],
      state: 'looking',
      found: empty(),
      calls: 0,
      learned: { sessions: 0, calls: 0, notes: 0, ms: 0 },
    };
    const run = new ImportRun(dir, openDb(join(dir, 'draft.sqlite')), info);
    await run.save();
    await writeFile(join(home, 'open'), id, { mode: 0o600 });
    return run;
  }
  /** Saves take turns: a Keep and a learning step may save at once. */
  private saving: Promise<void> = Promise.resolve();
  save(): Promise<void> {
    const next = this.saving.then(async () => {
      const path = join(this.dir, RUN_FILE);
      const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
      await writeFile(tmp, JSON.stringify(this.info, null, 2), { mode: 0o600 });
      await rename(tmp, path);
    });
    this.saving = next.catch(() => undefined);
    return next;
  }
  close() {
    this.db.close();
  }

  /**
   * Look in folders: each session the memory lacks joins the draft, indexed whole. Free: no model is asked. The state
   * goes back to where it was, or `ready`.
   */
  async look(folders: ImportFolder[], memory: Db, signal?: AbortSignal): Promise<ImportInfo> {
    const before = this.info.state;
    this.info.state = 'looking';
    for (const folder of folders)
      if (!this.info.folders.some((f) => f.path === folder.path)) this.info.folders.push(folder);
    await this.save();
    const inMemory = memory.prepare('SELECT 1 FROM sessions WHERE id = ?');
    const inDraft = this.db.prepare('SELECT 1 FROM sessions WHERE id = ?');
    const found = this.info.found;
    // Copies a reader makes lie here while it reads; one an earlier look left (the service stopped) goes now.
    const scratch = join(this.dir, 'scratch');
    await rm(scratch, { recursive: true, force: true });
    try {
      for (const file of await findFiles(folders, signal, scratch)) {
        signal?.throwIfAborted();
        if ('reader' in file)
          await this.lookInFile(file, inMemory, inDraft, scratch, signal).catch(
            (error: unknown) => {
              // One file that cannot be read (its write log went meanwhile) ends nothing: it counts as unreadable.
              if (signal?.aborted) throw error;
              found.unreadable++;
            },
          );
        else if (!file.session) found.unreadable++;
        else if (inMemory.get(file.session)) found.known++;
        else if (!inDraft.get(file.session)) await this.index(file.agent, file.file, found);
      }
    } finally {
      forgetSeen();
      this.count();
      this.info.state = before === 'looking' ? 'ready' : before;
      await this.save();
    }
    return this.info;
  }
  /** A file of many conversations: each one the memory lacks gets a transcript in the draft. */
  private async lookInFile(
    file: Extract<Found, { reader: unknown }>,
    inMemory: ReturnType<Db['prepare']>,
    inDraft: ReturnType<Db['prepare']>,
    scratch: string,
    signal?: AbortSignal,
  ) {
    const skipped = { count: 0 };
    const found = this.info.found;
    for await (const conversation of file.reader.read(file.file, skipped, scratch)) {
      signal?.throwIfAborted();
      if (inMemory.get(conversation.id)) found.known++;
      else if (!inDraft.get(conversation.id)) {
        const path = await writeTranscript(join(this.dir, 'conversations'), conversation);
        await this.index(conversation.agent, path, found);
      }
    }
    found.unreadable += skipped.count;
  }
  private async index(agent: SourceAgent, file: string, found: ImportInfo['found']) {
    // Held open while it is read: when its name points elsewhere after, what was read leaves the draft. A link or a pipe
    // is refused at once.
    const held = await openPlain(file).catch(() => null);
    if (!held) {
      found.unreadable++;
      return;
    }
    try {
      const result = await indexWhole(this.db, agent, file).catch(() => null);
      if (result?.sessions.length && !(await stillNames(file, held))) {
        transaction(this.db, () => {
          for (const session of result.sessions) {
            this.db.prepare('DELETE FROM archive WHERE session = ?').run(session);
            this.db.prepare('DELETE FROM episodes WHERE session = ?').run(session);
            this.db.prepare('DELETE FROM session_checks WHERE session = ?').run(session);
            this.db.prepare('DELETE FROM sessions WHERE id = ?').run(session);
          }
        });
        found.unreadable++;
        return;
      }
      if (!result?.sessions.length) found.unreadable++;
    } finally {
      await held.close();
    }
  }
  /** The counts, from the draft as it is. */
  private count() {
    const found = this.info.found;
    const sessions = this.db
      .prepare(
        `SELECT s.id, s.agent, s.project, s.paused, coalesce(s.started, s.last_activity) AS at,
           (SELECT count(*) FROM archive a WHERE a.session = s.id AND a.role = 'user') AS turns,
           (SELECT coalesce(sum(min(length(a.text), CASE a.role WHEN 'user' THEN 2000 ELSE 800 END) + 12), 0)
              FROM archive a WHERE a.session = s.id) AS chars
         FROM sessions s`,
      )
      .all() as Row[];
    found.sessions = 0;
    found.empty = 0;
    found.subagents = 0;
    found.byAgent = {};
    const projects = new Map<SourceAgent, Set<string>>();
    const all = new Set<string>();
    let calls = 0;
    let since: number | null = null;
    for (const row of sessions) {
      if (Number(row.paused)) {
        found.subagents++;
        continue;
      }
      if (!Number(row.turns)) {
        found.empty++;
        continue;
      }
      const agent = String(row.agent) as SourceAgent;
      const mine = (found.byAgent[agent] ??= { sessions: 0, projects: 0, since: null });
      mine.sessions++;
      found.sessions++;
      const at = Number(row.at) || null;
      if (at && (mine.since === null || at < mine.since)) mine.since = at;
      if (at && (since === null || at < since)) since = at;
      if (row.project) {
        (projects.get(agent) ?? projects.set(agent, new Set()).get(agent)!).add(
          String(row.project),
        );
        all.add(String(row.project));
      }
      calls += Math.max(1, Math.ceil(Number(row.chars) / 80_000));
    }
    for (const [agent, set] of projects) found.byAgent[agent]!.projects = set.size;
    found.projects = all.size;
    found.since = since;
    this.info.calls = calls;
    this.info.learned.notes = this.notes().length;
  }

  /** The session learning takes next: the newest with a window not learned. Sub-agents' and empty ones never come. */
  next(): string | null {
    const row = this.db
      .prepare(
        `SELECT s.id FROM sessions s
         WHERE s.paused = 0 AND s.forgotten = 0 AND coalesce(s.extracted_offset, 0) < s.indexed_offset
           AND EXISTS (SELECT 1 FROM archive a WHERE a.session = s.id AND a.role = 'user')
         ORDER BY s.last_activity DESC, s.id LIMIT 1`,
      )
      .get() as Row | undefined;
    return row ? String(row.id) : null;
  }
  /**
   * Learn the next window of the newest session due, in the draft: one model call at most. What the memory has is not
   * added again. Null when every session is learned. A failure is thrown, for the caller to wait and try again.
   */
  async learnNext(
    llm: Llm,
    memory: MemoryParts,
    signal?: AbortSignal,
  ): Promise<{ session: string; result: ExtractResult | null } | null> {
    const session = this.next();
    if (!session) {
      if (this.info.state === 'learning') {
        this.info.state = 'done';
        await this.save();
      }
      return null;
    }
    const began = Date.now();
    const calls = () =>
      Number(
        (
          this.db
            .prepare("SELECT sum(calls) AS n FROM budget WHERE purpose = 'import'")
            .get() as Row
        ).n ?? 0,
      );
    const before = calls();
    try {
      const result = await extractSession(
        {
          db: this.db,
          items: this.items,
          llm,
          embedder: memory.embedder,
          vectors: this.vectors,
          ...(signal ? { signal } : {}),
          known: (text, scope) => this.known(memory, text, scope),
          datedByTurns: true,
        },
        session,
        'import',
      );
      delete this.info.waitUntil;
      delete this.info.why;
      return { session, result };
    } finally {
      const made = calls() - before;
      this.info.learned.calls += made;
      if (made) this.info.learned.ms += Date.now() - began;
      if (!this.due(session)) this.info.learned.sessions++;
      this.info.learned.notes = this.notes().length;
      await this.save();
    }
  }
  private due(session: string) {
    return Boolean(
      this.db
        .prepare(
          'SELECT 1 FROM sessions WHERE id = ? AND coalesce(extracted_offset, 0) < indexed_offset',
        )
        .get(session),
    );
  }
  /** Move past a window that failed twice, as daily learning does. */
  async skipWindow(session: string) {
    const window = await sessionWindow(this.db, session);
    if (window) markExtracted(this.db, session, window.lastEntry, window.endOffset);
    if (!this.due(session)) this.info.learned.sessions++;
    await this.save();
  }
  /**
   * After learning: each project's notes into topics (model calls, counted as the import's), then experts for topics
   * big enough (free). Once; again only when Look brought more.
   */
  async organize(llm: Llm, signal?: AbortSignal): Promise<number> {
    const scopes = this.db
      .prepare(
        `SELECT project FROM items WHERE status = 'active' AND kind = 'project' AND project IS NOT NULL
         GROUP BY project HAVING count(*) >= 6 ORDER BY count(*) DESC`,
      )
      .all() as Row[];
    let calls = 0;
    for (const { project } of scopes) {
      signal?.throwIfAborted();
      const result = await curateScope(
        { db: this.db, items: this.items, llm, dailyCap: 1_000_000 },
        String(project),
        { force: true, full: true, ...(signal ? { signal } : {}) },
      );
      calls += result.calls;
    }
    proposeExperts(this.db);
    this.info.learned.calls += calls;
    this.info.organized = Date.now();
    await this.save();
    return calls;
  }
  /** Wait before the next call: the model's limit, or a failure. */
  async wait(until: number, why: string) {
    this.info.waitUntil = until;
    this.info.why = why.slice(0, 300);
    await this.save();
  }
  async setState(state: 'learning' | 'paused') {
    this.info.state = state;
    if (state === 'learning' && !this.next()) this.info.state = 'done';
    await this.save();
  }

  /** Whether the memory has this note already, in the same project. Only reads it. */
  private async known(
    memory: MemoryParts,
    text: string,
    scope: { kind: string; project: string | null },
  ): Promise<boolean> {
    const project = scope.project ? this.projectInMemory(memory.db, scope.project) : null;
    if (scope.project && !project) return false;
    return Boolean(
      await similarActive(
        { items: memory.items, embedder: memory.embedder, vectors: memory.vectors },
        text,
        { kind: scope.kind, project },
      ),
    );
  }
  /** The memory's project for one of the draft's, or null while it has none. Only reads it. */
  private projectInMemory(memory: Db, draft: string): string | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(draft) as
      | Row
      | undefined;
    if (!row) return null;
    const same = memory.prepare('SELECT id FROM projects WHERE id = ?').get(String(row.id)) as
      | Row
      | undefined;
    if (same) return resolveProject(memory, String(same.id));
    for (const column of ['key', 'remote', 'root'] as const) {
      if (!row[column]) continue;
      const found = memory
        .prepare(`SELECT id FROM projects WHERE ${column} = ? AND merged_into IS NULL`)
        .get(String(row[column])) as Row | undefined;
      if (found) return resolveProject(memory, String(found.id));
    }
    return null;
  }

  /**
   * Draft notes kept, each with the memory's note it became (0: the memory had one like it). With the memory at hand, a
   * note whose copy is gone (undo) counts as kept no more, so the draft shows it again.
   */
  private kept(memory?: Db): Set<number> {
    const map = getMeta<Record<string, number>>(this.db, 'import_kept') ?? {};
    // A note whose Keep was undone shows again. One the person forgot since, or the memory retired, stays kept: forget
    // deletes a note too, so the journal tells them apart (its rows stay).
    const there = memory?.prepare(
      "SELECT 1 FROM journal WHERE item = ? AND op = 'add' AND undone = 0 LIMIT 1",
    );
    return new Set(
      Object.entries(map)
        .filter(([, id]) => !there || id === 0 || there.get(id))
        .map(([draft]) => Number(draft)),
    );
  }
  /** The draft's notes that are not kept yet, oldest first. */
  private notes(memory?: Db) {
    const kept = this.kept(memory);
    return (
      this.db
        .prepare(
          `SELECT i.id, i.kind, i.type, i.project, i.text, i.quote, i.source, i.confidence,
             s.agent, s.last_activity AS at
           FROM items i LEFT JOIN sessions s ON 'session:' || s.id = i.source
           WHERE i.status = 'active' ORDER BY i.id`,
        )
        .all() as Row[]
    ).filter((row) => !kept.has(Number(row.id)));
  }
  /** A project's sessions where something was said: what its preview counts, and what keeping it whole brings. */
  private sessionsIn(project: string | null): string[] {
    return (
      this.db
        .prepare(
          `SELECT id FROM sessions s WHERE s.project IS ? AND s.paused = 0
             AND EXISTS (SELECT 1 FROM archive a WHERE a.session = s.id AND a.role = 'user')
           ORDER BY id`,
        )
        .all(project) as Row[]
    ).map((row) => String(row.id));
  }
  /** What Keep would bring, by project, and the notes about the person. */
  preview(memory: Db): ImportPreview {
    const groups = new Map<string | null, PreviewGroup>();
    const about: PreviewNote[] = [];
    for (const row of this.notes(memory)) {
      const note: PreviewNote = {
        id: Number(row.id),
        v: shownV(
          this.info.id,
          Number(row.id),
          (row.project as string | null) ?? null,
          String(row.text),
        ),
        text: String(row.text),
        type: String(row.type),
        session: String(row.source ?? '').replace(/^session:/, ''),
        agent: String(row.agent ?? 'pi') as SourceAgent,
        at: row.at === null || row.at === undefined ? null : Number(row.at),
      };
      if (row.kind === 'profile') {
        about.push(note);
        continue;
      }
      const project = (row.project as string | null) ?? null;
      let group = groups.get(project);
      if (!group) {
        const info = project
          ? (this.db.prepare('SELECT name FROM projects WHERE id = ?').get(project) as
              | Row
              | undefined)
          : undefined;
        const there = project ? this.projectInMemory(memory, project) : null;
        group = {
          project,
          name: String(info?.name ?? project ?? ''),
          isNew: project !== null && there === null,
          team: there !== null && isTeam(memory, there),
          sessions: this.sessionsIn(project).length,
          v: shownV(this.info.id, project, ...this.sessionsIn(project)),
          notes: [],
          topics: [],
          experts: [],
        };
        groups.set(project, group);
      }
      group.notes.push(note);
    }
    const kept = this.kept(memory);
    for (const group of groups.values()) {
      if (!group.project) continue;
      for (const topic of this.db
        .prepare(
          `SELECT t.id, t.name, e.id AS expert FROM topics t LEFT JOIN experts e ON e.topic = t.id
           WHERE t.scope = ? AND t.archived IS NULL ORDER BY t.position, t.id`,
        )
        .all(group.project) as Row[]) {
        const ids = (
          this.db
            .prepare("SELECT id FROM items WHERE topic = ? AND status = 'active'")
            .all(Number(topic.id)) as Row[]
        ).filter((row) => !kept.has(Number(row.id)));
        if (!ids.length) continue;
        group.topics.push({ name: String(topic.name), notes: ids.length });
        if (topic.expert !== null && topic.expert !== undefined)
          group.experts.push(String(topic.name));
      }
    }
    return {
      groups: [...groups.values()].sort((a, b) => b.notes.length - a.notes.length),
      about,
      kept: kept.size,
    };
  }

  /**
   * Keep notes, exactly as the preview showed them, and the sessions they came from (and all sessions of projects kept
   * whole), so search in past sessions finds them. One journal batch: `mypi memory undo` takes the notes back. Notes of
   * a project that syncs with a team stay on this computer until shared (T79).
   */
  async keep(memory: MemoryParts, choice: KeepChoice, vault: string): Promise<KeepResult> {
    const shown = new Map(this.notes(memory.db).map((row) => [Number(row.id), row]));
    const changed = () =>
      new UserError(
        'The draft changed since you looked.',
        'Look at it again, then keep what you see.',
      );
    for (const { id, v } of choice.notes) {
      const row = shown.get(id);
      const project = (row?.project as string | null) ?? null;
      if (!row || shownV(this.info.id, id, project, String(row.text)) !== v) throw changed();
    }
    for (const { id, v } of choice.projects ?? [])
      if (shownV(this.info.id, id, ...this.sessionsIn(id)) !== v) throw changed();
    const notes = choice.notes.map(({ id }) => shown.get(id)!);
    const sessions = new Set(
      notes.map((row) => String(row.source ?? '').replace(/^session:/, '')).filter(Boolean),
    );
    // A project kept whole brings the sessions its preview counted, as checked above.
    for (const { id } of choice.projects ?? [])
      for (const session of this.sessionsIn(id)) sessions.add(session);
    // Transcripts of conversations read from a database or an export: a copy stays beside the memory.
    const keptDir = join(ImportRun.home(vault), 'kept');
    const files = new Map<string, string>();
    for (const id of sessions) {
      const row = this.db.prepare('SELECT agent, file FROM sessions WHERE id = ?').get(id) as
        | Row
        | undefined;
      if (!row || !isImported(String(row.agent))) continue;
      const from = String(row.file);
      if (!inside(this.dir, from) || !existsSync(from)) continue;
      await mkdir(keptDir, { recursive: true, mode: 0o700 });
      const to = join(keptDir, transcriptName(id));
      await copyFile(from, to);
      files.set(id, to);
    }
    // A note the memory gained since the draft learned it (the person said it, or daily learning found it) is not
    // added twice: it counts as kept.
    const had = new Set<number>();
    for (const row of notes) {
      const scope = { kind: String(row.kind), project: (row.project as string | null) ?? null };
      if (row.kind === 'profile') scope.project = null;
      if (await this.known(memory, String(row.text), scope)) had.add(Number(row.id));
    }
    const batch = newBatch(`import:${this.info.id}`);
    const projects = new Map<string, string | null>();
    const projectFor = (draft: string | null): string | null => {
      if (!draft) return null;
      if (!projects.has(draft)) projects.set(draft, this.projectToMemory(memory.db, draft));
      return projects.get(draft)!;
    };
    let added = 0;
    const copied: string[] = [];
    const became: Record<string, number> = {};
    const items: Record<string, number> = {};
    transaction(memory.db, () => {
      for (const id of sessions)
        if (this.copySession(memory.db, id, projectFor, files.get(id))) copied.push(id);
      for (const row of notes) {
        if (had.has(Number(row.id))) {
          became[String(row.id)] = 0;
          continue;
        }
        const project = row.kind === 'profile' ? null : projectFor(row.project as string | null);
        if (row.kind === 'project' && !project) continue;
        const item = memory.items.add(
          {
            kind: row.kind as 'profile' | 'project',
            type: row.type as never,
            project,
            text: String(row.text),
            ...(row.quote ? { quote: String(row.quote) } : {}),
            source: String(row.source),
            confidence: Number(row.confidence ?? 0.7),
            ...(project && isTeam(memory.db, project) ? { kept: 'here' as const } : {}),
          },
          'import',
          batch,
        );
        became[String(row.id)] = item.id;
        items[String(item.id)] = item.updated;
        added++;
      }
    });
    const map = getMeta<Record<string, number>>(this.db, 'import_kept') ?? {};
    setMeta(this.db, 'import_kept', { ...map, ...became });
    const record = (await keptRecord(vault, this.info.id)) ?? {
      id: this.info.id,
      at: Date.now(),
      items: {},
      sessions: [],
      notes: 0,
    };
    record.items = { ...record.items, ...items };
    record.sessions.push(...copied);
    record.offsets ??= {};
    for (const id of copied)
      record.offsets[id] = Number(
        (memory.db.prepare('SELECT indexed_offset FROM sessions WHERE id = ?').get(id) as Row)
          .indexed_offset,
      );
    record.notes += added;
    await mkdir(keptDir, { recursive: true, mode: 0o700 });
    await writeFile(join(keptDir, `${this.info.id}.json`), JSON.stringify(record), {
      mode: 0o600,
    });
    this.info.learned.notes = this.notes().length;
    await this.save();
    return {
      notes: added,
      sessions: copied.length,
      batch: added ? batch : null,
      ...(had.size ? { had: had.size } : {}),
    };
  }
  /** The memory's project for one of the draft's, made when it has none. */
  private projectToMemory(memory: Db, draft: string): string | null {
    const there = this.projectInMemory(memory, draft);
    if (there) return there;
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(draft) as
      | Row
      | undefined;
    if (!row) return null;
    const root = (row.root as string | null) ?? null;
    // A folder that is here is known as the memory knows folders; one from another computer as the draft knew it.
    const identity =
      root && existsSync(root)
        ? cachedProjectIdentity(root)
        : {
            id: String(row.id),
            name: String(row.name),
            root,
            remote: (row.remote as string | null) ?? null,
            ...(row.key ? { key: String(row.key) } : {}),
          };
    return upsertProject(memory, identity);
  }
  /** One session, its archive and summaries, into the memory; learning there never takes it again. */
  private copySession(
    memory: Db,
    id: string,
    projectFor: (draft: string | null) => string | null,
    file: string | undefined,
  ): number {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    if (!row || memory.prepare('SELECT 1 FROM sessions WHERE id = ?').get(id)) return 0;
    const project = projectFor((row.project as string | null) ?? null);
    memory
      .prepare(
        `INSERT INTO sessions(id, file, project, cwd, indexed_offset, extracted_entry, extracted_offset, extracted_at,
           started, last_activity, paused, forgotten, agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(
        id,
        file ?? String(row.file),
        project,
        (row.cwd as string | null) ?? null,
        Number(row.indexed_offset),
        (row.extracted_entry as string | null) ?? null,
        Number(row.indexed_offset),
        Date.now(),
        (row.started as number | null) ?? null,
        (row.last_activity as number | null) ?? null,
        String(row.agent),
      );
    const archive = memory.prepare(
      'INSERT OR IGNORE INTO archive(session, entry, role, at, text) VALUES (?, ?, ?, ?, ?)',
    );
    for (const line of this.db
      .prepare('SELECT entry, role, at, text FROM archive WHERE session = ? ORDER BY id')
      .all(id) as Row[])
      archive.run(id, String(line.entry), String(line.role), Number(line.at), String(line.text));
    for (const episode of this.db
      .prepare('SELECT * FROM episodes WHERE session = ? ORDER BY id')
      .all(id) as Row[])
      addEpisode(memory, {
        project,
        session: id,
        source: episode.source as 'compaction' | 'extract',
        started: (episode.started as number | null) ?? null,
        ended: (episode.ended as number | null) ?? null,
        goal: (episode.goal as string | null) ?? null,
        summary: String(episode.summary),
        decisions: JSON.parse(String(episode.decisions ?? '[]')) as string[],
        openThreads: JSON.parse(String(episode.open_threads ?? '[]')) as string[],
        nextStep: (episode.next_step as string | null) ?? null,
      });
    return 1;
  }

  /** The imports that brought something into the memory, newest first. */
  static async past(vault: string): Promise<PastImport[]> {
    const names = await readdir(keptHome(vault)).catch(() => [] as string[]);
    const records = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) => keptRecord(vault, name.slice(0, -'.json'.length))),
    );
    return records
      .filter((r): r is KeptRecord => !!r && (r.notes > 0 || r.sessions.length > 0))
      .sort((a, b) => b.at - a.at)
      .map((r) => ({ id: r.id, at: r.at, notes: r.notes, sessions: r.sessions.length }));
  }
  /**
   * Take one import back: its notes as undo does, then its sessions, their lines for search, their summaries and the
   * copies of their transcripts. Sessions the memory had before stay, as do transcripts where the agents keep them. So
   * does a session the person went on with after Keep: daily learning read more of it, and what it found is theirs.
   */
  static async forget(vault: string, memory: MemoryParts, id: string): Promise<ForgetResult> {
    const record = await keptRecord(vault, id);
    if (!record) throw new UserError('No such import.', undefined, 'NOT_FOUND');
    const open = (
      await readFile(join(ImportRun.home(vault), 'open'), 'utf8').catch(() => '')
    ).trim();
    if (open === id) throw new UserError('Drop the draft of this import first.');
    // Each note Keep added, in one batch that undo takes back. One taken back already is passed; one changed since, met
    // again by the person's own learning (it touches the note), or marked helpful, is theirs too now and stays.
    let notes = 0;
    let notesStayed = 0;
    const batch = newBatch(`import-forget:${id}`);
    const marked = memory.db.prepare(
      "SELECT 1 FROM journal WHERE item = ? AND op = 'feedback' AND undone = 0 LIMIT 1",
    );
    transaction(memory.db, () => {
      for (const [item, updated] of Object.entries(record.items ?? {})) {
        const now = memory.items.get(Number(item));
        if (!now || now.status !== 'active') continue;
        if (now.updated !== updated || marked.get(Number(item))) {
          notesStayed++;
          continue;
        }
        memory.items.forget(Number(item), 'import', false, batch);
        notes++;
      }
    });
    const home = keptHome(vault);
    const files: string[] = [];
    let stayed = 0;
    transaction(memory.db, () => {
      for (const session of record.sessions) {
        const row = memory.db
          .prepare('SELECT file, indexed_offset FROM sessions WHERE id = ?')
          .get(session) as Row | undefined;
        const kept = record.offsets?.[session];
        if (row && kept !== undefined && Number(row.indexed_offset) !== kept) {
          stayed++;
          continue;
        }
        if (row && inside(home, String(row.file))) files.push(String(row.file));
        memory.db.prepare('DELETE FROM archive WHERE session = ?').run(session);
        memory.db.prepare('DELETE FROM episodes WHERE session = ?').run(session);
        memory.db.prepare('DELETE FROM sessions WHERE id = ?').run(session);
      }
    });
    for (const file of files)
      if (!memory.db.prepare('SELECT 1 FROM sessions WHERE file = ?').get(file))
        await rm(file, { force: true });
    await rm(join(home, `${id}.json`), { force: true });
    return {
      notes,
      notesStayed,
      sessions: record.sessions.length - stayed,
      stayed,
      batch: notes ? batch : null,
    };
  }

  /** Throw the draft away: its folder, and nothing else. Kept notes and sessions stay. */
  async drop(vault: string) {
    this.close();
    const home = ImportRun.home(vault);
    if (!inside(home, this.dir) || basename(this.dir) !== this.info.id) return;
    await rm(this.dir, { recursive: true, force: true });
    const open = (await readFile(join(home, 'open'), 'utf8').catch(() => '')).trim();
    if (open === this.info.id) await rm(join(home, 'open'), { force: true });
  }
}

/** The project syncs with a team, not only with the person's private workspace. */
const isTeam = (db: Db, id: string) =>
  !!db.prepare('SELECT 1 FROM team_projects WHERE project = ? AND personal = 0').get(id);
const IMPORTED = new Set<string>(['opencode', 'chatgpt', 'claudeai'] satisfies ImportAgent[]);
const isImported = (agent: string) => IMPORTED.has(agent);
/** Whether `path` lies inside `dir`. */
function inside(dir: string, path: string) {
  const rel = relative(resolve(dir), resolve(path));
  return rel !== '' && rel.split(sep)[0] !== '..' && !isAbsolute(rel);
}
