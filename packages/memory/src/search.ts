import {
  agentLine,
  ago,
  estimateTokens,
  truncate,
  type MemoryItem,
  type Episode,
} from '@mypi/shared';
import type { Db, Row } from './db.js';
import { getMeta } from './db.js';
import { toItem } from './items.js';
import { cosine, fromBlob, type Embedder } from './embeddings.js';

export interface RetrievalParams {
  k: number;
  cosGate: number;
  tau: number;
  tauEpisode: number;
  maxItems: number;
  maxTokens: number;
  recencyDays: number;
}
export const DEFAULT_RETRIEVAL: RetrievalParams = {
  k: 10,
  cosGate: 0.32,
  tau: 0.22,
  tauEpisode: 0.3,
  maxItems: 6,
  maxTokens: 800,
  recencyDays: 120,
};
export function retrievalParams(db: Db): RetrievalParams {
  return { ...DEFAULT_RETRIEVAL, ...(getMeta<Partial<RetrievalParams>>(db, 'retrieval') ?? {}) };
}
import { queryTerms } from './terms.js';
const ftsQuery = (terms: string[]) => terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
const stemLike = (term: string) =>
  term.slice(0, Math.max(3, Math.min(term.length, term.length - 2)));
export const matchedTerms = (text: string, terms: string[]) => {
  const lower = text.toLowerCase();
  return terms.filter((t) => lower.includes(stemLike(t))).length;
};

/** Caches vectors per owner so recall doesn't re-read blobs on every prompt. */
export class VectorIndex {
  private cache = new Map<string, { version: number; vectors: Map<number, Float32Array> }>();
  private version = 0;
  constructor(private readonly db: Db) {}
  invalidate() {
    this.version++;
  }
  get(owner: 'item' | 'episode', model: string): Map<number, Float32Array> {
    const key = `${owner}:${model}`;
    const hit = this.cache.get(key);
    if (hit && hit.version === this.version) return hit.vectors;
    const vectors = new Map<number, Float32Array>();
    for (const row of this.db
      .prepare('SELECT id, vector FROM vectors WHERE owner = ? AND model = ?')
      .all(owner, model) as Row[])
      vectors.set(Number(row.id), fromBlob(row.vector as Uint8Array));
    this.cache.set(key, { version: this.version, vectors });
    return vectors;
  }
  put(owner: 'item' | 'episode', id: number, model: string, vector: ArrayLike<number>) {
    this.db
      .prepare('INSERT OR REPLACE INTO vectors(owner, id, model, vector) VALUES (?, ?, ?, ?)')
      .run(owner, id, model, Buffer.from(Float32Array.from(vector).buffer));
    this.invalidate();
  }
}
export interface Scored {
  item: MemoryItem;
  score: number;
  rel: number;
  cos: number;
  fts: boolean;
  /** Words of the query found in the note. */
  matched: number;
}
interface Candidate {
  fts?: number;
  vec?: number;
  cos: number;
  matched: number;
}
export interface RetrieveOptions {
  project: string | null;
  query: string;
  exclude?: Set<number>;
  embedder?: Embedder | undefined;
  vectors?: VectorIndex | undefined;
  params?: RetrievalParams;
  now?: number;
  /** Return every scored candidate (for eval/debug), not just those above the threshold. */
  all?: boolean;
  /** Explicit searches: one matching word is enough. */
  loose?: boolean;
  /** Search every project, not just this one and notes about you. */
  everywhere?: boolean;
  /**
   * Search these notes and no others (0.35). It is part of both queries, before their limits, so a
   * few notes are found among thousands. An empty set finds nothing.
   */
  only?: ReadonlySet<number>;
}
/** The end of a query that searches only these ids, and what it is given; nothing without a set. */
const within = (id: string, only: ReadonlySet<number> | undefined) =>
  only
    ? { sql: ` AND ${id} IN (SELECT value FROM json_each(?))`, values: [JSON.stringify([...only])] }
    : { sql: '', values: [] };
