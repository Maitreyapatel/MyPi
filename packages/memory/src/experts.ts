import {
  changeReceived,
  chosenOfRow,
  EXPERT_NOTES_SENT,
  projectOfKey,
  proposedElsewhere,
  receivedExperts,
  receivedNotes,
  uidSlug,
  type ExpertChosen,
  type ExpertRecordData,
} from './expert-records.js';
import { keptMemo, namedFromKept } from './kept.js';
import { resolveProject } from './projects.js';
import { noteWords, ownName, projectsOf, readable, readOf } from './topic-read.js';
import {
  EXPERT_STATES,
  findSecret,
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
 * What agents may read of an expert: the person's own words, or the topic's summary while every note it was written from may
 * be read (topic-read.ts). Of that, a sentence that cites a note which is not the expert's goes. Secrets are taken out.
 */
function agentSummary(
  db: Db,
  row: Row,
  topic: Row | undefined,
  scope: string,
  mine: Set<string>,
): { text: string; from: number[] } {
  const none = { text: '', from: [] };
  if (row.summary != null) return { text: plainSummary(redact(String(row.summary))), from: [] };
  if (!topic || topic.archived != null) return none;
  const read = readOf(topic);
  if (!readable(db, read, mine)) return none;
  const known = new Set(
    (db.prepare(`SELECT id FROM items WHERE ${NOTES}`).all(scope, Number(topic.id)) as Row[]).map(
      (r) => Number(r.id),
    ),
  );
  const kept = String(topic.summary ?? '')
    .split(SENTENCE)
    .filter((sentence) =>
      [...sentence.matchAll(/\[m:(\d+)\]/g)].every((m) => known.has(Number(m[1]))),
    );
  const cited = kept.flatMap((t) => [...t.matchAll(/\[m:(\d+)\]/g)].map((m) => Number(m[1])));
  return {
    text: plainSummary(redact(kept.join(' '))),
    from: [...new Set([...read.ids, ...cited])].sort((a, b) => a - b),
  };
}
const RANK = { used: 0, proposed: 1, aside: 2 } as const;
/** Its own `@name`, or `expert-ID` for a name of no letters or digits. */
/** Its `@name` from its name; for a name without letters, one from its record, the same on all your computers once it has one. */
const baseSlug = (name: string, id: number, uid?: unknown) =>
  slugOf(name) || (uid ? uidSlug(uid) : `expert-${id}`);
/** A twin's `@name`: short enough that a prompt can still call it (60 characters). */
const twin = (base: string, n: number) =>
  `${base.slice(0, 60 - String(n).length - 1).replace(/-+$/, '')}-${n}`;
/** Why MyPi set an expert aside, or asks for a look, with the `@name` the other one has now. */
function reasonOf(
  reason: unknown,
  slugOf: (id: number, live: boolean) => string | undefined,
): string | null {
  if (reason == null) return null;
  const [kind, id] = String(reason).split(':');
  // Notes went to one that still has its topic; they came from one set aside, which stays listed without it.
  const other = slugOf(Number(id), kind === 'went');
  const who = other ? `@${other}` : 'another expert';
  if (kind === 'went')
    return other ? `Its notes went to ${who}.` : 'Its notes went to a topic that is gone now.';
  if (kind === 'took')
    return `It now has the notes of ${who}, which you set aside. Look again before it comes along.`;
  return String(reason);
}
/** A claim on an `@name` in a project, by an expert made here or one from another of your computers. */
interface Claim {
  id: number;
  scope: string;
  pinned: string | null;
  base: string;
  rank: number;
  since: number;
  /** It is on this computer only: kept here, or it never went. */
  only: boolean;
  /** Its record's uid: the same on every computer. One that never went sorts after. */
  order: string;
}
/**
 * Who has which `@name`. One in use keeps the `@name` it had when it was taken into use, or that its person gave it; the one in
 * use longest first. Of the others, one on all your computers comes before one on this computer only, then by its record's
 * uid. Only what the record says counts, so every computer of yours gives the same `@name` to the same expert (0.39).
 */
function planSlugs(claims: Claim[]): Map<number, string> {
  const taken = new Map<string, Set<string>>();
  const slugs = new Map<number, string>();
  for (const c of [...claims].sort(
    (a, b) =>
      Number(!a.pinned) - Number(!b.pinned) ||
      (a.pinned ? 0 : Number(a.only) - Number(b.only)) ||
      a.rank - b.rank ||
      a.since - b.since ||
      (a.order < b.order ? -1 : a.order > b.order ? 1 : 0),
  )) {
    const mine = taken.get(c.scope) ?? new Set<string>();
    taken.set(c.scope, mine);
    let slug = c.pinned ?? c.base;
    for (let n = 2; mine.has(slug); n++) slug = twin(c.base, n);
    mine.add(slug);
    slugs.set(c.id, slug);
  }
  return slugs;
}
/** The claims of those from your other computers, of one project here or of all: by id below zero. */
function receivedClaims(db: Db, only?: string): Claim[] {
  const wanted = only === undefined ? null : projectsOf(db, resolveProject(db, only));
  return (
    db.prepare('SELECT id, uid, data FROM expert_records WHERE deleted = 0').all() as Row[]
  ).flatMap((row) => {
    const data = JSON.parse(String(row.data)) as ExpertRecordData;
    const scope = projectOfKey(db, data.scope);
    if (wanted && (!scope || !wanted.has(scope))) return [];
    const name = data.name ?? data.topicName ?? 'An expert';
    const used = data.state === 'used';
    return [
      {
        id: -Number(row.id),
        scope: scope ?? data.scope,
        pinned: used && data.slug ? data.slug : null,
        base: baseSlug(name, Number(row.id), row.uid),
        rank: RANK[data.state] ?? 1,
        since: used ? Number(data.decided ?? 0) : 0,
        only: false,
        order: String(row.uid),
      },
    ];
  });
}
/**
 * Every expert, with its project read from its topic: projects that merge take their topics, and the topics their experts.
 * Two experts of a project never share an `@name`, also with those of your other computers (`planSlugs`).
 */
/** Whether a note's words hold a secret, kept for each note until its words change: each sync asks again. */
const secrets = new WeakMap<Db, Map<number, [string, boolean]>>();
function hasSecret(db: Db, id: number, text: string): boolean {
  const seen = secrets.get(db) ?? new Map<number, [string, boolean]>();
  secrets.set(db, seen);
  const known = seen.get(id);
  if (known && known[0] === text) return known[1];
  const found = !!findSecret(text);
  seen.set(id, [text, found]);
  return found;
}
function allExperts(db: Db, only?: string): Expert[] {
  return placedExperts(db, only).experts;
}
function placedExperts(db: Db, only?: string): { experts: Expert[]; slugs: Map<number, string> } {
  const rows = (
    only === undefined
      ? db.prepare('SELECT * FROM experts ORDER BY id').all()
      : db
          .prepare(
            `SELECT e.* FROM experts e LEFT JOIN topics t ON t.id = e.topic
             WHERE coalesce(t.scope, e.scope) IN (SELECT value FROM json_each(?)) ORDER BY e.id`,
          )
          .all(JSON.stringify([...projectsOf(db, only)]))
  ) as Row[];
  const placed = rows.map((row) => {
    const topic =
      Number(row.topic) > 0
        ? (db.prepare('SELECT * FROM topics WHERE id = ?').get(Number(row.topic)) as
            | Row
            | undefined)
        : undefined;
    const scope = topic ? String(topic.scope) : resolveProject(db, String(row.scope));
    const name = (row.name as string | null) ?? String(topic?.name ?? 'An expert');
    return { row, topic, scope, name };
  });
  // A name that agents and the person use never moves to another expert. A proposal whose topic is gone claims none: it is
  // listed nowhere.
  // Those of yours that your other computers have: a record on the server, as this computer last heard of it.
  const went = new Map(
    (
      db
        .prepare(
          "SELECT uid FROM team_records WHERE kind = 'expert' AND deleted = 0 AND version > 0",
        )
        .all() as Row[]
    ).map((r) => [String(r.uid), true]),
  );
  const lostProposal = (p: (typeof placed)[number]) =>
    Number(p.row.topic) > 0
      ? p.row.state === 'proposed' && (!p.topic || p.topic.archived != null)
      : p.row.reason == null;
  const slugs = planSlugs([
    ...placed
      .filter((p) => !lostProposal(p))
      .map((p) => ({
        id: Number(p.row.id),
        scope: p.scope,
        pinned: p.row.state === 'used' && p.row.slug ? String(p.row.slug) : null,
        base: baseSlug(p.name, Number(p.row.id), p.row.uid),
        rank: RANK[p.row.state as ExpertState],
        since: p.row.state === 'used' ? Number(p.row.decided ?? p.row.created) : 0,
        only: p.row.uid == null || !went.get(String(p.row.uid)),
        order: p.row.uid == null ? `~${String(p.row.id).padStart(12, '0')}` : String(p.row.uid),
      })),
    ...receivedClaims(db, only),
  ]);
  for (const p of placed.filter(lostProposal))
    slugs.set(Number(p.row.id), baseSlug(p.name, Number(p.row.id), p.row.uid));
  // A reason names only an expert of the same project, not itself; notes went only to one that still has its topic.
  const gone = new Set(
    placed
      .filter((p) => Number(p.row.topic) <= 0 || !p.topic || p.topic.archived != null)
      .map((p) => Number(p.row.id)),
  );
  const scopes = new Map(placed.map((p) => [Number(p.row.id), p.scope]));
  const projects = new Map<string, Set<string>>();
  // A current note that keeps its expert here: kept to this computer, held back for a secret, or with a secret in its words
  // that no server has tried yet (a team's note waits 10 minutes before it goes). One corrected or forgotten counts no more:
  // no summary read from it goes (`readable`), and names have their own rule (`namedFromKept`).
  const stays = (n: Row) => {
    if (n.status !== 'active' && n.status !== 'pinned') return false;
    if ((n.share === 'private' && n.private_to == null) || n.share === 'blocked') return true;
    if (n.share === 'shared') return false;
    return hasSecret(db, Number(n.id), String(n.text));
  };
  // The name of its topic as its record sends it, also once the topic is gone or merged.
  const topicNameOf = (row: Row) =>
    (db.prepare('SELECT name FROM topics WHERE id = ?').get(Number(row.topic)) as Row | undefined)
      ?.name;
  // Whether the project has a note kept to this computer at all: only then can a name have its words.
  const kept = new Map<string, boolean>();
  const names = keptMemo();
  const keptInProject = (scope: string) => {
    if (!kept.has(scope))
      kept.set(
        scope,
        !!db
          .prepare(
            `SELECT 1 FROM items WHERE ((share = 'private' AND private_to IS NULL) OR share = 'blocked') AND author IS NULL
               AND project IN (SELECT value FROM json_each(?)) LIMIT 1`,
          )
          .get(JSON.stringify([...mineOf(scope)])),
      );
    return kept.get(scope)!;
  };
  const mineOf = (scope: string) => {
    if (!projects.has(scope)) projects.set(scope, projectsOf(db, scope));
    return projects.get(scope)!;
  };
  const experts = placed.map(({ row, topic, scope, name }): Expert => {
    const size =
      Number(row.topic) > 0
        ? sized(db, scope, Number(row.topic))
        : { notes: 0, sessions: 0, first: null, last: null };
    const summary = agentSummary(db, row, topic, scope, mineOf(scope));
    const unnamed =
      ((row.state === 'used' && !row.slug) || row.state === 'proposed') &&
      !(topic && nameReadable(db, topic, mineOf(scope)));
    // It rests on a note kept to this computer, or held back for a secret: it stays here (0.39, T70). So does one whose topic's name, own name or
    // `@name` has words of a note kept here in its project: a yes copies the topic's name of that day into both.
    const named = (text: unknown) =>
      typeof text === 'string' &&
      !!text &&
      namedFromKept(db, scope, Number(row.topic), text, names);
    const slugWords =
      row.slug == null ? null : String(row.slug).replace(/-\d+$/, '').replace(/-/g, ' ');
    const here =
      (Number(row.topic) > 0 &&
        (
          db
            .prepare(
              `SELECT id, share, private_to, status, text FROM items
               WHERE (topic = ? AND project IN (SELECT value FROM json_each(?))) OR id IN (SELECT value FROM json_each(?))`,
            )
            .all(
              Number(row.topic),
              JSON.stringify([...mineOf(scope)]),
              JSON.stringify(readOf(topic ?? {}).ids),
            ) as Row[]
        ).some(stays)) ||
      // Also one whose topic merged into another: its row keeps the old topic's name.
      (keptInProject(scope) && [topicNameOf(row), row.name, slugWords].some(named));
    return {
      id: Number(row.id),
      scope,
      topic: Number(row.topic),
      name,
      slug: slugs.get(Number(row.id))!,
      summary: summary.text,
      from: summary.from,
      state: row.state as ExpertState,
      reason: reasonOf(row.reason, (other, live) =>
        (live && gone.has(other)) || other === Number(row.id) || scopes.get(other) !== scope
          ? undefined
          : slugs.get(other),
      ),
      ...size,
      // New only after a first look: a proposal nobody opened has nothing "since you looked".
      fresh: Number(row.seen) > 0 ? Math.max(0, size.notes - Number(row.seen)) : 0,
      changed: { name: row.name != null, summary: row.summary != null },
      // Its topic is gone, or its notes went to another expert.
      lost: !topic || topic.archived != null,
      ...(unnamed ? { unnamed: true as const } : {}),
      ...(here ? { here: true as const } : {}),
      created: Number(row.created),
      decided: row.decided == null ? null : Number(row.decided),
    };
  });
  return { experts, slugs };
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
  // One that has no topic any more goes with its project, too.
  for (const row of db.prepare('SELECT id, scope FROM experts WHERE topic <= 0').all() as Row[]) {
    const scope = resolveProject(db, String(row.scope));
    if (scope !== String(row.scope))
      db.prepare('UPDATE experts SET scope = ?, updated = ? WHERE id = ?').run(
        scope,
        now,
        Number(row.id),
      );
  }
  const moved = db
    .prepare(
      `SELECT e.id, e.topic, e.state, e.reason, e.created, e.name, t.name AS topic_name FROM experts e
       JOIN topics t ON t.id = e.topic WHERE t.archived IS NOT NULL AND t.merged_into IS NOT NULL`,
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
      .prepare(
        `SELECT e.id, e.topic, e.state, e.reason, e.created, e.name, t.name AS topic_name FROM experts e
         JOIN topics t ON t.id = e.topic WHERE e.topic = ?`,
      )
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
    // The one that goes keeps its name, and a topic of its own that no longer counts, so it never follows again. Its reason
    // names the other by id, so that it shows the `@name` that one has now.
    db.prepare(
      `UPDATE experts SET state = 'aside', reason = ?, name = coalesce(name, ?), topic = ?, updated = ? WHERE id = ?`,
    ).run(
      `went:${Number(stays.id)}`,
      String(goes.topic_name ?? 'An expert'),
      -Number(goes.id),
      now,
      Number(goes.id),
    );
    // Notes its person set aside come along only after a new yes: the one that has them now waits for a look.
    if (goes.state === 'aside' && goes.reason == null)
      db.prepare(
        `UPDATE experts SET state = 'proposed', decided = NULL, reason = ?, updated = ? WHERE id = ?`,
      ).run(`took:${Number(goes.id)}`, now, Number(stays.id));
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
    // Another of your computers proposed it already (0.39, T71): half its notes are that one's.
    const uids = (
      db
        .prepare(`SELECT uid FROM items WHERE ${NOTES} AND uid IS NOT NULL`)
        .all(String(t.scope), Number(t.id)) as Row[]
    ).map((r) => String(r.uid));
    if (proposedElsewhere(db, uids)) continue;
    db.prepare(
      `INSERT INTO experts(scope, topic, state, created, updated) VALUES (?, ?, 'proposed', ?, ?)`,
    ).run(String(t.scope), Number(t.id), now, now);
    added++;
  }
  return added;
}

/**
 * The experts of one project, or of all: the used first, then the proposals by size, then those set aside. A proposal whose
 * topic is gone leaves. One in use or set aside stays, for its person to look at; one MyPi set aside stays with its reason.
 */
export function listExperts(db: Db, scope?: string): Expert[] {
  const placed = placedExperts(db, scope);
  const here = placed.experts.filter((e) =>
    e.topic > 0 ? e.state !== 'proposed' || !e.lost : e.reason !== null,
  );
  // Those of your other computers (0.39), with the `@name` every computer of yours gives them.
  const received = receivedExperts(db, scope).map((e) => {
    const slug = placed.slugs.get(e.id) ?? e.slug;
    return slug === e.slug ? e : { ...e, slug };
  });
  return [...here, ...received].sort(
    (a, b) => RANK[a.state] - RANK[b.state] || b.notes - a.notes || a.id - b.id,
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
  if (id < 0) {
    const e = listExperts(db).find((x) => x.id === id);
    if (!e) throw new UserError(`No expert ${id}.`, 'List them with `mypi experts`.', 'NOT_FOUND');
    return e;
  }
  const row = db
    .prepare(
      'SELECT coalesce(t.scope, e.scope) AS scope FROM experts e LEFT JOIN topics t ON t.id = e.topic WHERE e.id = ?',
    )
    .get(id) as Row | undefined;
  const e = row && allExperts(db, String(row.scope)).find((x) => x.id === id);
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
  if (expert.received) return receivedNotes(db, expert);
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
/** Whether agents may read a topic's name: its person wrote it, or it came with a summary they may read. */
const nameReadable = (db: Db, topic: Row, mine: Set<string>): boolean =>
  ownName(topic.locked) || readable(db, readOf(topic), mine);

/**
 * An expert in use that waits for a name agents may read takes its topic's, once they may read that (0.38): when MyPi has
 * written the topic again, or its person named the topic.
 */
export function pinNames(db: Db, scope: string): void {
  // Cheap when every expert in use has its name: agents' paths call this before each look.
  if (!db.prepare(`SELECT 1 FROM experts WHERE state = 'used' AND slug IS NULL LIMIT 1`).get())
    return;
  for (const e of allExperts(db, scope))
    if (e.state === 'used' && !e.lost && !e.unnamed && !e.changed.name)
      db.prepare('UPDATE experts SET name = ?, slug = ? WHERE id = ? AND slug IS NULL').run(
        e.name,
        e.slug,
        e.id,
      );
}

/** The person decides about an expert. A used expert keeps its name, so that `@name` keeps working. */
export function changeExpert(db: Db, id: number, change: ExpertChange, now = Date.now()): Expert {
  const before = expertById(db, id);
  if (before.received) {
    if (change.state !== undefined && !EXPERT_STATES.includes(change.state))
      throw new UserError('Say used, proposed or aside.', undefined, 'BAD_REQUEST');
    changeReceived(db, before, change, listExperts(db, before.scope), now);
    return expertById(db, id);
  }
  const deciding =
    change.state !== undefined || change.name !== undefined || change.summary !== undefined;
  // Its record's uid, for an `@name` of a name without letters (`baseSlug`).
  const uidOf = () =>
    (db.prepare('SELECT uid FROM experts WHERE id = ?').get(id) as Row | undefined)?.uid;
  if (before.lost && change.state === 'proposed' && before.state !== 'proposed')
    throw new UserError(
      'Its topic is gone from Knowledge, so it cannot wait as a proposal.',
      'Set it aside.',
      'CONFLICT',
    );
  if ((before.topic <= 0 && deciding) || (before.lost && change.state === 'used'))
    throw new UserError(
      before.reason ?? 'Its topic is gone from Knowledge.',
      'Use the expert that has its notes now.',
      'CONFLICT',
    );
  if (change.state !== undefined && !EXPERT_STATES.includes(change.state))
    throw new UserError('Say used, proposed or aside.', undefined, 'BAD_REQUEST');
  // Given back its topic's name, one in use keeps that name: a later rename of the topic does not move its `@name`.
  const inUse = (change.state ?? before.state) === 'used';
  const topicName = () =>
    String(
      (db.prepare('SELECT name FROM topics WHERE id = ?').get(before.topic) as Row | undefined)
        ?.name ?? before.name,
    );
  // Its topic's name, taken at the yes or given back, is kept only while agents may read it; else the expert waits for one.
  const topicRow =
    before.topic > 0
      ? (db.prepare('SELECT * FROM topics WHERE id = ?').get(before.topic) as Row | undefined)
      : undefined;
  const waits =
    inUse &&
    !(topicRow && nameReadable(db, topicRow, projectsOf(db, before.scope))) &&
    (change.name === null ||
      (change.name === undefined &&
        change.state === 'used' &&
        before.state !== 'used' &&
        !before.changed.name));
  const name =
    change.name === undefined
      ? undefined
      : change.name === null
        ? inUse && !waits
          ? topicName()
          : null
        : redact(change.name).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name === '') throw new UserError('Give the expert a name.', undefined, 'BAD_REQUEST');
  if (name) {
    const slug = baseSlug(name, id, uidOf());
    const clash = allExperts(db, before.scope).find(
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
  // A choice, also one that puts back what your other computers have: it counts from now (`choiceAt`).
  if (deciding) {
    sets.push('chose_at = ?');
    values.push(now);
  }
  // Said again, a state changes nothing: not when it was decided, and so not which twin keeps an `@name`.
  if (change.state !== undefined && change.state !== before.state) {
    sets.push('state = ?', 'decided = ?', 'reason = NULL', 'slug = ?');
    values.push(
      change.state,
      change.state === 'proposed' ? null : now,
      // Taken into use, it keeps the `@name` it has now.
      change.state === 'used' && !waits ? (name ? baseSlug(name, id, uidOf()) : before.slug) : null,
    );
    // Its name stays when the topic maker renames the topic.
    if (change.state === 'used' && name === undefined && !before.changed.name && !waits) {
      sets.push('name = ?');
      values.push(before.name);
    }
  } else if (change.state !== undefined && before.reason) {
    // Said again after MyPi asked for a look: the person looked.
    sets.push('reason = NULL');
  }
  if (name !== undefined) {
    sets.push('name = ?');
    values.push(name);
    if (inUse && change.state === undefined && (name || waits)) {
      sets.push('slug = ?');
      values.push(name ? baseSlug(name, id, uidOf()) : null);
    }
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

/**
 * What this computer says of an expert made here, for its record on your other computers (0.39): the topic's summary as
 * agents may read it now (not its person's own words, which are their choice), the uids of its notes, the notes the summary
 * was written from with a fingerprint of their words then (`read`), whether its topic is gone, and its person's choices.
 * Null when one of those notes has no uid yet: it goes once they all have. Past the protocol's 300 notes, the summary stays
 * here and its notes go in part.
 */
export function expertParts(
  db: Db,
  id: number,
  /** The expert as listed already, so that the project's experts are not placed again. */
  known?: Expert,
): {
  topicName: string | null;
  summary: string | null;
  notes: string[];
  read: string[];
  lost: boolean;
  named: boolean;
  chosen: ExpertChosen;
} | null {
  const row = db.prepare('SELECT * FROM experts WHERE id = ?').get(id) as Row | undefined;
  const e =
    row && (known?.id === id ? known : allExperts(db, String(row.scope)).find((x) => x.id === id));
  if (!row || !e) return null;
  const topic =
    e.topic > 0
      ? (db.prepare('SELECT * FROM topics WHERE id = ?').get(e.topic) as Row | undefined)
      : undefined;
  const written = agentSummary(
    db,
    { ...row, summary: null },
    topic,
    e.scope,
    projectsOf(db, e.scope),
  );
  const ids = new Set(written.from);
  if (e.topic > 0)
    for (const r of db
      .prepare(`SELECT id FROM items WHERE ${NOTES}`)
      .all(e.scope, e.topic) as Row[])
      ids.add(Number(r.id));
  const rows = new Map(
    (
      db
        .prepare('SELECT id, uid, text FROM items WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify([...ids])) as Row[]
    ).map((r) => [Number(r.id), r]),
  );
  if (rows.size !== ids.size || [...rows.values()].some((r) => !r.uid)) return null;
  const record = topic ? readOf(topic) : { ids: [], words: [] };
  const words = new Map(record.ids.map((n, i) => [n, record.words[i]!]));
  const read = written.from
    .map((n) => {
      const r = rows.get(n)!;
      return `${String(r.uid)}:${words.get(n) ?? noteWords(String(r.text))}`;
    })
    .sort();
  const many = read.length > EXPERT_NOTES_SENT;
  const first = new Set(written.from.map((n) => String(rows.get(n)!.uid)));
  const notes = [...rows.values()]
    .map((r) => String(r.uid))
    .sort((a, b) => Number(first.has(b)) - Number(first.has(a)) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, EXPERT_NOTES_SENT)
    .sort();
  const cut = (text: unknown, n: number) => (text == null ? null : String(text).slice(0, n));
  return {
    // For its person only: agents get a name only once its `@name` is kept (`slug`).
    topicName: cut(topic ? topic.name : row.name, 80),
    summary: many ? null : cut(written.text || null, 4000),
    notes,
    read: many ? [] : read,
    lost: e.lost,
    named: !!topic && nameReadable(db, topic, projectsOf(db, e.scope)),
    chosen: chosenOfRow(row),
  };
}
