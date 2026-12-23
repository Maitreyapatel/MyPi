// Your own project on a server with private workspaces (0.20, API 3): notes about you, notes you
// keep to your own computers, and your session summaries. It lives in your private workspace, the
// server never lets it move to a team, and older clients never receive it.
import {
  applyRemoteEpisode,
  keptOf,
  pendingEpisodes,
  resolveProject,
  setEpisodeShare,
  type Row,
} from '@mypi/memory';
import {
  findSecret,
  forTeam,
  keptUid,
  keyKind,
  localProjectId,
  unkeptUid,
  type ItemStatus,
  type ItemType,
  type MemoryItem,
  type TeamRecord,
} from '@mypi/shared';
import { sourceKind } from './guard.js';
import { learnedAt, remotePaths, samePaths } from './apply.js';
import type { TeamSync } from './sync.js';

/** Your `me:` project here, once the server made it. */
export const meRow = (sync: TeamSync) =>
  (sync.db.prepare("SELECT * FROM team_projects WHERE remote = 'me:'").get() as Row | undefined) ??
  null;
/** Notes about you and summaries go to your other computers (the server offers it, and you agreed). */
export function meOn(sync: TeamSync) {
  const setting = (sync.options.memory.settings() as { cloudSyncMe?: boolean }).cloudSyncMe;
  return setting !== false && sync.features.has('me') && !!meRow(sync);
}
/** The id a note has in your `me:` project: a note about you keeps its own, a kept note gets `.me`. */
export const meUid = (item: Pick<MemoryItem, 'kind' | 'uid'>) =>
  item.kind === 'profile' ? String(item.uid) : keptUid(String(item.uid));
/** How a project is known on the server ('' for notes about you). */
export function keyOf(sync: TeamSync, project: string | null): string {
  if (!project) return '';
  const team = sync.teamOf(project);
  if (team) return String(team.remote);
  const row = sync.db.prepare('SELECT key FROM projects WHERE id = ?').get(project) as
    | Row
    | undefined;
  return (row?.key as string | null | undefined) ?? '';
}
const nameOf = (sync: TeamSync, project: string | null) =>
  project
    ? (((
        sync.db
          .prepare('SELECT coalesce(label, name) AS name FROM projects WHERE id = ?')
          .get(project) as Row | undefined
      )?.name as string | undefined) ?? null)
    : null;
/**
 * The project a key stands for here, made when this computer has not seen it yet (no folder: a
 * plain folder asks before it links, see cloud.ts).
 */
export function projectFor(sync: TeamSync, key: string, name: string | null): string | null {
  if (!key) return null;
  const id = localProjectId(key);
  const now = Date.now();
  sync.db
    .prepare(
      `INSERT INTO projects(id, name, root, remote, key, created, last_seen) VALUES (?, ?, NULL, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET key = coalesce(projects.key, excluded.key)`,
    )
    .run(id, name || key, keyKind(key) === 'address' ? key : null, key, now, now);
  return resolveProject(sync.db, id);
}
/** Whether a note of yours belongs in your `me:` project. */
export function inMe(sync: TeamSync, item: MemoryItem) {
  if (item.author) return false;
  if (item.kind === 'profile') return item.share !== 'blocked' || !findSecret(item.text);
  if (item.kind !== 'project' || item.privateTo !== 'me') return false;
  // A kept note of a project only you see already travels with that project.
  const team = sync.teamOf(item.project);
  return !team?.personal;
}
/** Queue a note for your `me:` project (or its removal from there). */
export function queueMe(sync: TeamSync, item: MemoryItem, delay = 2000) {
  const me = meRow(sync);
  if (!me || !item.uid) return;
  sync.queue('note', meUid(item), String(me.id), delay);
}
/**
 * What your `me:` project should hold for a note: the fields to send, `blocked` (a secret), or
 * null (it does not belong there now).
 */
