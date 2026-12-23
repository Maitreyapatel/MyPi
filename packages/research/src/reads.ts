// What a run may read of its person's notes (0.35). A team gets the goal, tries, findings, playbook and
// report of a run in its project, and anything a model has read it can be led to repeat. So such a run reads
// only what the team has: the background service gives it those notes and no other (run-reads.ts there),
// and no team gets the result of a run that read more. A run marked private reads everything, as does a
// run in your private workspace or in a project that syncs nowhere.
import type { DatabaseSync } from 'node:sqlite';
import { getMeta, type RunRecall } from '@mypi/shared';

type Row = Record<string, unknown>;
/** It reads everything. */
export const READS_ALL = 'all';
/** It reads only what this team has. */
export const readsTeam = (workspace: string | null) => `team:${workspace ?? ''}`;

/** The project on the server and its team, for a project here that a team has; null for any other. */
export function teamOfRun(
  db: DatabaseSync,
  project: string | null | undefined,
): { id: string; workspace: string | null } | null {
  const row = project
    ? (db
        .prepare(
          `SELECT id, workspace FROM team_projects WHERE project = ? AND personal = 0
           AND remote NOT LIKE 'me:%' AND remote NOT LIKE 'handbook:%'`,
        )
        .get(project) as Row | undefined)
    : undefined;
  return row
    ? { id: String(row.id), workspace: row.workspace == null ? null : String(row.workspace) }
    : null;
}
/** What a run that starts now in this project reads, as it is kept with it from its beginning. */
export const readsOf = (db: DatabaseSync, project: string | null, isPrivate: boolean) => {
  const team = isPrivate ? null : teamOfRun(db, project);
  return team ? readsTeam(team.workspace) : READS_ALL;
};

/** A run, as far as this file asks. */
export interface Reader {
  id: string;
  project: string | null;
  private?: boolean;
  reads: string | null;
  request?: string | null;
}
/** Your id, which the uid of your run's record begins with. */
const me = (db: DatabaseSync) => getMeta<string>(db, 'team.me') ?? '';
/** The team's project has the result of this run of yours. */
const teamHas = (db: DatabaseSync, team: string, task: string) =>
  !!db
    .prepare(
      `SELECT 1 FROM team_records WHERE kind = 'run' AND team = ? AND uid = ? AND deleted = 0
       AND version > 0`,
    )
    .get(team, `${me(db)}:${task}`);

/**
 * How a run in a team's project stands to that team; null for a run in any other project.
 * - `team`: it reads only what the team has, and the team gets its result.
 * - `private`: you marked it private. It reads everything, and the team gets nothing of it.
 * - `before`: it began before that held for it (its project was not the team's yet, or its MyPi was
 *   older), so it may have read more. The team gets nothing of it either.
 */
export function recallOf(db: DatabaseSync, run: Reader): RunRecall | null {
  const team = teamOfRun(db, run.project);
  if (!team) return null;
  if (run.private) return 'private';
  if (run.reads === readsTeam(team.workspace)) return 'team';
  // From before 0.35: what the team has of it already is no news to it.
  return run.reads === null && teamHas(db, team.id, run.id) ? 'team' : 'before';
}
/**
 * Whether a run is given only the notes its team has. That also holds for one from before 0.35, from now
 * on. One that began to read everything goes on so: the team gets nothing of it.
 */
export const readsOnlyTeam = (db: DatabaseSync, run: Reader): boolean =>
  !!run.request ||
  (run.reads ?? '').startsWith('team:') ||
  (!run.private && run.reads === null && teamOfRun(db, run.project) !== null);

/**
 * The runs whose tries this run may read, as a condition on `tried`: all, or those the team has. Of your
 * own these are the ones that read no more than the team has, and those whose result it got.
 */
export function triedFilter(
  db: DatabaseSync,
  run: Reader,
): { sql: string; values: (string | null)[] } {
  if (!readsOnlyTeam(db, run)) return { sql: '1', values: [] };
  const team = teamOfRun(db, run.project);
  if (!team) return { sql: '0', values: [] };
  return {
    sql: `(EXISTS (SELECT 1 FROM team_records r WHERE r.kind = 'run' AND r.team = ? AND r.deleted = 0
             AND r.version > 0 AND r.uid = CASE origin WHEN '' THEN ? || ':' || tried.task ELSE origin END)
           OR (origin = '' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = tried.task AND t.private = 0
             AND t.reads = ?)))`,
    values: [team.id, me(db), readsTeam(team.workspace)],
  };
}
