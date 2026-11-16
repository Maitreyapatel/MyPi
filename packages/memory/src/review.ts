import type { ReviewFlag } from '@mypi/shared';
import type { Db, Row } from './db.js';
import { cosine } from './embeddings.js';
import type { VectorIndex } from './search.js';

const DAY = 86_400_000;
/** Similar enough to be about the same thing, not so similar that the daily merge takes it. */
const CONFLICT = [0.75, 0.92] as const;
const STALE_DAYS = 60;
const KEEP_DAYS = 90;

/** The flag stored on a note, or null (also for "kept until …", which only stops re-flagging). */
export function reviewFlag(raw: unknown): ReviewFlag | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(String(raw)) as Partial<ReviewFlag>;
    return value.reason ? (value as ReviewFlag) : null;
  } catch {
    return null;
  }
}
/**
 * Flag notes that may need a look, without changing them: the older of two similar notes of the
 * same kind, project and type, and facts or decisions unused for 60 days. Pinned notes, notes kept
 * in the last 90 days and already flagged ones are skipped. Direct writes: no journal, no sync.
 */
export function flagForReview(
  db: Db,
  vectors: VectorIndex,
  model: string | undefined,
  now = Date.now(),
  max = 20,
): { conflict: number; stale: number } {
  const rows = db
    .prepare(
      `SELECT id, kind, type, project, updated, last_used, review FROM items
       WHERE status = 'active' AND held = 0 AND hidden = 0 ORDER BY updated`,
    )
    .all() as Row[];
  const open = (r: Row) => {
    if (!r.review) return true;
    const value = JSON.parse(String(r.review)) as { reason?: string; kept?: number };
    return !value.reason && (value.kept ?? 0) < now;
  };
  const candidates = rows.filter(open);
  const flags = new Map<number, ReviewFlag>();
  if (model) {
    const vecs = vectors.get('item', model);
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const key = `${String(r.kind)}|${String(r.project)}|${String(r.type)}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const ok = new Set(candidates.map((r) => Number(r.id)));
    for (const group of groups.values())
      for (let i = 0; i < group.length; i++) {
        const older = group[i]!;
        const a = vecs.get(Number(older.id));
        if (!a || !ok.has(Number(older.id))) continue;
        for (let j = i + 1; j < group.length; j++) {
          const b = vecs.get(Number(group[j]!.id));
          if (!b) continue;
          const sim = cosine(a, b);
          if (sim >= CONFLICT[0] && sim < CONFLICT[1]) {
            flags.set(Number(older.id), {
              reason: 'conflict',
              with: Number(group[j]!.id),
              at: now,
            });
            break;
          }
        }
      }
  }
  for (const r of candidates) {
    if (flags.has(Number(r.id)) || !['fact', 'decision'].includes(String(r.type))) continue;
    const seen = Math.max(Number(r.updated), Number(r.last_used ?? 0));
    if (now - seen > STALE_DAYS * DAY) flags.set(Number(r.id), { reason: 'stale', at: now });
  }
  const chosen = [...flags].slice(0, max);
  const set = db.prepare('UPDATE items SET review = ? WHERE id = ?');
  for (const [id, flag] of chosen) set.run(JSON.stringify(flag), id);
  return {
    conflict: chosen.filter(([, f]) => f.reason === 'conflict').length,
    stale: chosen.filter(([, f]) => f.reason === 'stale').length,
  };
}
/** "Keep": clear the flag and don't flag the note again for 90 days. */
export function keepReviewed(db: Db, id: number, now = Date.now()) {
  db.prepare('UPDATE items SET review = ? WHERE id = ?').run(
    JSON.stringify({ kept: now + KEEP_DAYS * DAY }),
    id,
  );
}