async function queryVector(embedder: Embedder | undefined, text: string) {
  if (!embedder) return undefined;
  try {
    return await embedder.embed(text);
  } catch {
    return undefined;
  }
}
/**
 * The handbook of the team that shares this project (0.20), recalled with the project's own notes.
 * Read from the sync state in this memory, so it works while signed out too.
 */
export function handbookFor(db: Db, project: string | null | undefined): string | null {
  if (!project) return null;
  const row = db
    .prepare(
      `SELECT h.project FROM team_projects t JOIN team_projects h ON h.remote = 'handbook:' || t.workspace
       WHERE t.project = ? AND t.personal = 0`,
    )
    .get(project) as Row | undefined;
  return row ? String(row.project) : null;
}
/** Work a teammate handed you in a project (0.26), as recall shows it. */
export interface HandedWork {
  uid: string;
  fromName: string;
  goal: string | null;
  done: string;
  nextStep: string | null;
  created: number;
}
/**
 * The newest hand-off to you (or to the whole project) in this project from the last 14 days that
 * you did not dismiss. Read from the sync state in this memory, so it works while signed out too.
 */
export function handoffFor(
  db: Db,
  project: string | null | undefined,
  now = Date.now(),
): HandedWork | undefined {
  const me = getMeta<string>(db, 'team.me');
  if (!project || !me) return undefined;
  const dismissed = new Set(getMeta<string[]>(db, 'team.handoffs.dismissed') ?? []);
  const rows = db
    .prepare(
      `SELECT r.uid, r.data, r.created, u.name FROM team_records r
       JOIN team_projects t ON t.id = r.team LEFT JOIN team_users u ON u.id = r.author
       WHERE r.kind = 'handoff' AND r.deleted = 0 AND t.project = ? AND r.author != ? AND r.created > ?
       ORDER BY r.created DESC`,
    )
    .all(project, me, now - 14 * 86_400_000) as Row[];
  for (const row of rows) {
    const data = JSON.parse(String(row.data)) as Record<string, unknown>;
    if ((data.to != null && data.to !== me) || dismissed.has(String(row.uid))) continue;
    return {
      uid: String(row.uid),
      fromName: String(row.name ?? 'a teammate'),
      goal: (data.goal as string | null) ?? null,
      done: String(data.done ?? ''),
      nextStep: (data.nextStep as string | null) ?? null,
      created: Number(row.created),
    };
  }
  return undefined;
}
/** One line for a hand-off: who, when, the goal and the next step. */
export const handoffLine = (h: HandedWork, now = Date.now()) =>
  `[h:${h.uid}] hand-off from ${agentLine(h.fromName)} · ${ago(h.created, now)} — ${truncate(
    agentLine(
      [h.goal && `Goal: ${h.goal}.`, h.nextStep ? `Next: ${h.nextStep}` : h.done]
        .filter(Boolean)
        .join(' '),
    ),
    400,
  )}`;
