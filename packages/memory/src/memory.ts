import { join } from 'node:path';
import {
  AGENTS,
  agentHomes,
  commandName,
  estimateTokens,
  isRunSession,
  looksPersonal,
  OTHER_AGENTS,
  UserError,
  type OtherAgent,
  type ItemKind,
  type ItemType,
  type MemoryItem,
  type MemoryStatus,
  type RecallRequest,
  type RecallResponse,
  type RecallWhy,
  isOtherAgent,
} from '@mypi/shared';
import { callsToday, getMeta, openDb, setMeta, type Db, type Row } from './db.js';
import type { Embedder } from './embeddings.js';
import { episodeCount } from './episodes.js';
import { extractSession, type ExtractResult } from './extract.js';
import { Items, type Kept } from './items.js';
import { firstLook } from './first-look.js';
import { keptWhenWritten, type Writer } from './kept.js';
import { recall, type RecallOptions } from './recall.js';
import type { Llm } from './llm.js';
import {
  cachedProjectIdentity,
  labelItems,
  projectIdentity,
  projectName,
  reidentify,
  upsertProject,
  type ProjectIdentity,
} from './projects.js';
import {
  itemLine,
  retrieveItems,
  retrievalParams,
  searchArchive,
  toEpisode,
  VectorIndex,
  type Scored,
} from './search.js';
import {
  indexSessions,
  markExtracted,
  recordCitations,
  sessionWindow,
  type SourceRoot,
} from './sessions.js';
import { queryTerms } from './terms.js';

export interface MemoryOptions {
  /** Directory holding mypi.sqlite (the personal vault directory). */
  vault: string;
  /** Pi session directory for this context. */
  sessions: string;
  /** Where other agents keep transcripts (default: their own folders, see agentHomes). */
  agentSessions?: Partial<Record<OtherAgent, string>>;
  embedder?: Embedder | undefined;
  /** Where the copy from before a migration goes, and this release's name (see openDb). */
  backups?: string;
  release?: string;
}
/** When MyPi started reading an agent's sessions, and whether it learns from the 30 days before. */
export interface SourceState {
  baseline: number;
  from: number;
  backfill: boolean;
}
const LOOKBACK = 30 * 24 * 3600 * 1000;
/**
 * Whether a note only says where something is ("Staging runs on port 4310"): a fact, for whoever asks (0.35.1).
 * Said as a rule ("Use port 4310 for staging") it is one, and comes to every session of the project.
 */
