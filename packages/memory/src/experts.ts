import {
  EXPERT_STATES,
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

/** Notes an expert knows: those of its topic that recall may show. */
const NOTES = `status IN ('active','pinned') AND held = 0 AND hidden = 0 AND topic = ?`;

function sized(db: Db, topic: number) {
  const row = db
    .prepare(
      `SELECT count(*) AS notes, count(DISTINCT CASE WHEN source LIKE 'session:%' THEN source END) AS sessions,
         min(created) AS first, max(created) AS last FROM items WHERE ${NOTES}`,
    )
    .get(topic) as Row;
  return {
    notes: Number(row.notes),
    sessions: Number(row.sessions),
    first: row.first == null ? null : Number(row.first),
    last: row.last == null ? null : Number(row.last),
  };
}
function toExpert(db: Db, row: Row): Expert {
  const topic = db.prepare('SELECT * FROM topics WHERE id = ?').get(Number(row.topic)) as
    | Row
    | undefined;
  const size = sized(db, Number(row.topic));
  const name = (row.name as string | null) ?? String(topic?.name ?? 'An expert');
  return {
    id: Number(row.id),
    scope: String(row.scope),
    topic: Number(row.topic),
    name,
    slug: slugOf(name),
    summary: plainSummary((row.summary as string | null) ?? String(topic?.summary ?? '')),
    state: row.state as ExpertState,
    reason: (row.reason as string | null) ?? null,
    ...size,
    fresh: Math.max(0, size.notes - Number(row.seen)),
    changed: { name: row.name != null, summary: row.summary != null },
    lost: !topic || topic.archived != null,
    created: Number(row.created),
    decided: row.decided == null ? null : Number(row.decided),
  };
}

/**
 * An expert follows its topic when the topic maker merges that into another. When the other already is an expert, the one
 * in use stays (the older, if both are), and the other is set aside, with the reason.
 */
export function followTopics(db: Db, now = Date.now()) {
  const moved = db
    .prepare(
      `SELECT e.id, e.topic, e.state, e.created FROM experts e JOIN topics t ON t.id = e.topic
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
    const live = db.prepare('SELECT archived FROM topics WHERE id = ?').get(topic) as
      | Row
      | undefined;
    if (!live || live.archived != null || topic === Number(row.topic)) continue;
    const there = db
      .prepare('SELECT id, state, created FROM experts WHERE topic = ?')
      .get(topic) as Row | undefined;
    if (!there) {
      db.prepare('UPDATE experts SET topic = ?, updated = ? WHERE id = ?').run(
        topic,
        now,
        Number(row.id),
      );
      continue;
    }
    const rank = (r: Row) =>
      [r.state === 'used' ? 0 : r.state === 'proposed' ? 1 : 2, Number(r.created)] as const;
    const [a, b] = [rank(row), rank(there)];
    const stays = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? row : there;
    const goes = stays === row ? there : row;
    if (goes.state !== 'aside')
      db.prepare(`UPDATE experts SET state = 'aside', reason = ?, updated = ? WHERE id = ?`).run(
        'Its notes now belong to another expert.',
        now,
        Number(goes.id),
      );
    if (stays === row) {
      // The one that went keeps a topic of its own that no longer counts, so that the stayer can take this one.
      db.prepare('UPDATE experts SET topic = ? WHERE id = ?').run(
        -Number(goes.id),
        Number(goes.id),
      );
      db.prepare('UPDATE experts SET topic = ?, updated = ? WHERE id = ?').run(
        topic,
        now,
        Number(row.id),
      );
    }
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
    const size = sized(db, Number(t.id));
    if (size.notes < READY_NOTES || size.sessions < READY_SESSIONS) continue;
    db.prepare(
      `INSERT INTO experts(scope, topic, state, created, updated) VALUES (?, ?, 'proposed', ?, ?)`,
    ).run(String(t.scope), Number(t.id), now, now);
    added++;
  }
  return added;
}

/** The experts of one project, or of all, the used first, then the proposals by size, then those set aside. */
export function listExperts(db: Db, scope?: string): Expert[] {
  const rows = (
    scope === undefined
      ? db.prepare('SELECT * FROM experts WHERE topic > 0').all()
      : db.prepare('SELECT * FROM experts WHERE topic > 0 AND scope = ?').all(scope)
  ) as Row[];
  const order = { used: 0, proposed: 1, aside: 2 } as const;
  return (
    rows
      .map((row) => toExpert(db, row))
      // A topic that went away takes its expert along, unless that is in use: then its person should look.
      .filter((e) => e.state === 'used' || !e.lost)
      .sort((a, b) => order[a.state] - order[b.state] || b.notes - a.notes || a.id - b.id)
  );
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
  const row = db.prepare('SELECT * FROM experts WHERE id = ?').get(id) as Row | undefined;
  if (!row) throw new UserError(`No expert ${id}.`, 'List them with `mypi experts`.', 'NOT_FOUND');
  return toExpert(db, row);
}
/** The expert of a project that `@name` names, also one that is not used. */
export function expertByName(db: Db, scope: string, name: string): Expert | null {
  const slug = slugOf(name.replace(/^@/, ''));
  return listExperts(db, scope).find((e) => e.slug === slug) ?? null;
}
/** What an expert knows: its notes, pinned first, then the newest. */
export function expertNotes(db: Db, expert: Expert): ExpertNote[] {
  if (expert.topic <= 0) return [];
  return (
    db
      .prepare(
        `SELECT * FROM items WHERE ${NOTES} ORDER BY status = 'pinned' DESC, updated DESC, id DESC`,
      )
      .all(expert.topic) as Row[]
  ).map((r) => ({
    id: Number(r.id),
    type: String(r.type),
    text: String(r.text),
    source: String(r.source),
    created: Number(r.created),
    updated: Number(r.updated),
    pinned: r.status === 'pinned',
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
  if (before.topic <= 0 || (before.lost && change.state === 'used'))
    throw new UserError(
      'Its notes now belong to another expert.',
      'Use that one instead.',
      'CONFLICT',
    );
  if (change.state !== undefined && !EXPERT_STATES.includes(change.state))
    throw new UserError('Say used, proposed or aside.', undefined, 'BAD_REQUEST');
  const name =
    change.name === undefined
      ? undefined
      : change.name === null
        ? null
        : change.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name === '') throw new UserError('Give the expert a name.', undefined, 'BAD_REQUEST');
  if (name) {
    const clash = listExperts(db, before.scope).find(
      (e) => e.id !== id && e.slug === slugOf(name) && e.state !== 'aside',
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
        : change.summary.replace(/\s+/g, ' ').trim().slice(0, 600) || null;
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
  if (change.seen) {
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
  db.prepare('INSERT OR IGNORE INTO expert_uses(expert, session, how, at) VALUES (?, ?, ?, ?)').run(
    expert,
    session,
    how,
    now,
  );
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
