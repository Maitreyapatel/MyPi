import { forTeam, getMeta, setMeta, type MemoryItem } from '@mypi/shared';
import { transaction, type Row } from './db.js';
import { keptOf, type Items } from './items.js';
import { rightNow, setTeamSince, teamName, teamSince } from './projects.js';

/**
 * It was on its way, and so were the words that it says anew. MyPi before 0.35.7 sent new words also of a note that its
 * person had not shared.
 */
function wasGoing(
  items: Items,
  note: MemoryItem | undefined,
  seen: readonly number[] = [],
): boolean {
  if (!note || seen.includes(note.id)) return false;
  if (note.author) return true;
  if (keptOf(note) || !['pending', 'shared', 'blocked'].includes(note.share ?? 'local'))
    return false;
  const first = items.rewordingOf(note.id);
  return !first || wasGoing(items, items.get(first.id), [...seen, note.id]);
}
/** In `meta`: the notes that a server has were compared with the ones here. */
const COMPARED = 'team.compared';
/**
 * MyPi from before 0.35.7 wrote down neither since when a team has a project, nor which notes were on their way there.
 * So for the journal it is since now, and what was on its way goes on. By the clock it is since this computer knows the
 * project: a session of this morning was held in a project of the team. It is done as the memory opens, before anyone
 * writes: also when nobody is signed in yet.
 *
 * Nor did it send what was changed while it was signed out. A note that a server has with other words than here, or in
 * use there and not here, is looked at with the next sync.
 */
export function firstLook(items: Items) {
  const { db } = items;
  const projects = db
    .prepare(
      "SELECT id, project, personal, workspace, joined FROM team_projects WHERE remote != 'me:'",
    )
    .all() as Row[];
  const teams = projects.filter((p) => !p.personal && !teamSince(db, String(p.project)));
  const first = !getMeta<boolean>(db, COMPARED);
  if (!teams.length && !first) return;
  transaction(db, () => {
    for (const { id, project, workspace, joined } of teams) {
      const now = rightNow(db, teamName(db, workspace));
      setTeamSince(db, String(project), { ...now, at: Math.min(now.at, Number(joined) || now.at) });
      const going = db
        .prepare(
          `SELECT id FROM items i WHERE project = ? AND kind = 'project' AND author IS NULL AND private_to IS NULL
             AND share IN ('pending', 'shared', 'blocked') AND NOT EXISTS (SELECT 1 FROM team_records r
               WHERE r.kind = 'note' AND r.uid = i.uid AND r.team = ? AND r.deleted = 0 AND r.version != 0)`,
        )
        .all(String(project), String(id)) as Row[];
      for (const note of going.map((row) => items.require(Number(row.id))))
        if (wasGoing(items, note)) items.noted('passed', note.id);
    }
    const forgotten = new Set(
      (
        db
          .prepare(
            `SELECT json_extract(before, '$.uid') AS uid FROM journal
             WHERE op = 'forget' AND undone = 0 AND before IS NOT NULL`,
          )
          .all() as Row[]
      ).map((row) => row.uid),
    );
    for (const { id } of first ? projects : teams) {
      const there = db
        .prepare(
          `SELECT r.uid, r.data, i.id, i.text, i.status, i.author FROM team_records r LEFT JOIN items i ON i.uid = r.uid
           WHERE r.team = ? AND r.kind = 'note' AND r.deleted = 0 AND r.version > 0`,
        )
        .all(String(id)) as Row[];
      for (const row of there) {
        const data = JSON.parse(String(row.data)) as { text?: string; status?: string };
        const words = row.author ? data.text : forTeam(String(row.text));
        const same = words === data.text && row.status === data.status;
        if (row.id === null ? forgotten.has(row.uid) : !same) items.unheard(String(row.uid));
      }
    }
    setMeta(db, COMPARED, true);
  });
}