const saysWhere = (text: string) =>
  /\bports? \d|\bhttps?:\/\/\S/i.test(text) &&
  !/\b(must|should|always|never|only|use|keep|put|run|start|set|do not|don['’]t|avoid|before|after|every|we)\b/i.test(
    text,
  );
/** Infer a sensible kind/type for text a person asked to remember. */
export function classify(text: string, inProject: boolean): { kind: ItemKind; type: ItemType } {
  if (/^\s*(\$ |`)/.test(text) || /^\s*(pnpm|npm|uv|pip|python|make|cargo|go|git) /.test(text))
    return { kind: inProject ? 'project' : 'profile', type: 'command' };
  if (/\b(i|me|my|i'm|i’d|i'd)\b|\b(always|never|prefer|please)\b/i.test(text))
    return { kind: 'profile', type: 'preference' };
  return inProject
    ? { kind: 'project', type: saysWhere(text) ? 'fact' : 'convention' }
    : { kind: 'profile', type: 'preference' };
}
/** The first person, or a word about the person: what makes a note one about them. */
const aboutAPerson = (text: string) =>
  /\b(i(?!\.e\b)|me|my|mine|myself)\b/i.test(text) || looksPersonal({ text });
/**
 * The type of a note that goes to a project, when nobody named one (0.35). There "always", "never",
 * "please" and "prefer X over Y" say how the project works: a convention, which its team may have.
 * Only what speaks of a person is a preference, and stays with them.
 */
const projectType = (text: string, guess: ItemType): ItemType =>
  guess === 'preference' && !aboutAPerson(text) ? 'convention' : guess;
export class Memory {
  readonly items: Items;
  readonly vectors: VectorIndex;
  embedder: Embedder | undefined;
  constructor(
    readonly db: Db,
    readonly options: MemoryOptions,
  ) {
    this.items = new Items(db);
    firstLook(this.items);
    this.vectors = new VectorIndex(db);
    this.embedder = options.embedder;
  }
  static open(options: MemoryOptions): Memory {
    const db = openDb(join(options.vault, 'mypi.sqlite'), {
      ...(options.backups ? { backups: options.backups } : {}),
      ...(options.release ? { release: options.release } : {}),
    });
    return new Memory(db, options);
  }
  close() {
    this.db.close();
  }
  /**
   * Set by team sync: a folder whose project syncs to your private workspace got a more specific
   * identity (a git remote was added). Its key on the server changes, then the two merge here.
   */
  onIdentityChange?: (from: string, identity: ProjectIdentity) => void;
  /** Set by team sync: there is a server that notes sync with, or it is not known yet. */
  syncs?: () => boolean;
  /** Set by team sync: something worked in a folder (a session, a prompt, a note, a run). */
  onWork?: (project: ProjectIdentity) => void;
  /** The project a folder belongs to (merges followed), with its display name. */
  project(cwd: string) {
    const identity = cachedProjectIdentity(cwd);
    const id = upsertProject(this.db, identity, Date.now(), (from, next) =>
      this.onIdentityChange?.(from, next),
    );
    const row = this.db.prepare('SELECT key FROM projects WHERE id = ?').get(id) as Row | undefined;
    return {
      ...identity,
      id,
      key: (row?.key as string | null | undefined) ?? identity.key ?? null,
      name: projectName(this.db, id) ?? identity.name,
    };
  }
  /** Something works in this folder: the project may join your private workspace (team sync). */
  workIn(cwd: unknown) {
    if (typeof cwd !== 'string' || !cwd) return;
    try {
      this.onWork?.(this.project(cwd));
    } catch {
      // A folder that is gone or unreadable: nothing to join.
    }
  }
  /**
   * Give known folders the identities 0.20 matches across computers, once per version of the
   * rules (2: 0.20.2 also merges a second copy of a repository).
   */
  reidentify() {
    if (getMeta<unknown>(this.db, 'projects.reidentified') === 2) return 0;
    const changed = reidentify(this.db, projectIdentity, (from, next) =>
      this.onIdentityChange?.(from, next),
    );
    setMeta(this.db, 'projects.reidentified', 2);
    return changed;
  }
  /** Build the memory block for one prompt: brief on the first prompt, plus relevant notes. */
  recall(request: RecallRequest, options: RecallOptions = {}): Promise<RecallResponse> {
    return recall(this, request, options);
  }
  /** Record which recalled notes the assistant cited ([m:ID]); citations boost future ranking. */
  used(session: string, cited: string[]) {
    return recordCitations(this.db, session, cited);
  }
  remember(
    text: string,
    options: {
      cwd: string;
      kind?: ItemKind;
      type?: ItemType;
      source?: string;
      batch?: string;
      /** Built by code from what a run measured (0.30). */
      measured?: boolean;
      /** Where it applies (0.34): a note with paths is about the project, never about you. */
      paths?: readonly string[] | null;
      /** Kept from the team from the start (0.35). */
      kept?: Kept;
      /** A model wrote it: who, as far as it is known (`keptWhenWritten`). */
      byModel?: Writer;
    },
  ): MemoryItem {
    const identity = this.project(options.cwd);
    const inferred = classify(text, identity.root !== null && !identity.id.startsWith('path:'));
    const placed = !!options.paths?.length;
    if (placed && options.kind === 'profile')
      throw new UserError(
        'A note about you applies everywhere, so it has no paths.',
        'Save it as a project note to name where it applies.',
      );
    const kind =
      options.kind ??
      (placed || (options.type && options.type !== inferred.type) ? 'project' : inferred.kind);
    const type =
      options.type ?? (kind === 'project' ? projectType(text, inferred.type) : inferred.type);
    // Written by a tool or a run, whose session is its name.
    const source = options.source ?? '';
    const byModel =
      options.byModel || /^(tool|research)/.test(source)
        ? { ...(isRunSession(source) ? { session: source } : {}), ...options.byModel }
        : undefined;
    const kept =
      options.kept ??
      (byModel && kind === 'project'
        ? keptWhenWritten(this.db, this.items, text, { ...byModel, project: identity.id })
        : null);
    return this.items.add(
      {
        kind,
        type,
        project: kind === 'profile' ? null : identity.id,
        text,
        source: options.source ?? 'user',
        confidence: 0.9,
        ...(options.measured ? { measured: true } : {}),
        ...(placed ? { paths: options.paths } : {}),
        kept,
      },
      options.source ?? 'user',
      ...(options.batch ? [options.batch] : []),
    );
  }
  async search(
    query: string,
    options: {
      cwd?: string;
      project?: string;
      archive?: boolean;
      limit?: number;
      /** The agent session that asked (0.27): the notes found are logged for it. */
      session?: string;
      /** Only these notes (0.35): what a run for a teammate may recall. */
      only?: ReadonlySet<number>;
    } = {},
  ) {
    const project = options.project ?? (options.cwd ? this.project(options.cwd).id : null);
    const scored = await retrieveItems(this.db, {
      project,
      // Neither a folder nor a project: search everything.
      everywhere: !options.project && !options.cwd,
      query,
      embedder: this.embedder,
      vectors: this.vectors,
      loose: true,
      ...(options.only ? { only: options.only } : {}),
      params: { ...retrievalParams(this.db), tau: 0.05, cosGate: 0.2 },
    });
    const found = scored.slice(0, options.limit ?? 10);
    const items = labelItems(
      this.db,
      found.map((s) => s.item),
    );
    const archive = options.archive ? searchArchive(this.db, query, options.limit ?? 6) : [];
    if (options.session && found.length) this.logSearch(options.session, query, found);
    return { items, archive };
  }
  /**
   * One `recalls` row for a search an agent ran (0.27), so a later citation of a note it found has
   * a row to credit. Only the log: `items.injected` feeds ranking and stays as it was, and the row
   * never counts as a brief or as notes MyPi showed unasked.
   */
  private logSearch(session: string, query: string, found: Scored[]) {
    const now = Date.now();
    const terms = queryTerms(query).length;
    const why: RecallWhy[] = found.map((s) => ({
      ref: `m:${s.item.id}`,
      via: 'search',
      matched: s.matched,
      terms,
      ...(s.cos > 0 ? { similarity: Math.round(s.cos * 100) / 100 } : {}),
      score: Math.round(s.score * 100) / 100,
      ageDays: Math.max(0, Math.round(((now - s.item.updated) / 86_400_000) * 10) / 10),
    }));
    this.db
      .prepare('INSERT INTO recalls(session, at, refs, tokens, why) VALUES (?, ?, ?, ?, ?)')
      .run(
        session,
        now,
        JSON.stringify(why.map((w) => w.ref)),
        found.reduce((n, s) => n + estimateTokens(itemLine(s.item, now)) + 2, 0),
        JSON.stringify(why),
      );
  }
  lastRecall(session?: string) {
    const row = (
      session
        ? this.db
            .prepare('SELECT * FROM recalls WHERE session = ? ORDER BY id DESC LIMIT 1')
            .get(session)
        : this.db.prepare('SELECT * FROM recalls ORDER BY id DESC LIMIT 1').get()
    ) as Row | undefined;
    if (!row) return null;
    const refs = JSON.parse(String(row.refs)) as string[];
    const items = refs
      .filter((r) => r.startsWith('m:'))
      .map((r) => this.items.get(Number(r.slice(2))))
      .filter((i): i is MemoryItem => !!i);
    const episodes = refs
      .filter((r) => r.startsWith('e:'))
      .map(
        (r) =>
          this.db.prepare('SELECT * FROM episodes WHERE id = ?').get(Number(r.slice(2))) as
            | Row
            | undefined,
      )
      .filter((r): r is Row => Boolean(r))
      .map(toEpisode);
    return {
      at: Number(row.at),
      session: String(row.session),
      refs,
      cited: JSON.parse(String(row.cited)) as string[],
      // Notes the agent acted on: ran their command or edited their file (0.24).
      applied: JSON.parse(String(row.applied ?? '[]')) as string[],
      items,
      episodes,
      why: row.why ? (JSON.parse(String(row.why)) as RecallWhy[]) : [],
    };
  }
  index() {
    return indexSessions(this.db, this.sourceRoots());
  }
  /** Pi's folder always; another agent's only while learning from it is on. */
  sourceRoots(): SourceRoot[] {
    const roots: SourceRoot[] = [{ agent: 'pi', root: this.options.sessions, since: 0 }];
    const homes = agentHomes();
    for (const agent of OTHER_AGENTS) {
      const state = this.sourceState(agent);
      if (state)
        roots.push({
          agent,
          root: this.options.agentSessions?.[agent] ?? homes[agent].sessions,
          since: state.from,
        });
    }
    return roots;
  }
  /** The reading state of another agent's sessions, or null while learning from it is off. */
  sourceState(agent: OtherAgent): SourceState | null {
    if (this.settings()[AGENTS[agent].learnKey] !== true) return null;
    const all = getMeta<Record<string, SourceState>>(this.db, 'sources') ?? {};
    if (all[agent]) return all[agent];
    const now = Date.now();
    const state = { baseline: now, from: now - LOOKBACK, backfill: false };
    setMeta(this.db, 'sources', { ...all, [agent]: state });
    return state;
  }
  /** Move past the next window of a session without learning from it (it failed twice). */
  async skipWindow(session: string) {
    const window = await sessionWindow(this.db, session);
    if (window) markExtracted(this.db, session, window.lastEntry, window.endOffset);
  }
  /** Learn from the 30 days before MyPi started reading this agent (under its own daily cap). */
  setBackfill(agent: OtherAgent, on: boolean) {
    const state = this.sourceState(agent);
    if (!state) return null;
    const next = { ...state, backfill: on };
    setMeta(this.db, 'sources', {
      ...(getMeta<Record<string, SourceState>>(this.db, 'sources') ?? {}),
      [agent]: next,
    });
    return next;
  }
  /**
   * Sessions whose unseen part is ready to learn from: idle for `idleMs` (or asked for), new since
   * MyPi started reading their agent. Backfill sessions are the 30 days before, newest first.
   */
  dueSessions(idleMs: number, soon: Set<string> = new Set()) {
    const piBaseline = getMeta<number>(this.db, 'baseline-at') ?? 0;
    const rows = this.db
      .prepare(
        `SELECT id, agent, last_activity FROM sessions WHERE paused = 0 AND forgotten = 0
         AND indexed_offset > coalesce(extracted_offset, -1) ORDER BY last_activity DESC`,
      )
      .all() as Row[];
    const live: string[] = [];
    const backfill: string[] = [];
    const idleBefore = Date.now() - idleMs;
    for (const row of rows) {
      const id = String(row.id);
      const at = Number(row.last_activity ?? 0);
      if (!soon.has(id) && at >= idleBefore) continue;
      const agent = String(row.agent ?? 'pi');
      if (agent === 'pi') {
        if (at > piBaseline) live.push(id);
        continue;
      }
      // A session an import brought (OpenCode, a chat export, 0.40) was learned in its draft.
      if (!isOtherAgent(agent)) continue;
      const state = this.sourceState(agent);
      if (!state) continue;
      if (at > state.baseline) live.push(id);
      else if (state.backfill && at > state.from) backfill.push(id);
    }
    return { live, backfill };
  }
  /** Embed notes and episodes that have no vector yet. */
  async embedPending(limit = 32): Promise<number> {
    if (!this.embedder) return 0;
    const rows = this.db
      .prepare(
        `SELECT 'item' AS owner, id, text FROM items WHERE status IN ('active','pinned') AND id NOT IN (SELECT id FROM vectors WHERE owner = 'item' AND model = ?)
         UNION ALL SELECT 'episode', id, coalesce(goal,'') || ' ' || summary FROM episodes WHERE id NOT IN (SELECT id FROM vectors WHERE owner = 'episode' AND model = ?)
         LIMIT ?`,
      )
      .all(this.embedder.key, this.embedder.key, limit) as Row[];
    let done = 0;
    for (const row of rows) {
      const vector = await this.embedder.embed(String(row.text));
      this.vectors.put(row.owner as 'item' | 'episode', Number(row.id), this.embedder.key, vector);
      done++;
    }
    return done;
  }
  extract(
    session: string,
    llm: Llm,
    signal?: AbortSignal,
    purpose: 'extract' | 'backfill' = 'extract',
  ): Promise<ExtractResult | null> {
    return extractSession(
      {
        db: this.db,
        items: this.items,
        llm,
        embedder: this.embedder,
        vectors: this.vectors,
        ...(signal ? { signal } : {}),
      },
      session,
      purpose,
    );
  }
  settings() {
    return {
      dailyExtractions: 30,
      recallTokens: 800,
      extraction: true,
      ...(getMeta<Record<string, unknown>>(this.db, 'settings') ?? {}),
    } as {
      dailyExtractions: number;
      recallTokens: number;
      extraction: boolean;
      learnClaudeCode?: boolean;
      learnCodex?: boolean;
      backfillCalls?: number;
      relevantBrief?: boolean;
      lastSessionDays?: number;
    };
  }
  updateSettings(patch: Partial<ReturnType<Memory['settings']>>) {
    // A null value resets the setting to its default.
    const next = { ...this.settings(), ...patch } as Record<string, unknown>;
    for (const [key, value] of Object.entries(next)) if (value === null) delete next[key];
    setMeta(this.db, 'settings', next);
    // Turning an agent on starts its clock: sessions after now are live, the 30 days before are history.
    for (const agent of OTHER_AGENTS)
      if (patch[AGENTS[agent].learnKey] === true) this.sourceState(agent);
    if (patch.recallTokens)
      setMeta(this.db, 'retrieval', {
        ...(getMeta(this.db, 'retrieval') ?? {}),
        maxTokens: patch.recallTokens,
      });
  }
  status(
    context: string,
    extras: { model: string | null; embeddings: MemoryStatus['embeddings'] },
  ): MemoryStatus {
    const one = (sql: string) => Number((this.db.prepare(sql).get() as Row).n);
    const last = this.lastRecall();
    const settings = this.settings();
    return {
      command: commandName(),
      context,
      vault: this.options.vault,
      items: this.items.counts(),
      episodes: episodeCount(this.db),
      sessions: one('SELECT count(*) AS n FROM sessions'),
      archived: one('SELECT count(*) AS n FROM archive'),
      extraction: {
        enabled: settings.extraction,
        model: extras.model,
        callsToday: callsToday(this.db, 'extract'),
        dailyLimit: settings.dailyExtractions,
        pending: one(
          `SELECT count(*) AS n FROM sessions WHERE paused = 0 AND forgotten = 0 AND (extracted_at IS NULL OR last_activity > extracted_at)
           AND last_activity > coalesce((SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'baseline-at'), 0)`,
        ),
      },
      embeddings: extras.embeddings,
      lastRecall: last ? { at: last.at, refs: last.refs } : null,
    };
  }
}
