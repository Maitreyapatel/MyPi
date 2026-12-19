import type { Row } from '@mypi/memory';
import { forTeam, type ItemStatus, type ItemType, type TeamRecord } from '@mypi/shared';
import { handedOff } from './handoff.js';
import type { TeamSync } from './sync.js';
import { receiveTried } from './tried.js';

/** Apply one record from the server; returns 1 when a note changed here. */
export function applyRecord(s: TeamSync, r: TeamRecord, batch: string): number {
  const known = s.db
    .prepare('SELECT 1 FROM team_records WHERE kind = ? AND uid = ?')
    .get(r.kind, r.uid);
  s.saveRecord(r);
  if (r.kind === 'comment' && !known && !r.deleted && r.author !== s.me) s.commented(r);
  if (r.kind === 'handoff' && !known && !r.deleted && r.author !== s.me) handedOff(s, r);
  // What another computer's run tried joins this computer's record (0.30).
  if (r.kind === 'run') receiveTried(s.db, r);
  if (r.kind === 'vote') {
    s.countVotes(String(r.data.note ?? ''));
    return 0;
  }
  if (r.kind !== 'note') return 0;
  const waiting = s.db
    .prepare("SELECT 1 FROM team_outbox WHERE kind = 'note' AND uid = ?")
    .get(r.uid);
  if (waiting) return 0; // your newer change wins; the server merges it field by field
  const local = s.db.prepare('SELECT id, author FROM items WHERE uid = ?').get(r.uid) as
    | Row
    | undefined;
  const mine = r.author === s.me;
  if (r.deleted) {
    if (local && local.author) return (s.items.applyRemote(r.uid, null, batch), 1);
    if (local)
      s.db.prepare("UPDATE items SET share = 'private' WHERE id = ?").run(Number(local.id));
    return 0;
  }
  const team = s.db.prepare('SELECT project FROM team_projects WHERE id = ?').get(r.project) as
    | Row
    | undefined;
  if (!team) return 0;
  const superseding = r.data.supersededBy
    ? ((
        s.db.prepare('SELECT id FROM items WHERE uid = ?').get(String(r.data.supersededBy)) as
          | Row
          | undefined
      )?.id ?? null)
    : null;
  const note = {
    project: String(team.project),
    text: String(r.data.text ?? ''),
    type: String(r.data.type ?? 'fact') as ItemType,
    status: String(r.data.status ?? 'active') as ItemStatus,
    supersededBy: superseding == null ? null : Number(superseding),
    held: !mine && !!r.data.held,
    // Your own notes (from this or another computer) stay yours.
    author: mine ? null : r.author,
    created: Number(r.data.learned ?? r.created),
  };
  const here = local && !local.author ? s.items.get(Number(local.id)) : undefined;
  if (here) {
    // Your note echoed back: keep your text (teammates see it with home folders as ~).
    if (forTeam(here.text) === note.text) note.text = here.text;
    if (
      here.project === note.project &&
      here.text === note.text &&
      here.type === note.type &&
      here.status === note.status &&
      here.supersededBy === note.supersededBy
    )
      return 0;
  }
  const id = s.items.applyRemote(r.uid, note, batch);
  // Notes this one replaces may have arrived first.
  s.db
    .prepare(
      `UPDATE items SET superseded_by = ? WHERE author IS NOT NULL AND uid IN (SELECT uid FROM team_records
       WHERE kind = 'note' AND json_extract(data, '$.supersededBy') = ?)`,
    )
    .run(id, r.uid);
  return 1;
}
