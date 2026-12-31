import { agentLine, sha256, type Cited, promptFile } from '@mypi/shared';
import { centroid, kmeans } from './cluster.js';
import { callsToday, countBudget, newBatch, today, transaction, type Db, type Row } from './db.js';
import type { Items } from './items.js';
import { completeJson, type Llm } from './llm.js';
import {
  expertTopics,
  hasExpertInUse,
  projectsOf,
  readable,
  readOf,
  recordOf,
  summaryWanted,
} from './topic-read.js';

export interface CurateDeps {
  db: Db;
  items: Items;
  llm: Llm | null;
  /** Note vectors (item id → unit vector) for centroid assignment and clustering. */
  vectors?: Map<number, Float32Array> | null;
  dailyCap?: number;
  now?: () => number;
}
export interface CurateResult {
  scope: string;
  mode: 'skip' | 'assigned' | 'incremental' | 'full';
  reason?: string;
  calls: number;
  topics: number;
  batch?: string;
}
interface Note {
  id: number;
  type: string;
  text: string;
  topic: number | null;
  by: string | null;
  updated: number;
}
interface Topic {
  id: number;
  name: string;
  summary: string;
  locked: boolean;
  /** Its name is its person's (locked 2, 0.38); under a lock 1 the name may still be the model's. */
  own: boolean;
  position: number;
}
const HOUR = 3_600_000;
const system = () => promptFile(import.meta.url, 'curate');
const line = (n: Note) =>
  `m:${n.id} [${n.type}] ${agentLine(n.text).slice(0, 180)}${n.by === 'user' ? ` (fixed: t:${n.topic})` : ''}`;