/** Hybrid retrieval: BM25 + cosine fused by reciprocal rank, then recency/usefulness/confidence. */
export async function retrieveItems(db: Db, options: RetrieveOptions): Promise<Scored[]> {
  const params = options.params ?? retrievalParams(db);
  const now = options.now ?? Date.now();
  const terms = queryTerms(options.query);
  const candidates = new Map<number, Candidate>();
  const handbook = handbookFor(db, options.project);
  const only = within('i.id', options.only);
  const scope = `i.status IN ('active','pinned') AND i.held = 0 AND i.hidden = 0 AND (? OR i.kind = 'profile' OR i.project IS ? OR (? IS NOT NULL AND i.project = ?))${only.sql}`;
  const where = [Number(!!options.everywhere), options.project, handbook, handbook, ...only.values];
  if (terms.length) {
    const rows = db
      .prepare(
        `SELECT i.id, i.text FROM items_fts f JOIN items i ON i.id = f.rowid
         WHERE items_fts MATCH ? AND ${scope} ORDER BY bm25(items_fts) LIMIT 40`,
      )
      .all(ftsQuery(terms), ...where) as Row[];
    rows.forEach((row, rank) =>
      candidates.set(Number(row.id), {
        fts: rank,
        cos: 0,
        matched: matchedTerms(String(row.text), terms),
      }),
    );
  }
  const qv = await queryVector(options.embedder, options.query);
  if (qv && options.vectors && options.embedder) {
    const vectors = options.vectors.get('item', options.embedder.key);
    const allowed = new Set(
      (db.prepare(`SELECT i.id FROM items i WHERE ${scope}`).all(...where) as Row[]).map((r) =>
        Number(r.id),
      ),
    );
    const sims: [number, number][] = [];
    for (const [id, vector] of vectors) if (allowed.has(id)) sims.push([id, cosine(qv, vector)]);
    sims.sort((a, b) => b[1] - a[1]);
    sims.slice(0, 40).forEach(([id, cos], rank) => {
      const c = candidates.get(id) ?? { cos: 0, matched: 0 };
      c.vec = rank;
      c.cos = cos;
      candidates.set(id, c);
    });
  }
  if (!candidates.size) return [];
  const rrfMax = 2 / (params.k + 1);
  const ids = [...candidates.keys()];
  const rows = db
    .prepare(
      `SELECT i.*, coalesce(p.label, p.name) AS project_name, u.name AS author_name FROM items i LEFT JOIN projects p ON p.id = i.project
       LEFT JOIN team_users u ON u.id = i.author WHERE i.id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids) as Row[];
  const scored: Scored[] = [];
  for (const row of rows) {
    const item = toItem(row);
    if (options.exclude?.has(item.id)) continue;
    const c = candidates.get(item.id)!;
    const fts = c.fts !== undefined;
    const gate =
      c.cos >= params.cosGate ||
      (fts && c.matched >= (options.loose ? 1 : Math.min(2, terms.length)));
    if (!gate && !options.all) continue;
    const rel =
      ((c.fts !== undefined ? 1 / (params.k + c.fts + 1) : 0) +
        (c.vec !== undefined ? 1 / (params.k + c.vec + 1) : 0)) /
      (qv && options.vectors ? rrfMax : rrfMax / 2);
    const pinned = item.status === 'pinned';
    const days = (now - Math.max(item.updated, item.lastUsed ?? 0)) / 86_400_000;
    const recency = pinned ? 1 : 0.6 + 0.4 * Math.exp(-days / params.recencyDays);
    // Your own project notes first, then teammates' (slightly lower), the team handbook, then
    // notes about you.
    const scope =
      item.kind === 'project'
        ? handbook && item.project === handbook
          ? 0.92
          : item.author
            ? 0.95
            : 1
        : 0.9;
    // A note built from what a run measured (0.30) starts as if used once: never recalled, 1.2
    // instead of 1.0. The edge fades as recalls without a use add up (0.88 against 0.84 after 8).
    const prior = item.measured ? 1 : 0;
    const useful = Math.min(
      1.4,
      Math.max(
        0.4,
        0.8 +
          (0.4 * (item.useCount + 1 + prior)) / (item.injected + 2) +
          0.15 * item.helpful +
          0.1 * Math.max(-3, Math.min(3, item.votes ?? 0)) -
          0.3 * item.unhelpful,
      ),
    );
    const conf = 0.5 + 0.5 * item.confidence;
    // How much of the request the note actually covers (lexically or semantically).
    const coverage = Math.max(
      terms.length ? Math.min(1, c.matched / Math.min(3, terms.length)) : 0,
      Math.min(1, c.cos / 0.6),
    );
    // A note flagged for a look comes lower (0.24): names gone files most, a possible conflict less.
    const flagged = item.review?.reason === 'missing' ? 0.4 : item.review ? 0.85 : 1;
    const score =
      Math.min(1, rel) *
      (0.5 + 0.5 * coverage) *
      recency *
      scope *
      useful *
      conf *
      flagged *
      (pinned ? 1.3 : 1);
    if (score >= params.tau || options.all)
      scored.push({ item, score, rel, cos: c.cos, fts, matched: c.matched });
  }
  return scored.sort((a, b) => b.score - a.score);
}
export function toEpisode(row: Row): Episode {
  return {
    id: Number(row.id),
    project: (row.project as string | null) ?? null,
    session: String(row.session),
    source: row.source as Episode['source'],
    started: row.started == null ? null : Number(row.started),
    ended: row.ended == null ? null : Number(row.ended),
    goal: (row.goal as string | null) ?? null,
    summary: String(row.summary),
    decisions: JSON.parse(String(row.decisions)) as string[],
    openThreads: JSON.parse(String(row.open_threads)) as string[],
    nextStep: (row.next_step as string | null) ?? null,
  };
}
/** Best matching earlier session for this project, if it clears the episode threshold. */
export async function retrieveEpisode(
  db: Db,
  options: RetrieveOptions & { excludeSession?: string },
) {
  const params = options.params ?? retrievalParams(db);
  const terms = queryTerms(options.query);
  if (!terms.length || !options.project) return undefined;
  const rows = db
    .prepare(
      `SELECT e.* FROM episodes_fts f JOIN episodes e ON e.id = f.rowid
       WHERE episodes_fts MATCH ? AND e.project = ? AND e.session != ? ORDER BY bm25(episodes_fts) LIMIT 5`,
    )
    .all(ftsQuery(terms), options.project, options.excludeSession ?? '') as Row[];
  const now = options.now ?? Date.now();
  for (const [rank, row] of rows.entries()) {
    const episode = toEpisode(row);
    if (!episodeMatches(episode, terms)) continue;
    const text = `${episode.goal ?? ''} ${episode.summary} ${episode.nextStep ?? ''}`;
    const matched = matchedTerms(text, terms);
    const score =
      (1 / (rank + 1)) *
      Math.min(1, matched / Math.min(3, terms.length)) *
      episodeRecency(episode, now);
    if (score >= params.tauEpisode && !options.exclude?.has(-episode.id)) return episode;
  }
  return undefined;
}
/**
 * The session summaries of a set that are about the query (0.35), best match first: at least as
 * many of its words as recall asks of a session. Words only. No other summary is looked at.
 */
export function retrieveSummaries(
  db: Db,
  options: { query: string; only: ReadonlySet<number>; limit?: number },
): Episode[] {
  const terms = queryTerms(options.query);
  if (!terms.length) return [];
  const only = within('e.id', options.only);
  return (
    db
      .prepare(
        `SELECT e.* FROM episodes_fts f JOIN episodes e ON e.id = f.rowid
         WHERE episodes_fts MATCH ?${only.sql} ORDER BY bm25(episodes_fts), e.id DESC LIMIT 40`,
      )
      .all(ftsQuery(terms), ...only.values) as Row[]
  )
    .map(toEpisode)
    .filter((episode) => episodeMatches(episode, terms))
    .slice(0, options.limit ?? 3);
}
/** Sessions fade: half the weight after two weeks, never below 0.4. */
export const episodeRecency = (episode: Episode, now: number) =>
  0.4 +
  0.6 * 0.5 ** (Math.max(0, now - (episode.ended ?? episode.started ?? now)) / (14 * 86_400_000));
/**
 * A session is about the prompt when enough of the prompt's words appear in it: two, or three for
 * a long prompt (a couple of common words like "run" and "tests" match almost any session).
 */
export const episodeMatches = (episode: Episode, terms: string[]) =>
  matchedTerms(`${episode.goal ?? ''} ${episode.summary} ${episode.nextStep ?? ''}`, terms) >=
  Math.min(terms.length, Math.max(2, Math.min(3, Math.ceil(terms.length / 3))));
export function latestEpisode(
  db: Db,
  project: string | null,
  excludeSession = '',
): Episode | undefined {
  if (!project) return undefined;
  const row = db
    .prepare(
      'SELECT * FROM episodes WHERE project = ? AND session != ? ORDER BY coalesce(ended, started, id) DESC LIMIT 1',
    )
    .get(project, excludeSession) as Row | undefined;
  return row ? toEpisode(row) : undefined;
}
/** One message of a past session, by the part of it that has the words that were looked for. */
export interface ArchiveLine {
  entry: string;
  role: string;
  at: number;
  snippet: string;
}
export interface ArchiveHit extends ArchiveLine {
  session: string;
  /** The agent the session ran in: pi, claude-code or codex. */
  agent: string;
  /** The person's last message before it (0.37.1), when the hit is what an agent said. */
  asked?: ArchiveLine;
  /** The agent's last message before the person's next one (0.37.1), when the hit is not that. */
  answered?: ArchiveLine;
}
/** How many words of a message are shown: of the one that was found, and of the two around it. */
const SHOWN = { hit: 40, around: 28 };
/** What the search puts before a word that was found, to be taken out again. */
const FOUND = '\u0001mypi\u0001';
/** What Claude Code writes in an agent's name when no answer came. */
const NO_ANSWER = /^(API Error( \(|:)|You've hit your [\w -]*limit|Claude AI usage limit reached)/;
/** A part of so many words can still be long: a table's dashes, a line of code, a text without spaces. Then what is around the first word that was found. */
function shorter(marked: string, max = 600): string {
  const at = marked.indexOf(FOUND);
  const text = marked.replaceAll(FOUND, '');
  if (text.length <= max) return text;
  const from = at > max / 2 ? at - 100 : 0;
  return `${from ? '…' : ''}${truncate(text.slice(from).replace(/^[\uDC00-\uDFFF]/, ''), max)}`;
}
/** No caller asks for more, and each hit costs a few reads. */
const MOST_HITS = 100;
/**
 * Raw transcript search (tool use only; never injected automatically). By words, and each hit with what
 * was said around it (0.37.1): an answer seldom repeats the words of its question ("It's 5433"), and
 * until then only the question was found. The two are what the archive has. A slash command or a
 * schedule is not in it, so `asked` can be older than what set the agent to work: `at` tells.
 */
export function searchArchive(db: Db, query: string, limit = 8): ArchiveHit[] {
  const terms = queryTerms(query);
  if (!terms.length || !(limit >= 1)) return [];
  const words = ftsQuery(terms);
  // The ids alone are sorted: with their texts, a common word in a long history would sort it all.
  const found = db
    .prepare(
      `SELECT rowid AS id FROM archive_fts WHERE archive_fts MATCH ? ORDER BY bm25(archive_fts)`,
    )
    .iterate(words) as Iterable<Row>;
  const message = db.prepare(
    `SELECT a.*, coalesce(s.agent, 'pi') AS agent FROM archive a LEFT JOIN sessions s ON s.id = a.session WHERE a.id = ?`,
  );
  const roles = db.prepare('SELECT id, role FROM archive WHERE session = ?');
  /** Who said each message of a session, in order. Read once: a session can have 20,000 messages. */
  const order = new Map<string, { id: number; user: boolean }[]>();
  const talk = (session: string) => {
    let list = order.get(session);
    if (!list) {
      const rows = roles.all(session) as Row[];
      list = rows.map((row) => ({ id: Number(row.id), user: row.role === 'user' }));
      order.set(
        session,
        list.sort((a, b) => a.id - b.id),
      );
    }
    return list;
  };
  // The search's own idea of where the words are: it alone knows that "running" found "run".
  // The CAST is needed: FTS5 takes no notice of a rowid that comes as a decimal number, as Node sends it.
  const part = db.prepare(
    `SELECT snippet(archive_fts, 0, ?, '', '…', ?) AS part FROM archive_fts
     WHERE archive_fts MATCH ? AND rowid = CAST(? AS INTEGER)`,
  );
  const line = (row: Row, size: number): ArchiveLine => ({
    entry: String(row.entry),
    role: String(row.role),
    at: Number(row.at),
    snippet: shorter(
      String(
        (part.get(FOUND, size, words, Number(row.id)) as Row | undefined)?.part ??
          truncate(String(row.text).trim(), size * 6),
      ),
    ),
  });
  /** The person's last message before this one, and the agent's last one before the person's next. */
  const around = (id: number, session: string, byUser: boolean) => {
    const list = talk(session);
    const at = list.findIndex((each) => each.id === id);
    const before = byUser ? undefined : list.slice(0, at).findLast((each) => each.user);
    const next = list.findIndex((each, i) => i > at && each.user);
    const after = list.slice(at + 1, next < 0 ? undefined : next);
    // "API Error: 529 Overloaded" is no answer: what the agent said before it is.
    let last: Row | undefined;
    do last = message.get(after.pop()?.id ?? -1) as Row | undefined;
    while (last && NO_ANSWER.test(String(last.text)));
    const asked = before && line(message.get(before.id) as Row, SHOWN.around);
    const answered = last && line(last, SHOWN.around);
    return { ...(asked ? { asked } : {}), ...(answered ? { answered } : {}) };
  };
  const hits: ArchiveHit[] = [];
  /** A message that stands beside a hit is no hit of its own any more. */
  const shown = new Set<string>();
  for (const match of found) {
    const id = Number(match.id);
    const row = message.get(id) as Row;
    const session = String(row.session);
    if (shown.has(`${session} ${String(row.entry)}`)) continue;
    const hit = { ...line(row, SHOWN.hit), ...around(id, session, row.role === 'user') };
    for (const each of [hit, hit.asked, hit.answered])
      if (each) shown.add(`${session} ${each.entry}`);
    hits.push({ session, agent: String(row.agent), ...hit });
    if (hits.length >= Math.min(MOST_HITS, limit)) break;
  }
  return hits;
}
/** Where a note applies (0.34), for its line: " · for tests/**, src/db/*.ts and 2 more". */
function appliesTo(paths: string[] | null | undefined): string {
  if (!paths?.length) return '';
  const more = paths.length - 2;
  return ` · for ${agentLine(paths.slice(0, 2).join(', '))}${more > 0 ? ` and ${more} more` : ''}`;
}
/**
 * One line for a note, as every agent reads it: with a prompt, in the first message, in a run's
 * prompt. Its words, its author's name and its patterns may be a teammate's (`agentLine`).
 */
export const itemLine = (item: MemoryItem, now = Date.now()) =>
  `[m:${item.id}] ${item.type} · ${ago(item.updated, now)}${item.project?.startsWith('handbook:') ? ' · team handbook' : ''}${item.author ? ` · from ${agentLine(item.authorName) || 'a teammate'}` : ''}${appliesTo(item.paths)} — ${agentLine(item.text)}${item.review?.reason === 'missing' ? ' (some files it names are gone)' : ''}`;
/** One line for a session; `next` adds its planned next step (only the latest, recent one). */
export const episodeLine = (episode: Episode, now = Date.now(), next = true) =>
  `[e:${episode.id}] earlier session · ${ago(episode.ended ?? episode.started, now)} — ${truncate(
    agentLine(
      [
        episode.goal && `Goal: ${episode.goal}.`,
        next && episode.nextStep && `Next: ${episode.nextStep}`,
        !episode.goal && !(next && episode.nextStep) && episode.summary,
      ]
        .filter(Boolean)
        .join(' '),
    ),
    400,
  )}`;
export function fitTokens<T>(entries: T[], render: (entry: T) => string, budget: number): T[] {
  const kept: T[] = [];
  let used = 0;
  for (const entry of entries) {
    const cost = estimateTokens(render(entry)) + 2;
    if (used + cost > budget) continue;
    kept.push(entry);
    used += cost;
  }
  return kept;
}
