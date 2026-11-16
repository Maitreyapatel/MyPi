// Your private workspace on a server: adding a repository to it, sending the notes you already
// had, and switching a repository off again.
import { getMeta, setMeta, type Row } from '@mypi/memory';
import type { TeamProjectInfo } from '@mypi/shared';
import type { TeamSync } from './sync.js';

/** True when the server gives every account a private workspace. */
export const hasPrivate = (sync: TeamSync) => sync.workspaces.some((w) => w.personal);
/** Repositories you switched off: they are never added to your private workspace on their own. */
export const switchedOff = (sync: TeamSync) => getMeta<string[]>(sync.db, 'cloud.off') ?? [];
export function setOff(sync: TeamSync, project: string, off: boolean) {
  const rest = switchedOff(sync).filter((id) => id !== project);
  setMeta(sync.db, 'cloud.off', off ? [...rest, project] : rest);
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
    sync.db.prepare("UPDATE items SET share = 'pending' WHERE id = ?").run(Number(note.id));
    sync.queue('note', String(note.uid), team, 0);
  }
  return notes.length;
}
/**
 * Add a repository to a workspace on the server (your private one unless `team` names another),
 * then send the notes you already had here. Returns the server's project.
 */
export async function adopt(
  sync: TeamSync,
  identity: { id: string; name: string; remote: string },
  team?: string,
) {
  const info = await sync.api!.post<TeamProjectInfo>('projects', {
    name: identity.name,
    remote: identity.remote,
    ...(team ? { team } : {}),
  });
  sync.addProject(info);
  setOff(sync, identity.id, false);
  sweep(sync, info.id);
  await sync.push();
  return info;
}
/** Stop syncing a repository: its copy on the server is deleted, your notes stay here. */
export async function forget(sync: TeamSync, team: string) {
  await sync.api!.request('DELETE', `projects/${team}`);
  sync.removeProject(team);
}
