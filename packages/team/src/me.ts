// Your own project on a server with private workspaces (0.20, API 3): notes about you, notes you
// keep to your own computers, and your session summaries. It lives in your private workspace, the
// server never lets it move to a team, and older clients never receive it.
import {
  applyExpertRecord,
  applyRemoteEpisode,
  keptOf,
  pendingEpisodes,
  resolveProject,
  type Row,
  sameProject,
  setEpisodeShare,
} from '@mypi/memory';
import {
  findSecret,
  forTeam,
  getMeta,
  keptUid,
  keyKind,
  localProjectId,
  setMeta,
  SWITCHED_OFF,
  unkeptUid,
  type ItemType,
  type MemoryItem,
  type PushResult,
  type TeamRecord,
} from '@mypi/shared';
import { sourceKind, toHerself } from './guard.js';
import {
  baseOf,
  isNews,
  isOld,
  keepHere,
  noteIn,
  openHere,
  takeChange,
  type Known,
} from './apply.js';
import { applyAgent } from './agent.js';
import { offHere, wasOff } from './switched-off.js';
import type { TeamSync } from './sync.js';

/** Your `me:` project here, once the server made it. */
export const meRow = (sync: TeamSync) =>
  (sync.db.prepare("SELECT * FROM team_projects WHERE remote = 'me:'").get() as Row | undefined) ??
  null;
/** A note in your `me:` project changed here while `cloud me off` (0.34.2). */
export const ME_UNSENT = 'team.me.unsent';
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
export function inMe(item: MemoryItem) {
  if (item.author) return false;
  const kept = keptOf(item);
  // "This computer only" holds for a note about you too.
  if (item.kind === 'profile')
    return kept !== 'here' && (item.share !== 'blocked' || !findSecret(item.text));
  // Also when only you see its project: that may go to a team, and this one does not.
  return kept === 'me';
}
/**
 * A note that is open again, and waits for you to share it (0.35.7): it stands in no project of a server. Your other
 * computers have it from its copy in `me:` alone, so that stays, and follows what you do with the note here. So do new
 * words of such a note.
 */
export const copied = (sync: TeamSync, item: MemoryItem, seen: readonly number[] = []): boolean =>
  !!item.uid &&
  !sync.noteStands(item.uid) &&
  !sync.waiting('note', item.uid) &&
  hasCopy(sync, item, seen);
/** An open note has a copy in `me:`, or came from one that has: also when it was corrected twice before that went. */
export function hasCopy(sync: TeamSync, item: MemoryItem, seen: readonly number[] = []): boolean {
  if (item.author || item.kind !== 'project' || keptOf(item) || !item.uid) return false;
  if (sync.noteStands(keptUid(item.uid))) return true;
  const before = sync.db
    .prepare('SELECT id FROM items WHERE superseded_by = ? AND author IS NULL ORDER BY id')
    .all(item.id) as Row[];
  return before
    .filter(({ id }) => !seen.includes(Number(id)))
    .some(({ id }) => copied(sync, sync.items.require(Number(id)), [...seen, item.id]));
}
/** Your open notes with a copy in `me:`. */
export const openCopies = (sync: TeamSync): MemoryItem[] =>
  (
    sync.db
      .prepare(
        `SELECT i.id FROM items i JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid || '.me'
           AND r.deleted = 0 AND r.version > 0
         WHERE i.author IS NULL AND i.kind = 'project' AND i.private_to IS NULL AND i.share != 'private'`,
      )
      .all() as Row[]
  ).map((row) => sync.items.require(Number(row.id)));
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
  if (!item || !meOn(sync) || !(inMe(item) || copied(sync, item))) return null;
  if (findSecret(item.text)) return 'blocked';
  // One that you do not keep goes by its own id, so the other computers do not take it for kept.
  const next = item.supersededBy ? sync.items.get(item.supersededBy) : undefined;
  const there = next && (inMe(next) || copied(sync, next));
  const nextUid = !next || keptOf(next) === 'here' ? null : there ? meUid(next) : next.uid;
  return {
    text: forTeam(item.text),
    type: item.type,
    status: item.status,
    supersededBy: nextUid ?? null,
    source: sourceKind(item.source),
    learned: item.created,
    scope: item.kind === 'profile' ? '' : keyOf(sync, item.project),
    scopeName: item.kind === 'profile' ? null : nameOf(sync, item.project),
    // Where it applies (0.34), only where the server offers it.
    ...(sync.features.has('note-paths') ? { paths: item.paths?.length ? item.paths : null } : {}),
  };
}
/**
 * Whether a note says the same as its record in `me:`: its words, state and place, not its folder's name.
 * What replaces it there may be a note that is not here, or that is for this computer only: a record that
 * names one stays as it is, or two computers would answer each other for ever.
 */
