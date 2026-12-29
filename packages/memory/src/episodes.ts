import { redact, truncate, type Episode } from '@mypi/shared';
import type { Db, Row } from './db.js';

export interface EpisodeInput {
  project: string | null;
  session: string;
  source: Episode['source'];
  started?: number | null;
  ended?: number | null;
  goal?: string | null;
  summary: string;
  decisions?: string[];
  openThreads?: string[];
  nextStep?: string | null;
}
const bullets = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)]|\[[ x]\])\s*/i, '').trim())
    .filter((line) => line && !line.startsWith('#'));

/** Parse Pi's structured compaction summary (## Goal / ## Key Decisions / ## Next Steps …). */
export function parseCompactionSummary(
  summary: string,
): Pick<EpisodeInput, 'goal' | 'decisions' | 'openThreads' | 'nextStep'> {
  const sections = new Map<string, string>();
  let current = '';
  for (const line of summary.split('\n')) {
    const heading = /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1]!.toLowerCase();
      sections.set(current, '');
    } else if (current) sections.set(current, `${sections.get(current)}${line}\n`);
  }
  const find = (...names: string[]) => {
    for (const [key, value] of sections) if (names.some((name) => key.includes(name))) return value;
    return '';
  };
  const goal = bullets(find('goal')).join(' ');
  const next = bullets(find('next step'));
  return {
    goal: goal ? truncate(goal, 300) : null,
    decisions: bullets(find('decision'))
      .slice(0, 8)
      .map((d) => truncate(d, 200)),
    openThreads: [...bullets(find('in progress')), ...bullets(find('blocked'))]
      .slice(0, 6)
      .map((d) => truncate(d, 200)),
    nextStep: next[0] ? truncate(next[0], 300) : null,
  };
}
export function addEpisode(db: Db, input: EpisodeInput): number | null {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO episodes(project, session, source, started, ended, goal, summary, decisions, open_threads, next_step)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.project,
      input.session,
      input.source,
      input.started ?? null,
      input.ended ?? null,
      input.goal ? redact(input.goal) : null,
      truncate(redact(input.summary), 4000),
      JSON.stringify((input.decisions ?? []).map(redact)),
      JSON.stringify((input.openThreads ?? []).map(redact)),
      input.nextStep ? redact(input.nextStep) : null,
    );
  return result.changes ? Number(result.lastInsertRowid) : null;
}
/** A session summary as it travels to your other computers (your `me:` project, API 3). */
export interface SyncedEpisode {
  uid: string;
  project: string | null;
  session: string;
  source: Episode['source'];
  started: number | null;
  ended: number | null;
  goal: string | null;
  summary: string;
  decisions: string[];
  openThreads: string[];
  nextStep: string | null;
}
const list = (value: unknown) => {
  try {
    const parsed = JSON.parse(String(value ?? '[]')) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};
/** Summaries written here that have not gone to your other computers yet. */
export function pendingEpisodes(db: Db, limit = 100): (SyncedEpisode & { id: number })[] {
  // Only those that may go: a hundred of a project that does not sync would hold up all others. A session that
  // began before its project was merged still names the old one.
  return (
    db
      .prepare(
        `WITH RECURSIVE syncs(id) AS (SELECT project FROM team_projects
           UNION SELECT p.id FROM projects p JOIN syncs s ON p.merged_into = s.id)
         SELECT * FROM episodes WHERE share = 'local' AND uid IS NOT NULL
           AND (project IS NULL OR project IN (SELECT id FROM syncs)) ORDER BY id LIMIT ?`,
      )
      .all(limit) as Row[]
  ).map((r) => ({
    id: Number(r.id),
    uid: String(r.uid),
    project: (r.project as string | null) ?? null,
    session: String(r.session),
    source: String(r.source) as Episode['source'],
    started: r.started == null ? null : Number(r.started),
    ended: r.ended == null ? null : Number(r.ended),
    goal: (r.goal as string | null) ?? null,
    summary: String(r.summary),
    decisions: list(r.decisions),
    openThreads: list(r.open_threads),
    nextStep: (r.next_step as string | null) ?? null,
  }));
}
export function setEpisodeShare(
  db: Db,
  uid: string,
  share: 'local' | 'pending' | 'shared' | 'blocked',
) {
  db.prepare('UPDATE episodes SET share = ? WHERE uid = ?').run(share, uid);
}
/** A summary from your other computer: stored once, found by recall like your own. */
export function applyRemoteEpisode(db: Db, episode: SyncedEpisode | null, uid: string): boolean {
  if (!episode)
    return Number(db.prepare('DELETE FROM episodes WHERE uid = ?').run(uid).changes) > 0;
  const known = db.prepare('SELECT id FROM episodes WHERE uid = ?').get(uid) as Row | undefined;
  if (known) return false;
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO episodes(uid, project, session, source, started, ended, goal, summary,
         decisions, open_threads, next_step, share) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'shared')`,
    )
    .run(
      uid,
      episode.project,
      episode.session,
      episode.source,
      episode.started,
      episode.ended,
      episode.goal,
      truncate(episode.summary, 4000),
      JSON.stringify(episode.decisions.slice(0, 40)),
      JSON.stringify(episode.openThreads.slice(0, 40)),
      episode.nextStep,
    );
  return Number(result.changes) > 0;
}
export function episodeCount(db: Db): number {
  return Number((db.prepare('SELECT count(*) AS n FROM episodes').get() as Row).n);
}
