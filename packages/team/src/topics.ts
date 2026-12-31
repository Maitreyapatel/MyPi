import {
  findSecret,
  getMeta,
  LIMITS,
  setMeta,
  sha256,
  type DaemonEvent,
  type TopicsResult,
} from '@mypi/shared';
import { fromKept, keptOf, projectsOf, toItem, type Row } from '@mypi/memory';
import { meOn } from './me.js';
import type { TeamSync } from './sync.js';

/**
 * Each computer's topics on the server (0.22): the name this computer groups each synced note
 * under, so the dashboard shows your notes the way your computer does. They are kept per signed-in
 * computer, shown only to you, never pulled by another computer and never part of a note, so a
 * curation that regroups many notes changes no note and no teammate sees a topic name.
 *
 * This compares what this computer would send now with what it sent last (`team_topics`) and sends
 * only the difference. Every way a topic changes (organizing, moving a note, renaming or merging a
 * topic, an undo, a project merge) shows up in that comparison.
 */
interface Wanted {
  name: string | null;
  position: number | null;
}
/**
 * The notes of a project on the server, with their topics here. Each is looked up by its id, without the end that a kept
 * copy has: compared with every note, ten thousand of them held up the service for 20 seconds at each sync (0.35.7).
 */
export const TOPICS_OF = `SELECT r.uid AS uid, t.id AS topic, t.name AS name, t.position AS position
  FROM team_records r
  JOIN items i ON i.uid = CASE WHEN r.uid GLOB '*.me' THEN substr(r.uid, 1, length(r.uid) - 3) ELSE r.uid END
  LEFT JOIN topics t ON t.id = i.topic AND t.archived IS NULL AND t.merged_into IS NULL
  WHERE r.team = ? AND r.kind = 'note' AND r.deleted = 0`;
/** The topic of each note the server holds for one project, as this computer groups it. */
function wanted(sync: TeamSync, team: string): Map<string, Wanted> {
  const rows = sync.db.prepare(TOPICS_OF).all(team) as Row[];
  const out = new Map<string, Wanted>();
  const stays = namesHere(sync);
  for (const r of rows) {
    const name =
      typeof r.name === 'string' && !stays(Number(r.topic), r.name)
        ? r.name.slice(0, LIMITS.topicName)
        : null;
    // A name that looks like a secret stays on this computer; the note just shows unsorted.
    out.set(String(r.uid), {
      name: name && !findSecret(name) ? name : null,
      position: r.position == null ? null : Number(r.position),
    });
  }
  return out;
}
/**
 * Whether a name has words of a note kept on this computer, in its project (0.34.2): a model made the name from a topic's
 * notes. Since 0.39 every note kept here in the project counts, not only those in the topic now: the name may be older than
 * a move out of the topic. Then it stays here too.
 */
