import {
  getMeta,
  markNoteUseSent,
  noteUseSent,
  setMeta,
  setNoteUse,
  transaction,
} from '@mypi/memory';
import {
  LIMITS,
  sha256,
  type NoteUseAnswer,
  type NoteUseCount,
  type NoteUseSum,
} from '@mypi/shared';
import type { TeamSync } from './sync.js';

type Row = Record<string, unknown>;

/**
 * How often team rules reach and help agents, as totals (0.34, feature `note-use`, STEP2 R9).
 *
 * With the setting `team-share-use` on (the default), this computer sends its own counts for each
 * note in a team's project or handbook, by the note's uid: how many of its agents' sessions the
 * note reached (`note_reach`), and how often an agent cited it (`items.cited`). Only counts that
 * changed since they were last sent go (`note_use_sent`). Never a private note or one about you.
 *
 * The server adds up every computer's counts and gives back only the sums, which go into
 * `note_use`. With the setting off nothing is sent, and the sums still come: each project's are
 * read with a call that sends nothing. All of it at most once an hour, with the sync.
 */
export const USE_EVERY = 3_600_000;
const AT = 'team.use.at';
const FOR = 'team.use.for';

/** This computer's counts for one shared note, with the server's id of its project. */
export interface UseCount extends NoteUseCount {
  project: string;
}
const count = (value: unknown) => Math.min(LIMITS.noteUseCount, Math.max(0, Number(value) || 0));
/**
 * This computer's own counts for every note it shares with a team that the server holds: in a
 * team's project or handbook, never a private workspace, a note kept from the team, or one about
 * you. A note with no count has a zero.
 */
export function useCounts(sync: TeamSync): UseCount[] {
  return (
    sync.db
      .prepare(
        `SELECT i.uid AS uid, r.team AS project, i.cited AS cited,
           (SELECT count(*) FROM note_reach n WHERE n.item = i.id) AS reached
         FROM items i
         JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid AND r.deleted = 0 AND r.version > 0
         JOIN team_projects p ON p.id = r.team AND p.personal = 0 AND p.remote != 'me:'
         WHERE i.kind = 'project' AND i.share = 'shared' AND i.private_to IS NULL
         ORDER BY i.id`,
      )
      .all() as Row[]
  ).map((row) => ({
    uid: String(row.uid),
    project: String(row.project),
    reached: count(row.reached),
    cited: count(row.cited),
  }));
}
/** The counts that differ from what this computer last sent (nothing sent counts as zeros). */
export function changedUse(sync: TeamSync): UseCount[] {
  return useCounts(sync).filter((now) => {
    const sent = noteUseSent(sync.db, now.uid) ?? { reached: 0, cited: 0 };
    return sent.reached !== now.reached || sent.cited !== now.cited;
  });
}
/** Whether the person lets this computer send its counts (on unless they turned it off). */
export const sharesUse = (sync: TeamSync) =>
  (sync.options.memory.settings() as { teamShareUse?: unknown }).teamShareUse !== false;
/** Keep the sums a server gave, for notes this computer has. Returns how many it kept. */
function keepSums(sync: TeamSync, answer: NoteUseAnswer | undefined, at: number): number {
  const sums = Array.isArray(answer?.sums) ? answer.sums : [];
  const known = sync.db.prepare('SELECT 1 FROM items WHERE uid = ?');
  let kept = 0;
  transaction(sync.db, () => {
    for (const sum of sums as Partial<NoteUseSum>[]) {
      if (typeof sum?.uid !== 'string' || !known.get(sum.uid)) continue;
      setNoteUse(
        sync.db,
        sum.uid,
        { reached: count(sum.reached), cited: count(sum.cited), again: count(sum.again) },
        at,
      );
      kept++;
    }
  });
  return kept;
}
/**
 * Send this computer's changed counts (with the setting on) and read the team's sums, for every
 * team project and handbook it syncs. At most once an hour, only where the server offers
 * `note-use`. Never fails a sync: an error is logged and the next hour tries again. Returns what it
 * did, or null when it was not the time or there was nothing to ask.
 */
export async function shareUse(
  sync: TeamSync,
  now = Date.now(),
): Promise<{ sent: number; sums: number } | null> {
  if (!sync.api || !sync.features.has('note-use')) return null;
  const projects = sync.allProjects().filter((p) => !p.personal && p.remote !== 'me:');
  if (!projects.length) return null;
  const last = getMeta<number>(sync.db, AT) ?? 0;
  // A pass more than a day ahead was made by a clock that was wrong: it holds nothing back.
  if (now - last < USE_EVERY && last - now < 86_400_000) return null;
  // Kept first: a server that fails is asked again in an hour, not at every sync.
  setMeta(sync.db, AT, now);
  const done = { sent: 0, sums: 0 };
  // Projects whose sums came with the counts sent: they need no read of their own.
  const answered = new Set<string>();
  if (sharesUse(sync)) {
    const changed = changedUse(sync);
    for (let i = 0; i < changed.length; i += LIMITS.noteUsePerCall) {
      const chunk = changed.slice(i, i + LIMITS.noteUsePerCall);
      try {
        const answer = await sync.api.post<NoteUseAnswer>('notes/use', {
          counts: chunk.map(({ uid, reached, cited }) => ({ uid, reached, cited })),
        });
        transaction(sync.db, () => {
          for (const c of chunk) markNoteUseSent(sync.db, c.uid, c, now);
        });
        done.sent += chunk.length;
        done.sums += keepSums(sync, answer, now);
        for (const c of chunk) answered.add(c.project);
      } catch (error) {
        sync.options.log(`team: counts of team rules not sent: ${(error as Error).message}`);
        break;
      }
    }
  }
  for (const p of projects) {
    if (answered.has(p.id)) continue;
    try {
      const answer = await sync.api.get<NoteUseAnswer>(
        `projects/${encodeURIComponent(p.id)}/notes/use`,
      );
      done.sums += keepSums(sync, answer, now);
    } catch (error) {
      sync.options.log(`team: team rules' sums of ${p.name} not read: ${(error as Error).message}`);
    }
  }
  return done;
}
/**
 * Counts belong to one signed-in computer on the server: after a new sign-in (another token) the
 * server has none of this computer's, so it sends them all again, at the next sync.
 */
export function useFor(sync: TeamSync, server: string, token: string) {
  const value = `${server}|${sha256(token).slice(0, 12)}`;
  if (getMeta<string>(sync.db, FOR) === value) return;
  forgetUse(sync);
  setMeta(sync.db, FOR, value);
}
/** Forget what was sent (a new sign-in, or the server was restored): send it all again soon. */
export function forgetUse(sync: TeamSync) {
  sync.db.exec('DELETE FROM note_use_sent');
  setMeta(sync.db, AT, 0);
}
