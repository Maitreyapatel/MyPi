import { resolveProject } from './projects.js';
import {
  EXPERT_STATES,
  redact,
  slugOf,
  UserError,
  type Expert,
  type ExpertNote,
  type ExpertState,
} from '@mypi/shared';
import type { Db, Row } from './db.js';

/**
 * Experts (0.38, STEP2 in the plans): one of MyPi's own topics of a project, proposed to its person, and used once they say
 * so. What an expert knows is its topic's summary and notes, read when asked: nothing is copied. The test of step 1 chose
 * this: a project's topic summaries at a session's start kept 95% of a team's steps, against 84% with recall alone.
 */
export { EXPERT_STATES } from '@mypi/shared';
export type { Expert, ExpertNote, ExpertState } from '@mypi/shared';
export const EXPERT_USES = ['start', 'name', 'tool'] as const;
export type ExpertUse = (typeof EXPERT_USES)[number];
/** A topic is ready to be proposed with this many notes, from this many sessions. */
export const READY_NOTES = 3;
export const READY_SESSIONS = 2;
/** Proposals shown at a time, the largest first. */
export const SHOWN_PROPOSALS = 3;

/** The summary as a person and an agent read it: without the numbers of the notes it rests on. */
export const plainSummary = (text: string): string =>
  text
    .replace(/\s*\[m:\d+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Notes an expert knows: those of its topic, in its project, that recall may show. */
const NOTES = `kind = 'project' AND project = ? AND status IN ('active','pinned') AND held = 0 AND hidden = 0 AND topic = ?`;

function sized(db: Db, scope: string, topic: number) {
  const row = db
    .prepare(
      `SELECT count(*) AS notes, count(DISTINCT CASE WHEN source LIKE 'session:%' THEN source END) AS sessions,
         min(created) AS first, max(created) AS last FROM items WHERE ${NOTES}`,
    )
    .get(scope, topic) as Row;
  return {
    notes: Number(row.notes),
    sessions: Number(row.sessions),
    first: row.first == null ? null : Number(row.first),
    last: row.last == null ? null : Number(row.last),
  };
}
/** Where a summary's sentences part: after `.`, `!` or `?` and the citations that follow it. */
const SENTENCE = /(?<=[.!?](?:\s*\[m:\d+\])*)\s+(?!\[m:)/;
/**
 * Whether the topic maker could have read nothing that recall keeps out now. It reads a project's held and hidden notes too,
 * and a summary is not written again when a note leaves: then only sentences that cite notes the expert knows are safe.
 */
function clean(db: Db, scope: string, since: number): boolean {
  const kept = db
    .prepare(
      `SELECT 1 FROM items WHERE kind = 'project' AND project = ?
       AND (held = 1 OR hidden = 1 OR (status NOT IN ('active','pinned') AND updated >= ?)) LIMIT 1`,
    )
    .get(scope, since);
  if (kept) return false;
  // A forgotten note leaves no row, only its line in the journal (without a copy when it was purged). Its project may have
  // merged into this one since.
  const gone = db
    .prepare(
      `SELECT json_extract(before, '$.project') AS project, before IS NULL AS purged FROM journal
       WHERE op = 'forget' AND at >= ?1
       AND id > coalesce((SELECT id FROM journal WHERE at < ?1 ORDER BY id DESC LIMIT 1), 0) LIMIT 201`,
    )
    .all(since) as Row[];
  return (
    gone.length <= 200 &&
    gone.every(
      (r) =>
        !Number(r.purged) && (r.project == null || resolveProject(db, String(r.project)) !== scope),
    )
  );
}
/**
 * What agents may read of an expert: the person's own words, or the sentences of the topic's summary they may know. A
 * sentence that cites is kept when all it cites are the expert's notes. One that cites nothing is kept when the person wrote
 * the topic's summary, or when the topic maker read nothing that recall keeps out now. Secrets are taken out of all.
 */
function agentSummary(db: Db, row: Row, topic: Row | undefined, scope: string): string {
  if (row.summary != null) return plainSummary(redact(String(row.summary)));
  if (!topic || topic.archived != null) return '';
  const known = new Set(
    (db.prepare(`SELECT id FROM items WHERE ${NOTES}`).all(scope, Number(topic.id)) as Row[]).map(
      (r) => Number(r.id),
    ),
  );
  let free: boolean | undefined;
  const kept = String(topic.summary ?? '')
    .split(SENTENCE)
    .filter((sentence) => {
      const cites = [...sentence.matchAll(/\[m:(\d+)\]/g)].map((m) => Number(m[1]));
      if (cites.length) return cites.every((id) => known.has(id));
      free ??= Number(topic.locked) === 1 || clean(db, scope, Number(topic.updated));
      return free;
    });
  return plainSummary(redact(kept.join(' ')));
}
const RANK = { used: 0, proposed: 1, aside: 2 } as const;
/** Its own `@name`, or `expert-ID` for a name of no letters or digits. */
const baseSlug = (name: string, id: number) => slugOf(name) || `expert-${id}`;
/**
 * Every expert, with its project read from its topic: projects that merge take their topics, and the topics their experts.
 * Two experts of a project never share an `@name`: the one in use keeps it, then the older; the other gets `-2`.
 */
function allExperts(db: Db): Expert[] {
  const rows = db.prepare('SELECT * FROM experts ORDER BY id').all() as Row[];
  const placed = rows.map((row) => {
    const topic =
      Number(row.topic) > 0
        ? (db.prepare('SELECT * FROM topics WHERE id = ?').get(Number(row.topic)) as
            | Row
            | undefined)
        : undefined;
    const scope = topic ? String(topic.scope) : String(row.scope);
    const name = (row.name as string | null) ?? String(topic?.name ?? 'An expert');
    return { row, topic, scope, name };
  });
  const taken = new Map<string, Set<string>>();
  const slugs = new Map<number, string>();
  for (const p of [...placed].sort(
    (a, b) =>
      RANK[a.row.state as ExpertState] - RANK[b.row.state as ExpertState] ||
      Number(a.row.id) - Number(b.row.id),
  )) {
    const mine = taken.get(p.scope) ?? new Set<string>();
    taken.set(p.scope, mine);
    const base = baseSlug(p.name, Number(p.row.id));
    let slug = base;
    for (let n = 2; mine.has(slug); n++) slug = `${base}-${n}`;
    mine.add(slug);
    slugs.set(Number(p.row.id), slug);
  }
  return placed.map(({ row, topic, scope, name }) => {
    const size =
      Number(row.topic) > 0
        ? sized(db, scope, Number(row.topic))
        : { notes: 0, sessions: 0, first: null, last: null };
    return {
      id: Number(row.id),
      scope,
      topic: Number(row.topic),
      name,
      slug: slugs.get(Number(row.id))!,
      summary: agentSummary(db, row, topic, scope),
      state: row.state as ExpertState,
      reason: (row.reason as string | null) ?? null,
      ...size,
      // New only after a first look: a proposal nobody opened has nothing "since you looked".
      fresh: Number(row.seen) > 0 ? Math.max(0, size.notes - Number(row.seen)) : 0,
      changed: { name: row.name != null, summary: row.summary != null },
      // Its topic is gone, or its notes went to another expert.
      lost: !topic || topic.archived != null,
      created: Number(row.created),
      decided: row.decided == null ? null : Number(row.decided),
    };
  });
}

/**
 * An expert follows its topic: into another project when projects merge, and into another topic when the topic maker merges
 * it. When that topic already is an expert, the one in use stays (the older, if both are). The other is set aside with the
 * reason, and stays listed under "Set aside".
 */
export function followTopics(db: Db, now = Date.now()) {
  db.prepare(
    `UPDATE experts SET scope = (SELECT scope FROM topics WHERE id = experts.topic), updated = ?
     WHERE topic > 0 AND scope != coalesce((SELECT scope FROM topics WHERE id = experts.topic), scope)`,
  ).run(now);
  const moved = db
    .prepare(
      `SELECT e.id, e.topic, e.state, e.created, e.name FROM experts e JOIN topics t ON t.id = e.topic
       WHERE t.archived IS NOT NULL AND t.merged_into IS NOT NULL`,
    )
    .all() as Row[];
  for (const row of moved) {
    let topic = Number(row.topic);
    for (let i = 0; i < 20; i++) {
      const t = db.prepare('SELECT archived, merged_into FROM topics WHERE id = ?').get(topic) as
        | Row
        | undefined;
      if (!t || t.archived == null || t.merged_into == null) break;
      topic = Number(t.merged_into);
    }
    const live = db.prepare('SELECT * FROM topics WHERE id = ?').get(topic) as Row | undefined;
    if (!live || live.archived != null || topic === Number(row.topic)) continue;
    const there = db
      .prepare('SELECT id, state, created, name FROM experts WHERE topic = ?')
      .get(topic) as Row | undefined;
    if (!there) {
      db.prepare('UPDATE experts SET topic = ?, scope = ?, updated = ? WHERE id = ?').run(
        topic,
        String(live.scope),
        now,
        Number(row.id),
      );
      continue;
    }
    const rank = (r: Row) => [RANK[r.state as ExpertState], Number(r.created)] as const;
    const [a, b] = [rank(row), rank(there)];
    const stays = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? row : there;
    const goes = stays === row ? there : row;
    const to = baseSlug((stays.name as string | null) ?? String(live.name), Number(stays.id));
    // The one that goes keeps a topic of its own that no longer counts, and so never follows again.
    db.prepare(
      `UPDATE experts SET state = 'aside', reason = ?, topic = ?, updated = ? WHERE id = ?`,
    ).run(`Its notes went to @${to}.`, -Number(goes.id), now, Number(goes.id));
    if (stays === row)
      db.prepare('UPDATE experts SET topic = ?, scope = ?, updated = ? WHERE id = ?').run(
        topic,
        String(live.scope),
        now,
        Number(row.id),
      );
  }
}

/** Adds a proposal for each ready topic of a project that never was one. Returns how many it added. No model call. */
export function proposeExperts(db: Db, now = Date.now()): number {
  followTopics(db, now);
  const topics = db
    .prepare(
      `SELECT t.id, t.scope FROM topics t WHERE t.archived IS NULL AND t.scope != 'profile'
       AND NOT EXISTS (SELECT 1 FROM experts e WHERE e.topic = t.id)`,
    )
    .all() as Row[];
  let added = 0;
  for (const t of topics) {
    const size = sized(db, String(t.scope), Number(t.id));
    if (size.notes < READY_NOTES || size.sessions < READY_SESSIONS) continue;
    db.prepare(
      `INSERT INTO experts(scope, topic, state, created, updated) VALUES (?, ?, 'proposed', ?, ?)`,
    ).run(String(t.scope), Number(t.id), now, now);
    added++;
  }
  return added;
}

/**
 * The experts of one project, or of all: the used first, then the proposals by size, then those set aside. A proposal whose
 * topic is gone leaves; one in use stays, for its person to look at; one MyPi set aside stays with its reason.
 */
export function listExperts(db: Db, scope?: string): Expert[] {
  return allExperts(db)
    .filter((e) => scope === undefined || e.scope === scope)
    .filter((e) => (e.topic > 0 ? e.state === 'used' || !e.lost : e.reason !== null))
    .sort((a, b) => RANK[a.state] - RANK[b.state] || b.notes - a.notes || a.id - b.id);
}
/** The proposals a person is shown now: at most three for each project, the largest first. */
export const shownProposals = (experts: Expert[]): Expert[] => {
  const count = new Map<string, number>();
  return experts.filter((e) => {
    if (e.state !== 'proposed') return false;
    const n = count.get(e.scope) ?? 0;
    count.set(e.scope, n + 1);
    return n < SHOWN_PROPOSALS;
  });
};
export function expertById(db: Db, id: number): Expert {
  const e = allExperts(db).find((x) => x.id === id);
  if (!e) throw new UserError(`No expert ${id}.`, 'List them with `mypi experts`.', 'NOT_FOUND');
  return e;
}
/** The expert of a project that `@name` names, in any state: what may come along is the caller's to say. */
export function expertByName(db: Db, scope: string, name: string): Expert | null {
  const slug = slugOf(name.replace(/^@/, ''));
  return listExperts(db, scope).find((e) => e.slug === slug) ?? null;
}
/** What an expert knows: its notes, pinned first, then the newest, each with the name of a teammate who wrote it. */
export function expertNotes(db: Db, expert: Expert): ExpertNote[] {
  if (expert.topic <= 0) return [];
  return (
    db
      .prepare(
        `SELECT i.*, u.name AS author_name FROM items i LEFT JOIN team_users u ON u.id = i.author
         WHERE i.kind = 'project' AND i.project = ? AND i.status IN ('active','pinned') AND i.held = 0
           AND i.hidden = 0 AND i.topic = ?
         ORDER BY i.status = 'pinned' DESC, i.updated DESC, i.id DESC`,
      )
      .all(expert.scope, expert.topic) as Row[]
  ).map((r) => ({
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

export interface ExpertChange {
  state?: ExpertState;
  /** A new name; null gives it the topic's name back. */
  name?: string | null;
  /** New words for what agents see first; null gives it the topic's summary back. */
  summary?: string | null;
  /** The person looked at its notes. */
  seen?: boolean;
}
/** The person decides about an expert. A used expert keeps its name, so that `@name` keeps working. */
export function changeExpert(db: Db, id: number, change: ExpertChange, now = Date.now()): Expert {
  const before = expertById(db, id);
  const deciding =
    change.state !== undefined || change.name !== undefined || change.summary !== undefined;
  if ((before.topic <= 0 && deciding) || (before.lost && change.state === 'used'))
    throw new UserError(
      before.reason ?? 'Its topic is gone from Knowledge.',
      'Use the expert that has its notes now.',
      'CONFLICT',
    );
  if (change.state !== undefined && !EXPERT_STATES.includes(change.state))
    throw new UserError('Say used, proposed or aside.', undefined, 'BAD_REQUEST');
  const name =
    change.name === undefined
      ? undefined
      : change.name === null
        ? null
        : redact(change.name).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name === '') throw new UserError('Give the expert a name.', undefined, 'BAD_REQUEST');
  if (name) {
    const slug = baseSlug(name, id);
    const clash = allExperts(db).find(
      (e) => e.id !== id && e.scope === before.scope && e.slug === slug,
    );
    if (clash)
      throw new UserError(
        `Another expert of this project is called @${clash.slug}.`,
        'Pick another name.',
        'CONFLICT',
      );
  }
  const summary =
    change.summary === undefined
      ? undefined
      : change.summary === null
        ? null
        : redact(change.summary).replace(/\s+/g, ' ').trim().slice(0, 600) || null;
  const sets: string[] = ['updated = ?'];
  const values: (string | number | null)[] = [now];
  if (change.state !== undefined) {
    sets.push('state = ?', 'decided = ?', 'reason = NULL');
    values.push(change.state, change.state === 'proposed' ? null : now);
    // Its `@name` stays when the topic maker renames the topic.
    if (change.state === 'used' && name === undefined && !before.changed.name) {
      sets.push('name = ?');
      values.push(before.name);
    }
  }
  if (name !== undefined) {
    sets.push('name = ?');
    values.push(name);
  }
  if (summary !== undefined) {
    sets.push('summary = ?');
    values.push(summary);
  }
  // A decision is made on what the list showed: its notes count as seen.
  if (change.seen || (change.state !== undefined && change.state !== before.state)) {
    sets.push('seen = ?');
    values.push(before.notes);
  }
  db.prepare(`UPDATE experts SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  return expertById(db, id);
}

/** Keeps that an expert came along in a session; each way counts once a session. */
export function recordExpertUse(
  db: Db,
  expert: number,
  session: string,
  how: ExpertUse,
  now = Date.now(),
) {
  // After a compaction or /clear it counts from then: what came before is no longer in the agent's context.
  db.prepare(
    `INSERT INTO expert_uses(expert, session, how, at) VALUES (?, ?, ?, ?)
     ON CONFLICT(expert, session, how) DO UPDATE SET at = excluded.at`,
  ).run(expert, session, how, now);
}
/** How each expert came along in a session since a time: `start`, `name` or `tool`, by expert. */
export function expertUsesIn(db: Db, session: string, since = 0): Map<number, Set<ExpertUse>> {
  const out = new Map<number, Set<ExpertUse>>();
  for (const row of db
    .prepare('SELECT expert, how FROM expert_uses WHERE session = ? AND at >= ?')
    .all(session, since) as Row[]) {
    const set = out.get(Number(row.expert)) ?? new Set<ExpertUse>();
    set.add(row.how as ExpertUse);
    out.set(Number(row.expert), set);
  }
  return out;
}
/** How often each expert came along, in how many sessions. */
export function expertUseCounts(db: Db): Map<number, number> {
  return new Map(
    (
      db
        .prepare('SELECT expert, count(DISTINCT session) AS n FROM expert_uses GROUP BY expert')
        .all() as Row[]
    ).map((r) => [Number(r.expert), Number(r.n)]),
  );
}
