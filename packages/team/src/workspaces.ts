// Your private workspace on a server: adding a project to it, sending the notes you already had,
// and switching a project off again. From 0.20 any project can join (by its key, see keyKind).
import { randomBytes } from 'node:crypto';
import { isTemporary, mergeProjects, type Row } from '@mypi/memory';
import { errorMessage, keyKind, localProjectId, type TeamProjectInfo } from '@mypi/shared';
import { teamNamed } from './share-cli.js';
import { isOff, namesBefore } from './switched-off.js';
import type { TeamSync } from './sync.js';

/** True when the server gives every account a private workspace. */
export const hasPrivate = (sync: TeamSync) => sync.workspaces.some((w) => w.personal);
/**
 * Where `mypi team share` puts a repository (0.35.1): the team it is in, the one that was named, or your
 * only one. `into` is null when nobody can say yet, and `teams` are the ones you have. Nothing where you are a
 * guest of the team that has it. On a server of its own (`own`, 0.35.5) a team has everything that is shared, or
 * only who is invited to a project does: then nothing is said here.
 */
export async function shareTarget(sync: TeamSync, at: Row | null, named: unknown) {
  if (!hasPrivate(sync)) {
    const [team, more] = sync.workspaces;
    if (!team?.open || more) return {};
    const into = { id: team.id, slug: team.slug, name: team.name };
    return { into, teams: [into], own: true };
  }
  const inTeam = at && !at.personal ? String(at.workspace) : null;
  const wanted = typeof named === 'string' && named ? named : null;
  const teams = () =>
    sync.workspaces.filter((w) => !w.personal).map(({ id, slug, name }) => ({ id, slug, name }));
  const find = () => {
    const mine = teams();
    if (wanted) return teamNamed(mine, wanted);
    return inTeam ? mine.find((t) => t.id === inTeam) : mine.length === 1 ? mine[0] : undefined;
  };
  // A team that was made in the browser a moment ago is known after another look at the server.
  if (!find()) await sync.refresh().catch(() => {});
  const into = find();
  return into || !inTeam || wanted ? { into: into ?? null, teams: teams() } : {};
}
/** Queue your own notes in a project that have not gone out yet (the share check still decides). */
export function sweep(sync: TeamSync, team: string) {
  const row = sync.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(team) as
    | Row
    | undefined;
  if (!row) return 0;
  const notes = sync.db
    .prepare(
      "SELECT id, uid FROM items WHERE project = ? AND kind = 'project' AND author IS NULL AND share = 'local'",
    )
    .all(String(row.project)) as Row[];
  for (const note of notes) {
    sync.items.mark(Number(note.id), 'pending');
    sync.queue('note', String(note.uid), team, 0);
  }
  return notes.length;
}
export interface Joinable {
  id: string;
  name: string;
  root?: string | null;
  remote?: string | null;
  key?: string | null;
}
const project = (sync: TeamSync, id: string) =>
  sync.db
    .prepare(
      'SELECT id, name, root, remote, key FROM projects WHERE id = ? AND merged_into IS NULL',
    )
    .get(id) as Row | undefined;
const notesIn = (sync: TeamSync, id: string) =>
  Number(
    (
      sync.db
        .prepare(
          "SELECT count(*) AS n FROM items WHERE project = ? AND kind = 'project' AND status IN ('active','pinned')",
        )
        .get(id) as Row
    ).n,
  );
/**
 * Why a project can't join your private workspace on its own (null: it can). A git repository
 * with a remote joins the first time you work there; any other project once it has a note.
 */
export function cantJoin(sync: TeamSync, p: Joinable): string | null {
  if (!sync.api || sync.state === 'signed-out') return 'not signed in';
  if (!hasPrivate(sync))
    return sync.looks ? 'this server has no private workspace' : 'the server has not answered yet';
  if (isOff(sync, p)) return 'switched off';
  if (p.id.startsWith('handbook:') || p.id === 'me:') return 'not a folder';
  const key = p.key ?? null;
  const kind = key ? keyKind(key) : null;
  if (kind !== 'address' && isTemporary(p.root ?? null)) return 'a temporary folder';
  if (kind !== 'address' && !sync.features.has('keys')) return 'it has no git remote';
  if (p.id.startsWith('gitdir:')) return 'its git history is empty or shallow';
  if (!key && !p.id.startsWith('path:')) return 'it has no folder here';
  if (kind !== 'address' && !notesIn(sync, p.id)) return 'no notes yet';
  return null;
}
/**
 * The key a project syncs under. A plain folder gets one the first time (a random folder id), and
 * its notes move to the project of that id, which the folder keeps from then on.
 */
export function keyFor(sync: TeamSync, p: Joinable): { id: string; key: string } | null {
  if (p.key) return { id: p.id, key: p.key };
  if (!p.id.startsWith('path:') || !p.root) return null;
  const key = `folder:${randomBytes(16).toString('hex').slice(0, 26)}`;
  const id = localProjectId(key);
  const now = Date.now();
  sync.db
    .prepare(
      'INSERT INTO projects(id, name, root, remote, key, created, last_seen) VALUES (?, ?, ?, NULL, ?, ?, ?)',
    )
    .run(id, p.name, p.root, key, now, now);
  mergeProjects(sync.db, p.id, id, 'synced as a folder');
  return { id, key };
}
/**
 * Add a project to a workspace on the server (your private one unless `team` names another),
 * then send the notes you already had here. Returns the server's project.
 */
export async function adopt(
  sync: TeamSync,
  identity: Joinable,
  { team, push = true }: { team?: string; push?: boolean } = {},
) {
  const row = project(sync, identity.id);
  const known = keyFor(sync, {
    ...identity,
    root: identity.root ?? (row?.root as string | null | undefined) ?? null,
    key: identity.key ?? (row?.key as string | null | undefined) ?? identity.remote ?? null,
  });
  if (!known)
    throw new Error(`${identity.name} has nothing that identifies it on another computer.`);
  const info = await sync.api!.post<TeamProjectInfo>('projects', {
    name: identity.name,
    remote: known.key,
    ...(team ? { team } : {}),
  });
  // Switched off while the server was asked: it hears of that with the next look (`settle`).
  if (!team && isOff(sync, known)) return info;
  if (info.personal) await namesFollow(sync, known.id, info.id);
  await sync.join(info);
  // A team that you are in has it, and this computer had not heard so: then what you wrote stays (0.35.7).
  if (info.personal) sweep(sync, info.id);
  if (push) await sync.push();
  return info;
}
/**
 * A project is on again, and got another name on this computer while it was off (0.35.8): a folder became a repository, or
 * that got its address. Other computers of its person know the name from before. On the server that one goes into this one,
 * as with a merge there, and each computer follows (`TeamSync.followMerge`). Before any note goes: then none is in both.
 */
async function namesFollow(sync: TeamSync, id: string, into: string) {
  if (!sync.features.has('merge') || !sync.features.has('switches')) return;
  for (const { name, key } of namesBefore(sync, id))
    try {
      const old = await sync.api!.post<TeamProjectInfo>('projects', { name, remote: key });
      if (old.personal && old.id !== into)
        await sync.api!.post(`projects/${old.id}/merge`, { into });
    } catch (error) {
      // It went into this one before, or cannot: this project syncs all the same.
      sync.options.log(`cloud: ${name} keeps its earlier name too: ${errorMessage(error)}`);
    }
}
/** Stop syncing a repository: its copy on the server is deleted, your notes stay here. */
export async function forget(sync: TeamSync, team: string) {
  await sync.api!.request('DELETE', `projects/${team}`);
  sync.removeProject(team);
}
