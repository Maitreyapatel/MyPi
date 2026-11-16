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
export function episodeCount(db: Db): number {
  return Number((db.prepare('SELECT count(*) AS n FROM episodes').get() as Row).n);
}
