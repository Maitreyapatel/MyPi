import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  getMeta,
  isTemporary,
  projectSuggestions,
  UserError,
  type Cited,
  type MemoryMap,
  type ProjectHub,
  type ScopeView,
  type TopicView,
} from '@mypi/shared';
import { newBatch, type Db, type Row } from './db.js';
import { pinNames } from './experts.js';
import { readOf, recordOf, sumOf, SUMMARY_LOCK } from './topic-read.js';
import { toEpisode } from './search.js';
import { toItem, type Items } from './items.js';
import { withRuleUse } from './note-use.js';
import {
  labelItems,
  projectLabelMap,
  resolveProject,
  separatedPairs,
  toProjectRow,
} from './projects.js';

const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v ? (JSON.parse(String(v)) as T) : fallback;
  } catch {
    return fallback;
  }
};
const statusIn = `status IN ('active','pinned')`;
function topicViews(db: Db, scope: string): TopicView[] {
  return (
    db
      .prepare(
        `SELECT t.*, (SELECT count(*) FROM items i WHERE i.topic = t.id AND i.${statusIn}) AS n
         FROM topics t WHERE t.scope = ? AND t.archived IS NULL ORDER BY t.position, t.id`,
      )
      .all(scope) as Row[]
  ).map((r) => ({
    id: Number(r.id),
    scope,
    name: String(r.name),
    summary: String(r.summary),
    count: Number(r.n),
    locked: Boolean(r.locked),
  }));
}
function scopeView(db: Db, scope: string, labels: Map<string, string>): ScopeView {
  const project =
    scope === 'profile'
      ? undefined
      : (db.prepare('SELECT * FROM projects WHERE id = ?').get(scope) as Row | undefined);
  const curation = db.prepare('SELECT * FROM curation WHERE scope = ?').get(scope) as
    | Row
    | undefined;
  const notes = Number(
    (
      (scope === 'profile'
        ? db.prepare(`SELECT count(*) AS n FROM items WHERE ${statusIn} AND kind = 'profile'`).get()
        : db
            .prepare(`SELECT count(*) AS n FROM items WHERE ${statusIn} AND project = ?`)
            .get(scope)) as Row
    ).n,
  );
  const runs =
    scope === 'profile'
      ? 0
      : Number(
          (
            db
              .prepare(`SELECT count(*) AS n FROM tasks WHERE project = ? AND kind != 'draft'`)
              .get(scope) as Row
          ).n,
        );
  return {
    scope,
    name: scope === 'profile' ? 'About you' : (labels.get(scope) ?? String(project?.name ?? scope)),
    root: (project?.root as string | null | undefined) ?? null,
    remote: (project?.remote as string | null | undefined) ?? null,
    missing: !!project?.root && !existsSync(String(project.root)),
    lastSeen: project?.last_seen == null ? null : Number(project.last_seen),
    notes,
    summary: json<Cited[]>(curation?.summary, []),
    topics: topicViews(db, scope),
    curatedAt: curation?.curated_at == null ? null : Number(curation.curated_at),
    runs,
  };
}
/**
 * The browsable map: your profile, then projects with notes by last activity. Projects in temporary
 * folders (unless the memory is there too) or with only research runs are listed apart.
 */