export function meData(
  sync: TeamSync,
  item: MemoryItem | undefined,
): Record<string, unknown> | 'blocked' | null {
  if (!item || !meOn(sync) || !inMe(sync, item)) return null;
  if (findSecret(item.text)) return 'blocked';
  const superseding = item.supersededBy
    ? (sync.db.prepare('SELECT kind, uid FROM items WHERE id = ?').get(item.supersededBy) as
        | Row
        | undefined)
    : undefined;
  return {
    text: forTeam(item.text),
    type: item.type,
    status: item.status,
    supersededBy: superseding?.uid
      ? meUid({ kind: superseding.kind as MemoryItem['kind'], uid: String(superseding.uid) })
      : null,
    source: sourceKind(item.source),
    learned: item.created,
    scope: item.kind === 'profile' ? '' : keyOf(sync, item.project),
    scopeName: item.kind === 'profile' ? null : nameOf(sync, item.project),
    // Where it applies (0.34), only where the server offers it.
    ...(sync.features.has('note-paths') ? { paths: item.paths?.length ? item.paths : null } : {}),
  };
}
/** Queue what has not reached your `me:` project yet: notes about you, kept notes. */
export function sweepMe(sync: TeamSync) {
  const me = meRow(sync);
  if (!me || !meOn(sync)) return 0;
  const rows = sync.db
    .prepare(
      `SELECT id FROM items WHERE author IS NULL AND uid IS NOT NULL AND status IN ('active','pinned')
       AND ((kind = 'profile' AND share IN ('local','pending')) OR (kind = 'project' AND private_to = 'me'))`,
    )
    .all() as Row[];
  let queued = 0;
  for (const row of rows) {
    const item = sync.items.get(Number(row.id));
    if (!item || !inMe(sync, item)) continue;
    const uid = meUid(item);
    const there = sync.db
      .prepare(
        "SELECT 1 FROM team_records WHERE kind = 'note' AND uid = ? AND deleted = 0 AND version > 0",
      )
      .get(uid);
    const waiting = sync.db
      .prepare("SELECT 1 FROM team_outbox WHERE kind = 'note' AND uid = ?")
      .get(uid);
    if (there || waiting) continue;
    if (item.kind === 'profile') sync.items.mark(item.id, 'pending');
    sync.queue('note', uid, String(me.id), 0);
    queued++;
  }
  return queued;
}
/** Hand your newest session summaries to the outbox (a scan, so nothing refused is lost). */
export function queueSummaries(sync: TeamSync, limit = 100) {
  const me = meRow(sync);
  if (!me || !meOn(sync)) return 0;
  let queued = 0;
  for (const episode of pendingEpisodes(sync.db, limit)) {
    const project = episode.project ? resolveProject(sync.db, episode.project) : null;
    // Summaries of projects that do not sync (temporary folders, switched off) stay here.
    if (project && !sync.teamOf(project)) continue;
    sync.put('summary', episode.uid, String(me.id), {
      goal: episode.goal,
      summary: episode.summary.slice(0, 4000),
      decisions: episode.decisions.slice(0, 40).map((d) => d.slice(0, 600)),
      openThreads: episode.openThreads.slice(0, 40).map((d) => d.slice(0, 600)),
      nextStep: episode.nextStep?.slice(0, 600) ?? null,
      started: episode.started,
      ended: episode.ended,
      session: episode.session.slice(0, 200),
      source: episode.source,
      scope: keyOf(sync, project),
      scopeName: nameOf(sync, project),
    });
    setEpisodeShare(sync.db, episode.uid, 'pending');
    queued++;
  }
  return queued;
}
/** A record of your `me:` project arrived (from your other computer); returns 1 when a note changed. */
export function applyMe(sync: TeamSync, r: TeamRecord, batch: string): number {
  if (r.kind === 'summary') {
    if (r.deleted) return (applyRemoteEpisode(sync.db, null, r.uid), 0);
    const scope = String(r.data.scope ?? '');
    applyRemoteEpisode(
      sync.db,
      {
        uid: r.uid,
        project: projectFor(sync, scope, (r.data.scopeName as string | null) ?? null),
        session: String(r.data.session ?? r.uid),
        source: (r.data.source as 'compaction') ?? 'extract',
        started: (r.data.started as number | null) ?? null,
        ended: (r.data.ended as number | null) ?? null,
        goal: (r.data.goal as string | null) ?? null,
        summary: String(r.data.summary ?? ''),
        decisions: Array.isArray(r.data.decisions) ? r.data.decisions.map(String) : [],
        openThreads: Array.isArray(r.data.openThreads) ? r.data.openThreads.map(String) : [],
        nextStep: (r.data.nextStep as string | null) ?? null,
      },
      r.uid,
    );
    return 0;
  }
  if (r.kind !== 'note') return 0;
  const waiting = sync.db
    .prepare("SELECT 1 FROM team_outbox WHERE kind = 'note' AND uid = ?")
    .get(r.uid);
  if (waiting) return 0; // your newer change here wins
  const uid = unkeptUid(r.uid);
  const local = sync.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
  if (r.deleted) {
    const item = local && sync.items.get(Number(local.id));
    // A kept note you shared, here or on another computer, leaves this project too: it is not gone.
    if (!item || (uid !== r.uid && keptOf(item) !== 'me')) return 0;
    // Forgotten on another computer: forgotten here too. (Turning sync off never deletes.)
    sync.items.applyRemote(uid, null, batch);
    return 1;
  }
  const scope = String(r.data.scope ?? '');
  const profile = !scope;
  const project = profile ? null : projectFor(sync, scope, (r.data.scopeName as string) ?? null);
  const superseding = r.data.supersededBy
    ? ((
        sync.db
          .prepare('SELECT id FROM items WHERE uid = ?')
          .get(unkeptUid(String(r.data.supersededBy))) as Row | undefined
      )?.id ?? null)
    : null;
  const note = {
    kind: profile ? ('profile' as const) : ('project' as const),
    project,
    kept: profile ? null : ('me' as const),
    text: String(r.data.text ?? ''),
    type: String(r.data.type ?? (profile ? 'preference' : 'fact')) as ItemType,
    status: String(r.data.status ?? 'active') as ItemStatus,
    supersededBy: superseding == null ? null : Number(superseding),
    held: false,
    author: null,
    created: learnedAt(r),
    ...remotePaths(r.data),
  };
  const here = local ? sync.items.get(Number(local.id)) : undefined;
  if (here) {
    // Kept on another computer: it is kept here too.
    if (!profile && keptOf(here) !== 'me') sync.items.keep(here.id, 'me', { by: 'sync' });
    if (forTeam(here.text) === note.text) note.text = here.text;
    if (
      here.text === note.text &&
      here.type === note.type &&
      here.status === note.status &&
      here.supersededBy === note.supersededBy &&
      here.kind === note.kind &&
      samePaths(here, note)
    ) {
      if (profile) sync.items.mark(here.id, 'shared');
      return 0;
    }
  }
  sync.items.applyRemote(uid, note, batch);
  return 1;
}
/** After a push: what the server said about your summaries. */
export function summaryPushed(sync: TeamSync, uid: string, ok: boolean, error?: string) {
  setEpisodeShare(sync.db, uid, ok ? 'shared' : 'blocked');
  if (!ok) sync.options.log(`team: session summary ${uid} not synced: ${error ?? 'refused'}`);
}
