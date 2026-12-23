import type { DatabaseSync } from 'node:sqlite';

/** A note stands on the server of this project's team, as this computer has it (0.34.2). */
export function onServer(
  db: DatabaseSync,
  project: string,
  note: number,
  { author, text }: { author: string; text?: string },
) {
  db.prepare(
    `INSERT OR IGNORE INTO team_projects(id, project, name, remote, role, joined)
     VALUES (?, ?, 'api', ?, 'member', 1)`,
  ).run(`p_${project}`, project, project);
  const team = db.prepare('SELECT id FROM team_projects WHERE project = ?').get(project) as {
    id: string;
  };
  const item = db.prepare('SELECT text, created FROM items WHERE id = ?').get(note) as {
    text: string;
    created: number;
  };
  db.prepare('UPDATE items SET uid = coalesce(uid, ?) WHERE id = ?').run(`n_on${note}`, note);
  const { uid } = db.prepare('SELECT uid FROM items WHERE id = ?').get(note) as { uid: string };
  db.prepare(
    `INSERT INTO team_records(kind, uid, team, author, updated_by, version, data, seq, created, updated)
     VALUES ('note', ?, ?, ?, ?, 1, ?, 1, ?, ?)`,
  ).run(
    uid,
    team.id,
    author,
    author,
    JSON.stringify({ text: text ?? item.text, status: 'active', learned: item.created }),
    item.created,
    item.created,
  );
}