export function memoryMap(db: Db, vault?: string): MemoryMap {
  const labels = projectLabelMap(db);
  const synced = new Map(
    (db.prepare('SELECT project, personal FROM team_projects').all() as Row[]).map((r) => [
      String(r.project),
      !Number(r.personal),
    ]),
  );
  const rows = db
    .prepare(
      `SELECT p.*, (SELECT count(*) FROM items i WHERE i.project = p.id AND i.${statusIn}) AS notes,
         (SELECT count(*) FROM tasks t WHERE t.project = p.id AND t.kind != 'draft') AS runs
       FROM projects p WHERE p.merged_into IS NULL ORDER BY p.last_seen DESC`,
    )
    .all() as Row[];
  const map: MemoryMap = {
    profile: scopeView(db, 'profile', labels),
    projects: [],
    hidden: [],
    suggestions: [],
  };
  const candidates = [];
  for (const r of rows) {
    if (!Number(r.notes) && !Number(r.runs)) continue;
    const view = scopeView(db, String(r.id), labels);
    const shown = !!Number(r.notes) && !(vault !== undefined && isTemporary(view.root, vault));
    (shown ? map.projects : map.hidden).push(view);
    if (shown)
      candidates.push({
        ...toProjectRow(r),
        notes: view.notes,
        lastSeen: Number(r.last_seen),
        missing: view.missing,
        team: synced.get(view.scope) === true,
        synced: synced.has(view.scope),
      });
  }
  // A server that merges projects (0.25) turns a blocked pair into one merged there too.
  const canMerge = (getMeta<string[]>(db, 'team.features') ?? []).includes('merge');
  map.suggestions = projectSuggestions(candidates, separatedPairs(db), homedir()).map((s) =>
    s.blocked && canMerge ? { from: s.from, into: s.into, why: s.why, synced: true } : s,
  );
  return map;
}
/** One project (or the profile): summary, notes grouped by topic, sessions, research and findings. */
export function projectHub(db: Db, requested: string): ProjectHub {
  // An old id (from before a merge) opens the project its notes moved into.
  const scope = requested === 'profile' ? requested : resolveProject(db, requested);
  if (scope !== 'profile' && !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(scope))
    throw new UserError(`No project ${scope}.`, undefined, 'NOT_FOUND');
  const view = scopeView(db, scope, projectLabelMap(db));
  // A teammate's note names its author (the Knowledge tab filters by whose a note is, 0.30).
  const select = `SELECT i.*, u.name AS author_name FROM items i
    LEFT JOIN team_users u ON u.id = i.author WHERE i.${statusIn}`;
  const order = `ORDER BY i.status = 'pinned' DESC, i.updated DESC`;
  // A team rule comes with its three numbers (0.34).
  const items = withRuleUse(
    db,
    labelItems(
      db,
      (
        (scope === 'profile'
          ? db.prepare(`${select} AND i.kind = 'profile' ${order}`).all()
          : db.prepare(`${select} AND i.project = ? ${order}`).all(scope)) as Row[]
      ).map(toItem),
    ),
  );
  const groups = view.topics.map((topic) => ({
    topic,
    notes: items.filter((i) => i.topic === topic.id),
  }));
  const known = new Set(view.topics.map((t) => t.id));
  const unsorted = items.filter((i) => i.topic == null || !known.has(i.topic));
  if (unsorted.length) groups.push({ topic: null as unknown as TopicView, notes: unsorted });
  const episodes =
    scope === 'profile'
      ? []
      : (
          db
            .prepare(
              'SELECT * FROM episodes WHERE project = ? ORDER BY coalesce(ended, started, id) DESC LIMIT 12',
            )
            .all(scope) as Row[]
        ).map(toEpisode);
  const research =
    scope === 'profile'
      ? []
      : (
          db
            .prepare(
              `SELECT id, name, kind, state, spec, baseline, best, created FROM tasks WHERE project = ? AND kind != 'draft' ORDER BY created DESC LIMIT 20`,
            )
            .all(scope) as Row[]
        ).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          kind: String(r.kind),
          state: String(r.state),
          metricName: json<{ metric?: { name?: string } }>(r.spec, {}).metric?.name ?? null,
          baseline: r.baseline == null ? null : Number(r.baseline),
          best: r.best == null ? null : Number(r.best),
          created: Number(r.created),
        }));
  const findings = research.length
    ? (
        db
          .prepare(
            `SELECT task, text, sources FROM findings WHERE status = 'active' AND task IN (${research.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 12`,
          )
          .all(...research.map((r) => r.id)) as Row[]
      ).map((r) => ({
        task: String(r.task),
        text: String(r.text),
        sources: json<string[]>(r.sources, []),
      }))
    : [];
  // Where it syncs (0.29): the project's page links to its page on the server.
  const synced =
    scope === 'profile'
      ? undefined
      : (db
          .prepare('SELECT id, personal, workspace FROM team_projects WHERE project = ?')
          .get(scope) as Row | undefined);
  return {
    ...view,
    groups: groups.map((g) => ({ topic: g.topic ?? null, notes: g.notes })),
    episodes,
    research,
    findings,
    ...(synced
      ? {
          sync: {
            id: String(synced.id),
            personal: !!Number(synced.personal),
            workspace: (synced.workspace as string | null) ?? null,
          },
        }
      : {}),
  };
}
/** The owner renames or rewrites a topic; it is then locked against automatic renames. */
export function editTopic(db: Db, id: number, patch: { name?: string; summary?: string }) {
  const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(id) as Row | undefined;
  if (!row) throw new UserError(`No topic ${id}.`, undefined, 'NOT_FOUND');
  // An expert that agents may already call by its topic's name keeps it: a rename does not move its `@name`.
  pinNames(db, String(row.scope));
  const name = patch.name?.trim().slice(0, 80) || String(row.name);
  const summary = patch.summary !== undefined ? patch.summary.slice(0, 600) : String(row.summary);
  // The person's own words come from no note. A rename keeps what the summary was written from; new words for the summary
  // keep it too while the name is the model's, which came from the same notes.
  const before = readOf(row);
  const read =
    summary === String(row.summary)
      ? JSON.stringify({ ...before, sum: sumOf(summary) })
      : name !== String(row.name)
        ? recordOf(summary, [])
        : recordOf(summary, [], [before]);
  // A name the person wrote is locked as theirs (1, as older releases lock it too); new summary words alone lock it as
  // SUMMARY_LOCK, which keeps the model's name.
  db.prepare(
    `UPDATE topics SET name = ?, summary = ?, read = ?, updated = ?,
       locked = CASE WHEN ? THEN 1 WHEN locked = 0 THEN ${SUMMARY_LOCK} ELSE locked END WHERE id = ?`,
  ).run(name, summary, read, Date.now(), name !== String(row.name) ? 1 : 0, id);
  // An expert that waited for a name agents may read takes the one its person gave the topic.
  pinNames(db, String(row.scope));
}
/** The owner moves a note to a topic of its project (or to Unsorted with null); curation keeps it there. */
export function moveNote(
  db: Db,
  items: Items,
  note: number,
  topic: number | null,
  batch = newBatch('move'),
) {
  const item = items.require(note);
  const row =
    topic === null
      ? null
      : (db.prepare('SELECT scope FROM topics WHERE id = ? AND archived IS NULL').get(topic) as
          | Row
          | undefined);
  if (topic !== null && !row) throw new UserError(`No topic ${topic}.`, undefined, 'NOT_FOUND');
  if (row && String(row.scope) !== (item.project ?? 'profile'))
    throw new UserError(
      `Topic ${topic} belongs to another project.`,
      'Pick a topic of this project.',
    );
  items.setTopics([{ id: note, topic, by: 'user' }], batch, 'moved by you');
}
