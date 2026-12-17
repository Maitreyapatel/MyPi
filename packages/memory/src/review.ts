import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathWords, surePath, type ReviewFlag } from '@mypi/shared';
import type { Db, Row } from './db.js';
import { cosine } from './embeddings.js';
import type { VectorIndex } from './search.js';

const DAY = 86_400_000;
/** Similar enough to be about the same thing, not so similar that the daily merge takes it. */
const CONFLICT = [0.75, 0.92] as const;
const STALE_DAYS = 60;
const KEEP_DAYS = 90;
/** Shown unasked this often with no use, a note is "recalled often, never used" (0.30). */
const UNUSED_RECALLS = 10;
/**
 * Types the brief brings unasked (`STANDING` in recall.ts). Like notes about you, they shape answers
 * without being cited, and a flag would take them out of the brief: "unused" leaves them alone.
 */
const STANDING = new Set(['preference', 'convention']);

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
 * same kind, project and type; facts or decisions unused for 60 days; and (0.30) project notes
 * recalled 10 times or more, never used, and not changed or used for 60 days. Pinned notes, notes
 * kept in the last 90 days and already flagged ones are skipped. Direct writes: no journal, no sync.
 */
export function flagForReview(
  db: Db,
  vectors: VectorIndex,
  model: string | undefined,
  now = Date.now(),
  max = 20,
): { conflict: number; stale: number; unused: number } {
  const rows = db
    .prepare(
      `SELECT id, kind, type, project, updated, last_used, review, injected, use_count, cited, applied,
         helpful, votes FROM items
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
  // Never cited, acted on or marked helpful: use_count also holds uses from before 0.30's split.
  const used = (r: Row) =>
    Number(r.use_count) + Number(r.cited) + Number(r.applied) + Number(r.helpful) > 0 ||
    Number(r.votes) > 0;
  for (const r of candidates) {
    if (flags.has(Number(r.id)) || r.kind !== 'project' || STANDING.has(String(r.type))) continue;
    if (Number(r.injected) < UNUSED_RECALLS || used(r)) continue;
    const seen = Math.max(Number(r.updated), Number(r.last_used ?? 0));
    if (now - seen > STALE_DAYS * DAY) flags.set(Number(r.id), { reason: 'unused', at: now });
  }
  const chosen = [...flags].slice(0, max);
  const set = db.prepare('UPDATE items SET review = ? WHERE id = ?');
  for (const [id, flag] of chosen) set.run(JSON.stringify(flag), id);
  const count = (reason: ReviewFlag['reason']) =>
    chosen.filter(([, f]) => f.reason === reason).length;
  return { conflict: count('conflict'), stale: count('stale'), unused: count('unused') };
}
/** Files git tracks in a repository, or null when the folder is gone or is not a repository. */
function trackedFiles(root: string): string[] | null {
  if (!existsSync(join(root, '.git'))) return null;
  try {
    return execFileSync('git', ['-C', root, 'ls-files', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    return null;
  }
}
/**
 * Flag notes that name repository files that are gone (0.24), so recall stops repeating them.
 * Only projects whose folder is here and is a git repository; a path counts as present when git
 * tracks it (or a file under it, or one ending in it) or it is on disk. A flag clears once the
 * files are back. Pinned notes, kept notes and teammates' held notes are left alone.
 */
export function flagMissingPaths(db: Db, now = Date.now(), max = 50) {
  let missing = 0;
  let cleared = 0;
  const projects = db
    .prepare('SELECT id, root FROM projects WHERE root IS NOT NULL AND merged_into IS NULL')
    .all() as Row[];
  const set = db.prepare('UPDATE items SET review = ? WHERE id = ?');
  for (const project of projects) {
    const root = String(project.root);
    const files = trackedFiles(root);
    if (!files) continue;
    const exact = new Set(files);
    const tops = new Set(files.map((f) => f.split('/')[0]!));
    const present = (path: string) =>
      exact.has(path) ||
      files.some((f) => f.startsWith(`${path}/`) || f.endsWith(`/${path}`)) ||
      existsSync(join(root, path));
    const notes = db
      .prepare(
        `SELECT id, text, review FROM items WHERE project = ? AND status = 'active' AND held = 0 AND hidden = 0`,
      )
      .all(String(project.id)) as Row[];
    for (const note of notes) {
      const raw = note.review
        ? (JSON.parse(String(note.review)) as Partial<ReviewFlag> & { kept?: number })
        : null;
      if (raw && !raw.reason && (raw.kept ?? 0) > now) continue;
      // A path whose first folder is not in this repository is more likely ordinary words.
      const paths = pathWords(String(note.text)).filter(
        (p) => surePath(p) || tops.has(p.split('/')[0]!),
      );
      const gone = paths.filter((p) => !present(p));
      if (gone.length) {
        if (raw?.reason === 'missing' && JSON.stringify(raw.paths) === JSON.stringify(gone))
          continue;
        if (missing >= max) continue;
        set.run(
          JSON.stringify({ reason: 'missing', paths: gone, at: now } satisfies ReviewFlag),
          Number(note.id),
        );
        missing++;
      } else if (raw?.reason === 'missing') {
        set.run(null, Number(note.id));
        cleared++;
      }
    }
  }
  return { missing, cleared };
}
/** "Keep": clear the flag and don't flag the note again for 90 days. */
export function keepReviewed(db: Db, id: number, now = Date.now()) {
  db.prepare('UPDATE items SET review = ? WHERE id = ?').run(
    JSON.stringify({ kept: now + KEEP_DAYS * DAY }),
    id,
  );
}