export function namedFromKept(
  db: TeamSync['db'],
  scope: string,
  topic: number,
  name: string,
): boolean {
  const projects = JSON.stringify([...projectsOf(db, scope)]);
  const here = (
    db
      .prepare(
        `SELECT * FROM items WHERE author IS NULL AND share = 'private' AND project IN (SELECT value FROM json_each(?))`,
      )
      .all(projects) as Row[]
  )
    .map(toItem)
    .filter((note) => keptOf(note) === 'here');
  if (!here.length) return false;
  const others = (
    db.prepare('SELECT * FROM items WHERE topic = ? AND author IS NULL').all(topic) as Row[]
  )
    .map(toItem)
    .filter((note) => keptOf(note) !== 'here')
    .map((note) => note.text);
  const transcript = `user: ${others.join(' ').replace(/\s+/g, ' ')}`;
  return fromKept(name, here, { transcript }) !== null;
}
/** Whether a topic's name stays on this computer (`namedFromKept`), asked once a topic. */
function namesHere(sync: TeamSync) {
  const known = new Map<number, boolean>();
  const scopeOf = sync.db.prepare('SELECT scope FROM topics WHERE id = ?');
  return (topic: number, name: string) => {
    if (!known.has(topic)) {
      const scope = (scopeOf.get(topic) as Row | undefined)?.scope;
      known.set(topic, scope != null && namedFromKept(sync.db, String(scope), topic, name));
    }
    return known.get(topic)!;
  };
}
/** Send one project's topic changes. Returns how many assignments changed. */
async function sendProject(sync: TeamSync, team: string): Promise<number> {
  const now = wanted(sync, team);
  const sent = new Map(
    (sync.db.prepare('SELECT uid, name FROM team_topics WHERE team = ?').all(team) as Row[]).map(
      (r) => [String(r.uid), String(r.name)],
    ),
  );
  const changes: { uid: string; name: string | null; position?: number }[] = [];
  for (const [uid, w] of now)
    if (w.name !== null && sent.get(uid) !== w.name)
      changes.push({ uid, name: w.name, ...(w.position !== null ? { position: w.position } : {}) });
    else if (w.name === null && sent.has(uid)) changes.push({ uid, name: null });
  for (const uid of sent.keys()) if (!now.has(uid)) changes.push({ uid, name: null });
  if (!changes.length) return 0;
  let stored = -1;
  for (let i = 0; i < changes.length; i += LIMITS.topicsPerCall) {
    const chunk = changes.slice(i, i + LIMITS.topicsPerCall);
    const result = await sync.api!.request<TopicsResult>('PUT', `topics/${team}`, {
      topics: chunk,
    });
    stored = result.stored;
    const set = sync.db.prepare(
      'INSERT INTO team_topics(team, uid, name) VALUES (?, ?, ?) ON CONFLICT(team, uid) DO UPDATE SET name = excluded.name',
    );
    const drop = sync.db.prepare('DELETE FROM team_topics WHERE team = ? AND uid = ?');
    for (const c of chunk)
      if (c.name === null) drop.run(team, c.uid);
      else set.run(team, c.uid, c.name);
  }
  // The server holds a different number than this computer sent (it lost some, or a sign-in was
  // replaced): start over, so the next run sends them all.
  const held = Number(
    (sync.db.prepare('SELECT COUNT(*) AS n FROM team_topics WHERE team = ?').get(team) as Row).n,
  );
  if (stored !== held) {
    sync.db.prepare('DELETE FROM team_topics WHERE team = ?').run(team);
    sync.options.log(`team: topics of ${team} differ on the server; sending them all again`);
  }
  return changes.length;
}
/**
 * Send this computer's topic changes for every project it syncs (your `me:` project only while
 * notes about you sync). Never fails a sync: an error is logged and the next run tries again.
 */
export async function sendTopics(sync: TeamSync): Promise<number> {
  if (!sync.api || !sync.features.has('topics')) return 0;
  let changed = 0;
  for (const p of sync.allProjects()) {
    if (p.remote === 'me:' && !meOn(sync)) continue;
    try {
      changed += await sendProject(sync, p.id);
    } catch (error) {
      sync.options.log(`team: topics of ${p.name} not sent: ${(error as Error).message}`);
    }
  }
  return changed;
}
/**
 * Topics belong to one signed-in computer on the server: after a new sign-in (another token) the
 * server has none of them, so this computer sends them all again.
 */
export function topicsFor(sync: TeamSync, server: string, token: string) {
  const key = 'team.topics.for';
  const value = `${server}|${sha256(token).slice(0, 12)}`;
  if (getMeta<string>(sync.db, key) === value) return;
  sync.db.exec('DELETE FROM team_topics');
  setMeta(sync.db, key, value);
}
/** Forget what was sent (the server was restored, or a project left): send it again later. */
export function forgetTopics(sync: TeamSync, team?: string) {
  if (team) sync.db.prepare('DELETE FROM team_topics WHERE team = ?').run(team);
  else sync.db.exec('DELETE FROM team_topics');
}
/** What regroups notes: organizing, moving one, a topic edit, an undo, a project merge. */
const REGROUPS = new Set(['curate', 'move', 'topic', 'undo', 'project', 'assistant']);
/** Send topic changes about 10 seconds after notes were regrouped (one send for a burst). */
export function watchTopics(
  host: { on: (fn: (event: DaemonEvent) => void | Promise<void>) => void },
  sync: TeamSync,
  delayMs = 10_000,
) {
  let timer: NodeJS.Timeout | undefined;
  host.on((event) => {
    if (event.type !== 'memory.changed' || !REGROUPS.has(String(event.op))) return;
    clearTimeout(timer);
    timer = setTimeout(() => void sendTopics(sync), delayMs);
    timer.unref?.();
  });
}