/** Scopes worth organizing: the profile and every project with notes. */
export function curationScopes(db: Db): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT CASE WHEN kind = 'profile' THEN 'profile' ELSE project END AS scope
       FROM items WHERE status IN ('active','pinned')`,
    )
    .all() as Row[];
  return rows.map((r) => String(r.scope)).filter(Boolean);
}
function notesIn(db: Db, scope: string): Note[] {
  const rows = (
    scope === 'profile'
      ? db
          .prepare(
            `SELECT * FROM items WHERE status IN ('active','pinned') AND kind = 'profile' AND held = 0 AND hidden = 0 ORDER BY id`,
          )
          .all()
      : // Not a teammate's note that waits for an OK, nor one hidden (0.38): what the topic maker writes reaches agents.
        db
          .prepare(
            `SELECT * FROM items WHERE status IN ('active','pinned') AND project = ? AND held = 0 AND hidden = 0 ORDER BY id`,
          )
          .all(scope)
  ) as Row[];
  return rows.map((r) => ({
    id: Number(r.id),
    type: String(r.type),
    text: String(r.text),
    topic: r.topic == null ? null : Number(r.topic),
    by: (r.topic_by as string | null) ?? null,
    updated: Number(r.updated),
  }));
}
function topicsIn(db: Db, scope: string): Topic[] {
  return (
    db
      .prepare('SELECT * FROM topics WHERE scope = ? AND archived IS NULL ORDER BY position, id')
      .all(scope) as Row[]
  ).map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    summary: String(r.summary),
    locked: Boolean(r.locked),
    own: Number(r.locked) === 2,
    position: Number(r.position),
  }));
}
/** Keep only citations of allowed notes; returns the cleaned text and the cited ids. */
export function cite(text: string, allowed: Set<number>): Cited {
  const cites: number[] = [];
  const clean = text
    .replace(/\[m:(\d+)\]/g, (match, id: string) => {
      const n = Number(id);
      if (!allowed.has(n)) return '';
      if (!cites.includes(n)) cites.push(n);
      return match;
    })
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
  return { text: clean, cites };
}
const bullets = (raw: unknown, allowed: Set<number>): Cited[] =>
  (Array.isArray(raw) ? raw : [])
    .filter((b): b is string => typeof b === 'string')
    .map((b) => cite(b.slice(0, 400), allowed))
    .filter((b) => b.cites.length > 0 && b.text)
    .slice(0, 6);
const digestOf = (notes: Note[]) =>
  sha256(notes.map((n) => `${n.id}:${n.updated}`).join(',')).slice(0, 24);
const jaccard = (a: Set<number>, b: Set<number>) => {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return a.size + b.size - both ? both / (a.size + b.size - both) : 0;
};
interface Group {
  name: string;
  summary: string;
  members: Set<number>;
  wanted?: number;
}

/** Organize one scope into topics with summaries. Cheap: no model call unless notes changed. */
export async function curateScope(
  deps: CurateDeps,
  scope: string,
  options: { force?: boolean; full?: boolean; signal?: AbortSignal } = {},
): Promise<CurateResult> {
  const { db } = deps;
  const now = deps.now?.() ?? Date.now();
  const notes = notesIn(db, scope);
  const state = db.prepare('SELECT * FROM curation WHERE scope = ?').get(scope) as Row | undefined;
  const digest = digestOf(notes);
  const skip = (reason: string): CurateResult => ({
    scope,
    mode: 'skip',
    reason,
    calls: 0,
    topics: topicsIn(db, scope).length,
  });
  // Where an expert is in use, the model is shown no topic name or summary that agents may not read: such a topic is shown by
  // its number. One whose summary agents can no longer read (a note it was written from went, or changed) gets a new name
  // and summary within 3 hours. Repairs take at most half of the day's calls (one, at a small limit), and ordinary passes
  // leave them the last two.
  const inUse = scope !== 'profile' && hasExpertInUse(db, scope);
  const wanted = inUse && summaryWanted(db, scope);
  const cap = deps.dailyCap ?? 12;
  const reserve = cap >= 6 && hasExpertInUse(db) ? 2 : 0;
  const waited =
    now - Math.max(Number(state?.curated_at ?? 0), Number(state?.tried_at ?? 0)) >= 3 * HOUR;
  // A try may take two calls: there must be room for both.
  const repair =
    wanted &&
    waited &&
    callsToday(db, 'curate-repair') + 2 <= Math.max(2, cap / 2) &&
    callsToday(db, 'curate') + 2 <= cap;
  const rested = waited && callsToday(db, 'curate') + 2 <= cap / 2;
  if (!options.force && !repair) {
    if (state?.digest === digest) return skip('unchanged');
    if (notes.length < 6) return skip('too few notes');
    if (state?.curated_at && now - Number(state.curated_at) < 20 * HOUR)
      return skip('curated recently');
    // After a try that gave nothing, the next waits as a repair does: one project cannot spend the day's calls.
    if (Number(state?.tried_at ?? 0) > Number(state?.curated_at ?? 0) && !rested)
      return skip('tried recently');
  }
  const topics = topicsIn(db, scope);
  const mine = projectsOf(db, scope);
  const reads = new Map(
    (
      db.prepare('SELECT * FROM topics WHERE scope = ? AND archived IS NULL').all(scope) as Row[]
    ).map((r) => [Number(r.id), readOf(r)]),
  );
  const clear = new Set(
    [...reads].filter(([, read]) => readable(db, read, mine)).map(([id]) => id),
  );
  const unclear = topics.filter((t) => !clear.has(t.id));
  /** Shown by its number only: agents may not read its summary, and its name may come from the same notes. */
  const hiddenId = (id: number) => inUse && !clear.has(id);
  const hidden = (t: Topic) => hiddenId(t.id);
  /** Elsewhere the model is shown all, as before 0.38; what it writes then waits like a summary from before 0.38. */
  const stale = !inUse && unclear.length > 0;
  const record = (summary: string, shown: Note[], summaries: number[] = []) =>
    recordOf(
      summary,
      shown,
      summaries
        .filter((id) => !hiddenId(id))
        .map((id) => reads.get(id))
        .filter((read) => read !== undefined),
      stale,
    );
  // Every call of the model counts against the day's limit, also a second try for an answer of no use; none goes past it.
  const ask = async (user: string) => {
    db.prepare('INSERT OR IGNORE INTO curation(scope) VALUES (?)').run(scope);
    db.prepare('UPDATE curation SET tried_at = ? WHERE scope = ?').run(now, scope);
    const llm = deps.llm!;
    const counted: Llm = {
      label: llm.label,
      async complete(system, user, signal) {
        if (callsToday(db, 'curate') >= limit)
          throw new Error('daily limit for organizing reached');
        // Counted before it is made: one that fails with an error may be billed too.
        countBudget(db, 'curate', {});
        if (repair) countBudget(db, 'curate-repair', {});
        const response = await llm.complete(system, user, signal);
        db.prepare(
          'UPDATE budget SET input = input + ?, output = output + ?, cost = cost + ? WHERE day = ? AND purpose = ?',
        ).run(response.usage.input, response.usage.output, response.usage.cost, today(), 'curate');
        return response;
      },
    };
    const { value } = await completeJson(
      counted,
      system(),
      user,
      (raw) => raw as Record<string, unknown>,
      options.signal,
    );
    return value;
  };
  const full =
    Boolean(options.full) ||
    !topics.length ||
    !state?.full_at ||
    now - Number(state.full_at) > 7 * 24 * HOUR;
  const batch = newBatch(`curate:${scope}`);
  const allowed = new Set(notes.map((n) => n.id));
  const vectors = deps.vectors ?? null;
  const save = (summary: Cited[] | null, fullAt: number | null) => {
    db.prepare('INSERT OR IGNORE INTO curation(scope) VALUES (?)').run(scope);
    db.prepare(
      `UPDATE curation SET digest = ?, curated_at = ?, batch = ?, error = NULL,
         summary = coalesce(?, summary), full_at = coalesce(?, full_at) WHERE scope = ?`,
    ).run(digest, now, batch, summary ? JSON.stringify(summary) : null, fullAt, scope);
  };
  const limit = repair ? cap : cap - reserve;
  const canCall = () => deps.llm && callsToday(db, 'curate') < limit;
  if (!full) {
    // Incremental: place new notes by their nearest topic, and only ask the model when much changed.
    const active = new Set(topics.map((t) => t.id));
    const centroids = new Map<number, Float32Array>();
    for (const t of topics) {
      const c = centroid(
        notes.filter((n) => n.topic === t.id && vectors?.has(n.id)).map((n) => vectors!.get(n.id)!),
      );
      if (c) centroids.set(t.id, c);
    }
    const placed: { id: number; topic: number; by: 'auto' }[] = [];
    const remaining: Note[] = [];
    for (const n of notes.filter((x) => x.topic === null || !active.has(x.topic))) {
      const v = vectors?.get(n.id);
      let best: [number, number] = [0, -1];
      if (v)
        for (const [id, c] of centroids)
          best = Math.max(best[1], dot(v, c)) === best[1] ? best : [id, dot(v, c)];
      if (best[1] >= 0.45) placed.push({ id: n.id, topic: best[0], by: 'auto' });
      else remaining.push(n);
    }
    const since = Number(state?.curated_at ?? 0);
    const churned = topics.some((t) => {
      const members = notes.filter((n) => n.topic === t.id);
      return (
        members.length && members.filter((n) => n.updated > since).length / members.length >= 0.2
      );
    });
    if (remaining.length < 5 && !churned && !wanted) {
      transaction(db, () => {
        deps.items.setTopics(placed, batch, 'placed by similarity');
        save(null, null);
      });
      return { scope, mode: 'assigned', calls: 0, topics: topics.length, batch };
    }
    if (!canCall()) return skip('daily limit for organizing reached');
    const changed = notes.filter((n) => remaining.includes(n) || n.updated > since).slice(0, 80);
    // Only the topics of experts in use are asked for a new name and summary, their notes first; other topics agents may not
    // read are shown by number and keep theirs.
    const needs = new Set(expertTopics(db, scope).filter((id) => hiddenId(id)));
    const others = [
      ...notes.filter((n) => n.topic !== null && needs.has(n.topic)),
      ...notes.filter((n) => n.topic === null || !needs.has(n.topic)),
    ]
      .filter((n) => !changed.includes(n))
      .slice(0, 60);
    // Any summary it writes may hold words of all it is shown: these notes, and each topic's summary, so also what those
    // were written from.
    const read = (summary: string) =>
      record(
        summary,
        [...changed, ...others],
        topics.map((t) => t.id),
      );
    const topicLine = (t: Topic) =>
      !hidden(t)
        ? `t:${t.id} ${t.name}${t.locked ? ' (locked)' : ''}: ${t.summary.slice(0, 200)}`
        : needs.has(t.id)
          ? `t:${t.id}${t.own ? ' (locked)' : ''}: needs a new ${t.own ? '' : 'name and '}summary, from its notes below`
          : `t:${t.id}${t.own ? ' (locked)' : ''}`;
    const user = [
      'Mode: update. Place the notes below into existing topics (or new ones), refresh summaries that changed, and rewrite the overall summary.',
      `Existing topics:\n${topics.map(topicLine).join('\n')}`,
      `Notes to place or that changed:\n${changed.map(line).join('\n')}`,
      `Other notes in this scope (for the overall summary):\n${others.map(line).join('\n')}`,
      needs.size
        ? 'JSON: {"summary": ["bullet [m:ID]"], "topics": [{"id": 3, "summary": "... [m:ID]"}, {"id": 4, "name": "... (for a topic that needs one)", "summary": "..."}], "assign": [{"note": 12, "topic": 3}], "new": [{"name": "...", "summary": "...", "notes": [12]}]}'
        : 'JSON: {"summary": ["bullet [m:ID]"], "topics": [{"id": 3, "summary": "... [m:ID]"}], "assign": [{"note": 12, "topic": 3}], "new": [{"name": "...", "summary": "...", "notes": [12]}]}',
    ].join('\n\n');
    const value = await ask(user);
    transaction(db, () => {
      const summary = bullets(value.summary, allowed);
      for (const t of Array.isArray(value.topics)
        ? (value.topics as { id?: number; name?: string; summary?: string }[])
        : []) {
        const topic = topics.find((x) => x.id === t.id);
        if (!topic || typeof t.summary !== 'string') continue;
        // A topic shown by its number keeps no name the model did not see written again.
        const name = String(t.name ?? '')
          .trim()
          .slice(0, 80);
        if (hidden(topic) && !topic.own && !name) continue;
        const c = cite(t.summary.slice(0, 600), allowed);
        db.prepare(
          'UPDATE topics SET name = ?, summary = ?, cites = ?, read = ?, updated = ? WHERE id = ?',
        ).run(
          hidden(topic) && !topic.own ? name : topic.name,
          c.text,
          JSON.stringify(c.cites),
          read(c.text),
          now,
          topic.id,
        );
      }
      const assignments = [...placed];
      for (const a of Array.isArray(value.assign)
        ? (value.assign as { note?: number; topic?: number }[])
        : [])
        if (
          allowed.has(Number(a.note)) &&
          active.has(Number(a.topic)) &&
          notes.find((n) => n.id === a.note)?.by !== 'user'
        )
          assignments.push({ id: Number(a.note), topic: Number(a.topic), by: 'auto' });
      let position = topics.length;
      for (const g of Array.isArray(value.new)
        ? (value.new as { name?: string; summary?: string; notes?: number[] }[])
        : []) {
        const ids = (g.notes ?? []).filter(
          (id) => allowed.has(id) && notes.find((n) => n.id === id)?.by !== 'user',
        );
        if (!g.name || !ids.length || topics.length + position - topics.length >= 12) continue;
        const c = cite(String(g.summary ?? ''), allowed);
        const id = insertTopic(db, scope, g.name, c, position++, now, read(c.text));
        for (const note of ids) assignments.push({ id: note, topic: id, by: 'auto' });
      }
      deps.items.setTopics(assignments, batch, 'organized by the model');
      save(summary.length ? summary : null, null);
    });
    return { scope, mode: 'incremental', calls: 1, topics: topicsIn(db, scope).length, batch };
  }
  if (!canCall()) return skip(deps.llm ? 'daily limit for organizing reached' : 'no model');
  // Full: one call, bounded in size by clustering large scopes first.
  const withVectors = notes.filter((n) => vectors?.has(n.id));
  const clustered = notes.length > 120 && withVectors.length >= notes.length * 0.8;
  let groupsFromClusters: Note[][] = [];
  let user: string;
  // The notes the model is shown: any summary it writes may hold words of each of them.
  const shown = new Map<number, Note>();
  // A locked name may be the model's too, when its person rewrote only the summary: none is shown that agents may not read.
  const header = `Existing topics:\n${topics.map((t) => (hidden(t) ? `t:${t.id}${t.own ? ' (locked)' : ''}` : `t:${t.id} ${t.name}${t.locked ? ' (locked)' : ''}`)).join('\n') || 'none'}`;
  if (clustered) {
    const k = Math.max(5, Math.min(14, Math.ceil(withVectors.length / 25)));
    const assign = kmeans(
      withVectors.map((n) => vectors!.get(n.id)!),
      k,
    );
    groupsFromClusters = Array.from({ length: k }, (_, j) =>
      withVectors.filter((_, i) => assign[i] === j),
    ).filter((g) => g.length);
    const samples = groupsFromClusters.map((g, j) => {
      const c = centroid(g.map((n) => vectors!.get(n.id)!))!;
      const central = [...g]
        .sort((a, b) => dot(vectors!.get(b.id)!, c) - dot(vectors!.get(a.id)!, c))
        .slice(0, 8);
      for (const n of central) shown.set(n.id, n);
      return `c:${j} (${g.length} notes)\n${central.map(line).join('\n')}`;
    });
    user = [
      `Mode: full, ${notes.length} notes pre-grouped into clusters (a sample of each is shown). Name and summarize topics; a topic may merge clusters.`,
      header,
      samples.join('\n\n'),
      'JSON: {"summary": ["bullet [m:ID]"], "topics": [{"id": 3, "name": "...", "summary": "... [m:ID]", "clusters": [0, 2]}]}',
    ].join('\n\n');
  } else {
    for (const n of notes.slice(0, 120)) shown.set(n.id, n);
    user = [
      `Mode: full, ${Math.min(notes.length, 120)} notes. Group all of them into topics.`,
      header,
      notes.slice(0, 120).map(line).join('\n'),
      'JSON: {"summary": ["bullet [m:ID]"], "topics": [{"id": 3, "name": "...", "summary": "... [m:ID]", "notes": [12, 15]}]}',
    ].join('\n\n');
  }
  const value = await ask(user);
  const fixed = new Map(
    notes.filter((n) => n.by === 'user' && n.topic !== null).map((n) => [n.id, n.topic!]),
  );
  const groups: Group[] = (
    Array.isArray(value.topics) ? (value.topics as Record<string, unknown>[]) : []
  )
    .map((t) => {
      const ids = clustered
        ? (Array.isArray(t.clusters) ? (t.clusters as number[]) : []).flatMap(
            (j) => groupsFromClusters[j]?.map((n) => n.id) ?? [],
          )
        : (Array.isArray(t.notes) ? (t.notes as number[]) : []).filter((id) => allowed.has(id));
      return {
        name: String(t.name ?? '')
          .trim()
          .slice(0, 80),
        summary: String(t.summary ?? ''),
        members: new Set(ids.filter((id) => !fixed.has(id))),
        ...(typeof t.id === 'number' ? { wanted: t.id } : {}),
      };
    })
    .filter((g) => g.name && g.members.size)
    .slice(0, 12);
  if (!groups.length) {
    db.prepare(
      `INSERT INTO curation(scope, error) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET error = excluded.error`,
    ).run(scope, 'the model returned no topics');
    return skip('the model returned no topics');
  }
  transaction(db, () => {
    // Keep topic ids stable: match new groups to old topics by overlapping notes.
    const oldMembers = new Map(
      topics.map((t) => [t.id, new Set(notes.filter((n) => n.topic === t.id).map((n) => n.id))]),
    );
    const pairs: [number, number, number][] = [];
    groups.forEach((g, gi) => {
      for (const t of topics) {
        const j = jaccard(g.members, oldMembers.get(t.id)!);
        if (j >= 0.5 || g.wanted === t.id)
          pairs.push([gi, t.id, j + (g.wanted === t.id ? 0.01 : 0)]);
      }
    });
    pairs.sort((a, b) => b[2] - a[2]);
    const groupTopic = new Map<number, number>();
    const usedTopics = new Set<number>();
    for (const [gi, tid] of pairs)
      if (!groupTopic.has(gi) && !usedTopics.has(tid)) {
        groupTopic.set(gi, tid);
        usedTopics.add(tid);
      }
    const assignments: { id: number; topic: number | null; by: 'auto' }[] = [];
    // The names it is shown came from what those topics' summaries were written from.
    const read = (c: Cited) =>
      record(
        c.text,
        [...shown.values()],
        topics.map((t) => t.id),
      );
    groups.forEach((g, gi) => {
      const members = new Set(g.members);
      const c = cite(g.summary.slice(0, 600), members.size ? members : allowed);
      let id = groupTopic.get(gi);
      if (id !== undefined) {
        const t = topics.find((x) => x.id === id)!;
        db.prepare(
          'UPDATE topics SET name = ?, summary = ?, cites = ?, read = ?, position = ?, updated = ? WHERE id = ?',
          // A locked name stays, but not one of the model's that agents may not read.
        ).run(
          t.own || (t.locked && !hidden(t)) ? t.name : g.name,
          c.text,
          JSON.stringify(c.cites),
          read(c),
          gi,
          now,
          id,
        );
      } else id = insertTopic(db, scope, g.name, c, gi, now, read(c));
      for (const note of g.members) assignments.push({ id: note, topic: id, by: 'auto' });
    });
    // Held and hidden notes are not the model's to read (0.38). One its person placed keeps its topic; the others go
    // where their topic goes.
    const outside = db
      .prepare(
        `SELECT id, topic, topic_by FROM items WHERE project = ? AND status IN ('active','pinned')
         AND (held = 1 OR hidden = 1) AND topic IS NOT NULL`,
      )
      .all(scope) as Row[];
    const kept = new Set([
      ...groupTopic.values(),
      ...fixed.values(),
      ...outside.filter((n) => n.topic_by === 'user').map((n) => Number(n.topic)),
    ]);
    for (const t of topics.filter((x) => !kept.has(x.id))) {
      const counts = new Map<number, number>();
      for (const a of assignments)
        if (oldMembers.get(t.id)!.has(a.id) && a.topic)
          counts.set(a.topic, (counts.get(a.topic) ?? 0) + 1);
      const into = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      for (const n of outside)
        if (Number(n.topic) === t.id)
          assignments.push({ id: Number(n.id), topic: into, by: 'auto' });
      db.prepare('UPDATE topics SET archived = ?, merged_into = ? WHERE id = ?').run(
        now,
        into,
        t.id,
      );
    }
    const placed = new Set(assignments.map((a) => a.id));
    for (const n of notes)
      if (!placed.has(n.id) && !fixed.has(n.id) && n.topic !== null && !kept.has(n.topic))
        assignments.push({ id: n.id, topic: null, by: 'auto' });
    deps.items.setTopics(assignments, batch, 'organized by the model');
    save(bullets(value.summary, allowed), now);
  });
  return { scope, mode: 'full', calls: 1, topics: topicsIn(db, scope).length, batch };
}
function insertTopic(
  db: Db,
  scope: string,
  name: string,
  summary: Cited,
  position: number,
  now: number,
  read: string,
): number {
  const row = db
    .prepare(
      'INSERT INTO topics(scope, name, summary, cites, read, position, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
    )
    .get(
      scope,
      name.slice(0, 80),
      summary.text,
      JSON.stringify(summary.cites),
      read,
      position,
      now,
      now,
    ) as Row;
  return Number(row.id);
}
const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
/** Organize every scope that changed (the daily job). Stops at the first error. */
export async function curateAll(deps: CurateDeps, signal?: AbortSignal): Promise<CurateResult[]> {
  const results: CurateResult[] = [];
  for (const scope of curationScopes(deps.db)) {
    try {
      results.push(await curateScope(deps, scope, signal ? { signal } : {}));
    } catch (error) {
      deps.db
        .prepare(
          `INSERT INTO curation(scope, error) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET error = excluded.error`,
        )
        .run(scope, String(error).slice(0, 300));
      results.push({ scope, mode: 'skip', reason: String(error), calls: 0, topics: 0 });
    }
  }
  return results;
}
