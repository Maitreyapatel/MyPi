import { UserError } from '@mypi/shared';
import type { Db, Row } from './db.js';

/**
 * Whether MyPi posts evidence to a project's pull requests (0.33, STEP1 E4): the person is asked
 * once for each project, and the answer is kept here. Nothing is posted before there is one.
 */
export const EVIDENCE_POSTS = ['always', 'ask', 'never'] as const;
export type EvidencePost = (typeof EVIDENCE_POSTS)[number];
const isPost = (value: unknown): value is EvidencePost =>
  (EVIDENCE_POSTS as readonly unknown[]).includes(value);

/** The person's answer for this project, or null when they were never asked. */
export function evidenceChoice(db: Db, project: string): EvidencePost | null {
  const row = db.prepare('SELECT post FROM evidence_choices WHERE project = ?').get(project) as
    | Row
    | undefined;
  return isPost(row?.post) ? row.post : null;
}
/** Keep the person's answer for this project. A later answer replaces it. */
export function setEvidenceChoice(db: Db, project: string, post: EvidencePost, at = Date.now()) {
  if (!isPost(post))
    throw new UserError(`"${String(post)}" is not a choice.`, 'Use always, ask or never.');
  db.prepare(
    `INSERT INTO evidence_choices(project, post, at) VALUES (?, ?, ?)
     ON CONFLICT(project) DO UPDATE SET post = excluded.post, at = excluded.at`,
  ).run(project, post, at);
}
/** The projects with an answer of their own (0.33: Settings lists them). */
export function chosenProjects(db: Db): string[] {
  return (db.prepare('SELECT project FROM evidence_choices ORDER BY project').all() as Row[]).map(
    (row) => String(row.project),
  );
}