export function sameIn(sync: TeamSync, item: MemoryItem, data: Record<string, unknown>): boolean {
  const now = meData(sync, item);
  if (!now || now === 'blocked') return true;
  return ['text', 'type', 'status', ...(data.supersededBy ? [] : ['supersededBy']), 'paths'].every(
    (key) => JSON.stringify(now[key] ?? null) === JSON.stringify(data[key] ?? null),
  );
}
/**
 * Queue what has not reached your `me:` project yet: notes about you, and every note you keep to your
 * computers, replaced and retired ones too, since they stand nowhere else.
 */
export function sweepMe(sync: TeamSync) {
  const me = meRow(sync);
  if (!me || !meOn(sync)) return 0;
  const rows = sync.db
    .prepare(
      `SELECT id FROM items WHERE author IS NULL AND uid IS NOT NULL
       AND ((kind = 'profile' AND share != 'private') OR (kind = 'project' AND private_to = 'me'))`,
    )
    .all() as Row[];
  let queued = 0;
  // Changes made here while it was off: each is compared with its record, so only what differs goes.
  const off = offHere(sync);
  const unsent = getMeta<boolean>(sync.db, ME_UNSENT) === true;
  if (unsent) setMeta(sync.db, ME_UNSENT, false);
  for (const row of rows) {
    const item = sync.items.get(Number(row.id));
    if (!item || !inMe(item)) continue;
    if (item.project && off.has(item.project) && !sync.teamOf(item.project)) continue;
    const uid = meUid(item);
    const there = sync.known('note', uid);
    const stands = there && !there.deleted && there.version > 0;
    const waiting = sync.waiting('note', uid);
    // Its folder has a key since: your other computers know by that where the note is. Another key than the
    // one there is no reason: each computer may know the folder by its own.
    const place = item.kind === 'project' ? keyOf(sync, item.project) : '';
    if (stands && (unsent || (place && !there.data.scope)) && !waiting) queueMe(sync, item, 0);
    if (stands || waiting) continue;
    if (item.kind === 'profile') {
      if (item.status !== 'active' && item.status !== 'pinned') continue;
      sync.items.mark(item.id, 'pending');
    }
    sync.queue('note', uid, String(me.id), 0);
    queued++;
  }
  // So are the copies of notes that wait (`copied`).
  if (unsent) for (const note of openCopies(sync)) if (copied(sync, note)) queueMe(sync, note, 0);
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
    const summary = {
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
    };
    sync.put('summary', episode.uid, String(me.id), toHerself(summary));
    setEpisodeShare(sync.db, episode.uid, 'pending');
    queued++;
  }
  return queued;
}
/** A record of your `me:` project arrived (from your other computer); returns 1 when a note changed. */
export function applyMe(
  sync: TeamSync,
  r: TeamRecord,
  known: Known | undefined,
  batch: string,
): number {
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
  // Your MyPi's page and rules (0.35): the newest wins, whatever waits to go.
  if (r.kind === 'agent') return (applyAgent(sync, r), 0);
  // Your experts (0.39): of each part the newer one, here as there.
  if (r.kind === 'expert')
    return (applyExpertRecord(sync.db, { uid: r.uid, deleted: r.deleted, data: r.data }), 0);
  if (r.kind !== 'note') return 0;
  const uid = unkeptUid(r.uid);
  const item = sync.itemOf(uid);
  return uid === r.uid
    ? applyAbout(sync, r, known, item, batch)
    : applyKept(sync, r, known, item, batch);
}
/** A note about you. */
function applyAbout(
  sync: TeamSync,
  r: TeamRecord,
  known: Known | undefined,
  item: MemoryItem | undefined,
  batch: string,
): number {
  if (sync.waiting('note', r.uid)) return 0; // your newer change here wins
  // Kept on this computer only: it has nothing to do with the one there.
  if (item && keptOf(item) === 'here') return 0;
  if (r.deleted) {
    // Forgotten on another computer: forgotten here too. (Turning sync off never deletes.)
    if (!item || !isNews(r, known)) return 0;
    sync.items.applyRemote(r.uid, null, batch);
    return 1;
  }
  if (isOld(r, known) && (item || forgottenHere(sync, r, known)))
    return (item || sync.queue('note', r.uid, r.project, 0), 0);
  const note = noteIn(sync, r, null, null);
  note.type = String(r.data.type ?? 'preference') as ItemType;
  if (item) {
    sync.items.mark(item.id, 'shared');
    if (forTeam(item.text) === note.text) note.text = item.text;
    if (
      item.text === note.text &&
      item.type === note.type &&
      item.status === note.status &&
      item.supersededBy === note.supersededBy
    )
      return 0;
  }
  return sync.create(r.uid, note, batch);
}
/** Forgotten on this computer before the server came back from a copy: it goes from there again. */
function forgottenHere(sync: TeamSync, r: TeamRecord, known: Known | undefined) {
  const how = sync.forgotten(unkeptUid(r.uid));
  return !!known?.deleted && isOld(r, known) && !!how && how !== 'heard';
}
/** Records of one push come within this time: a note that was shared leaves here as it arrives there. */
const ONE_ACT = 60_000;
/** A note you keep to your computers. */
function applyKept(
  sync: TeamSync,
  r: TeamRecord,
  known: Known | undefined,
  item: MemoryItem | undefined,
  batch: string,
): number {
  const uid = unkeptUid(r.uid);
  const kept = item ? keptOf(item) : null;
  const waiting = sync.waiting('note', r.uid);
  if (r.deleted) {
    // One you shared, here or on another computer, leaves this project too: it is not gone.
    if (!item || kept !== 'me' || waiting || !isNews(r, known)) return 0;
    // Shared there before anyone could hear that it is kept here again: it stays, and goes back.
    if (sync.untold(uid)) return (queueMe(sync, item, 0), 0);
    const there = sync.known('note', uid);
    const live = there && !there.deleted && there.version > 0 && there.author === sync.me;
    // MyPi before 0.34.2 does not mark what its person shares: both changes come at once from it.
    if (live && Math.abs(there.updated - r.updated) < ONE_ACT)
      return openHere(
        sync,
        item,
        noteIn(sync, { ...there, created: item.created }, item.project, null),
        batch,
      );
    // It is kept here only since then: its copy there went when it was open again, and says nothing of this (0.35.8).
    if (sync.items.keptSince(item.id) > r.updated) return (queueMe(sync, item, 0), 0);
    // Forgotten on another computer: forgotten here too, and wherever it still stands.
    if (live) sync.queue('note', uid, there.team, 0);
    else if (!there) sync.remember(uid, 'heard');
    sync.items.applyRemote(uid, null, batch);
    return 1;
  }
  const scope = String(r.data.scope ?? '');
  if (!item) {
    if (waiting) return 0;
    // Forgotten here, also while its project was off (0.35.8): it goes from there again.
    const how =
      !known && scope && wasOff(sync, sameProject(sync.db, localProjectId(scope)))
        ? sync.forgotten(uid)
        : null;
    if (forgottenHere(sync, r, known) || (how && how !== 'heard'))
      return (sync.queue('note', r.uid, r.project, 0), 0);
    // A folder that has no key there: nobody can say here which it is.
    if (!scope) return 0;
    const project = projectFor(sync, scope, (r.data.scopeName as string) ?? null);
    return sync.create(uid, { ...noteIn(sync, r, project, null), kept: 'me' }, batch);
  }
  if (isOld(r, known)) return 0;
  const said = kept === 'me' ? null : sync.items.said(item.id);
  // "This computer only" was said here: the note of the others is not this one any more.
  if (kept === 'here' && said?.by === 'user') return 0;
  // Shared here, and its removal there is on its way. If another computer shared it, and it is kept there
  // again since, then it is kept.
  if (!kept && ((waiting && said?.by === 'user') || !isNews(r, known))) return 0;
  // It is open again here, and waits. What another computer did with its copy is a change of the note, and no word that it
  // is kept (`copied`).
  const open = copied(sync, item) && !!known && !known.deleted;
  if (kept !== 'me' && !open) keepHere(sync, item, 'me');
  // The project stays the one here: the folder may be known by another key on this computer.
  const note = noteIn(sync, r, item.project, null);
  const own = sync.waiting('note', uid)?.base;
  const there = sync.known('note', uid);
  const base = waiting
    ? waiting.base
    : kept === 'me' || open
      ? baseOf(sync, known, item, note)
      : (own ?? (there && !there.deleted ? there.data : null));
  const changed = takeChange(sync, item, note, base, batch);
  // The change that waits is one of this note as it is there now.
  if (waiting) sync.rebase('note', r.uid, r.data);
  else if (!sameIn(sync, sync.items.require(item.id), r.data))
    queueMe(sync, sync.items.require(item.id), 0);
  return changed;
}
/** After a push: what the server said about your summaries. */
export function summaryPushed(sync: TeamSync, uid: string, { ok, error, code }: PushResult) {
  // Its project was switched off on another computer a moment ago: it waits here for "on".
  const waits = code === SWITCHED_OFF;
  setEpisodeShare(sync.db, uid, ok ? 'shared' : waits ? 'local' : 'blocked');
  if (!ok) sync.options.log(`team: session summary ${uid} not synced: ${error ?? 'refused'}`);
}
