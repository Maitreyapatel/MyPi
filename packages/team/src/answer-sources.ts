// What your MyPi may use for a teammate (0.35, STEP3 A2, A3, A4). This file is the privacy boundary:
// it says which notes and session summaries a model may read, before any model reads anything. What
// is not on a list made here is never searched and never sent.
//
// Both lists start empty and only add. The conditions on a single note are in `agent.ts`
// (`sharedNotes`, `sharedBy`, `opens`, `openNotes`, `openSummaries`), and are not written again
// here. A value nobody knows (a newer MyPi's rule, a field that is missing) adds nothing.
import type { Row } from '@mypi/memory';
import { EVERYONE, findSecret, forTeam, isPlainId, keyKind, serverText } from '@mypi/shared';
import {
  knownTeams,
  knowsEveryRule,
  openNotes,
  opens,
  openSummaries,
  rulesFor,
  sharedBy,
  sharedNotes,
  useOf,
} from './agent.js';
import { learnedAt } from './apply.js';
import type { TeamSync } from './sync.js';

/**
 * Why a note may be in an answer. `shared`: the asker can read it in its project. `team`: you give
 * the project's shared notes to anyone in the team. `opened`: only a "who gets more" rule gives it.
 */
export type SourceWhy = 'shared' | 'team' | 'opened';
export interface SourceNote {
  /** The note's id on this computer. It never leaves. */
  id: number;
  why: SourceWhy;
  /** The team's server has it, so its words are those of the team's record, not the copy here. */
  onServer: boolean;
}
export interface AnswerSources {
  /** Your page may be used. False: your MyPi answers nobody in this team, and nothing is listed. */
  page: boolean;
  notes: SourceNote[];
  summaries: { id: number; why: 'opened' }[];
}
/** Your MyPi is on in this team, you are in it, and this MyPi understands every rule you made. */
const ready = (sync: TeamSync, team: string) =>
  rulesFor(sync, team).on && knownTeams(sync).some((t) => t.id === team) && knowsEveryRule(sync);

/**
 * What an answer that goes by itself may hold, for one asker (STEP3 A2). `reads` is the server's
 * list of the projects of this team that the asker can read, by the server's ids. It comes with the
 * question and is never worked out here.
 */
export function answerSources(
  sync: TeamSync,
  { team, asker, reads }: { team: string; asker: string; reads: readonly string[] },
): AnswerSources {
  const notes = new Map<number, SourceNote>();
  const summaries = new Set<number>();
  const rules = rulesFor(sync, team);
  const aTeammate = isPlainId(asker) && asker !== sync.me && asker !== EVERYONE;
  if (!ready(sync, team) || !rules.answers || !aTeammate)
    return { page: false, notes: [], summaries: [] };
  // The first reason stays, so the widest circle a note is in goes first.
  const add = (ids: number[], why: SourceWhy, onServer: boolean) => {
    for (const id of ids) if (!notes.has(id)) notes.set(id, { id, why, onServer });
  };
  // Only a list is a list: a text would say yes to a part of itself.
  const readable = new Set(Array.isArray(reads) ? reads : []);
  const canRead = (key: string) => rules.projects.some((p) => p.key === key && readable.has(p.id));

  for (const project of rules.projects) {
    const shared = () => sharedNotes(sync, project.key);
    if (project.use === 'people' && canRead(project.key)) add(shared(), 'shared', true);
    if (project.use === 'team') add(shared(), canRead(project.key) ? 'shared' : 'team', true);
  }
  for (const rule of rules.allow) {
    const forThem = rule.person === asker || (rule.person === EVERYONE && canRead(rule.project));
    if (!forThem) continue;
    add(sharedBy(sync, rule), canRead(rule.project) ? 'shared' : 'opened', true);
    const opened = opens(sync, rule);
    add(
      [...opened.notes, ...opened.about].map((n) => n.id),
      'opened',
      false,
    );
    for (const summary of opened.summaries) summaries.add(summary.id);
  }
  return {
    page: true,
    notes: [...notes.values()],
    summaries: [...summaries].map((id) => ({ id, why: 'opened' })),
  };
}

/**
 * Whether an answer that goes by itself may name a project of this team: the asker reads it, or your
 * rules give them something of it. To anyone else its name would say that there is such a project.
 */
export function mayName(
  sync: TeamSync,
  { team, asker, reads }: { team: string; asker: string; reads: readonly string[] },
  key: string,
): boolean {
  const rules = rulesFor(sync, team);
  const project = rules.projects.find((p) => p.key === key);
  if (!project || project.use === 'never') return false;
  if (Array.isArray(reads) && reads.includes(project.id)) return true;
  return (
    project.use === 'team' ||
    rules.allow.some((r) => r.project === key && r.person === asker && (r.notes || r.about))
  );
}

export interface DraftSources {
  /** False: there is no draft in this team, and nothing is listed. */
  page: boolean;
  /** `private`: teammates do not have it, or it still waits there for an OK. */
  notes: { id: number; private: boolean }[];
  /** Always private. */
  summaries: { id: number }[];
}
/**
 * What a draft for you may use (STEP3 A3): your notes and session summaries of this team's projects
 * and of your private workspace, and notes about you. A draft stays on this computer until you send
 * it. Even so: nothing of another team, of a project set to never, or kept on this computer only.
 */
export function draftSources(sync: TeamSync, { team }: { team: string }): DraftSources {
  const found: DraftSources = { page: false, notes: [], summaries: [] };
  if (!ready(sync, team)) return found;
  found.page = true;
  const own = sync
    .allProjects()
    .filter((p) => p.personal && keyKind(p.remote) !== 'me')
    .map((p) => ({ key: p.remote, project: p.project, use: useOf(sync, p.remote) }));
  for (const { key, project, use } of [...rulesFor(sync, team).projects, ...own]) {
    if (use !== 'people' && use !== 'team' && use !== 'ask') continue;
    const shared = new Set(sharedNotes(sync, key));
    for (const { id } of openNotes(sync, project, 'private'))
      found.notes.push({ id, private: !shared.has(id) });
    for (const { id } of openSummaries(sync, project)) found.summaries.push({ id });
  }
  for (const { id } of openNotes(sync, null, 'private')) found.notes.push({ id, private: true });
  return found;
}

/**
 * What a run for a teammate's request may recall (STEP3 A9): the notes its project's team has, yours and
 * your teammates', and those of the team's handbook, by their ids here. No note about you, none you keep
 * from the team, none still on its way there, and no session summary. Nothing for a project no team has.
 */
export function runNotes(sync: TeamSync, project: string | null): Set<number> {
  const team = sync.teamOf(project);
  if (!team || team.personal || keyKind(String(team.remote)) === 'me') return new Set();
  const book = `handbook:${String(team.workspace)}`;
  const places = sync
    .allProjects()
    .filter((p) => !p.personal && (p.project === project || p.remote === book));
  const theirs = sync.db.prepare(
    `SELECT i.id, i.text FROM items i
     JOIN team_projects p ON p.project = i.project AND p.remote = ? AND p.personal = 0
     JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid AND r.team = p.id
       AND r.deleted = 0 AND r.version > 0
     WHERE i.kind = 'project' AND i.author IS NOT NULL AND i.status IN ('active','pinned')
       AND i.hidden = 0 AND i.held = 0`,
  );
  return new Set(
    places.flatMap(({ remote }) => [
      ...sharedNotes(sync, remote),
      ...(theirs.all(remote) as Row[])
        .filter((row) => !findSecret(String(row.text)))
        .map((row) => Number(row.id)),
    ]),
  );
}

/** A note's words for a model, and what a source under an answer says of a shared one. */
export interface NoteWords {
  uid: string;
  text: string;
  /** The name of the team's project it is in. Null for a note of no team's project. */
  project: string | null;
  /** When it was learned. */
  at: number;
}
/**
 * The words of a listed note. With `onServer` they are those of the team's record, which teammates
 * already have: the copy here may say more. Else they are the note's own, with home folders as `~`.
 * Null when they cannot be had, or hold a secret.
 */
export function noteWords(
  sync: TeamSync,
  { id, onServer }: Pick<SourceNote, 'id' | 'onServer'>,
): NoteWords | null {
  const row = sync.db
    .prepare(
      `SELECT i.uid, i.text, i.created, r.data, r.created AS first,
         CASE WHEN p.personal = 0 THEN p.name END AS project
       FROM items i LEFT JOIN team_projects p ON p.project = i.project
       LEFT JOIN team_records r ON r.kind = 'note' AND r.uid = i.uid AND r.team = p.id
         AND r.deleted = 0 AND r.version > 0
       WHERE i.id = ?`,
    )
    .get(id) as Row | undefined;
  if (!row || (onServer && row.data == null)) return null;
  const data = onServer ? (JSON.parse(String(row.data)) as Record<string, unknown>) : null;
  const text = data ? data.text : forTeam(String(row.text));
  if (typeof text !== 'string' || !text.trim() || findSecret(text)) return null;
  return {
    uid: String(row.uid),
    text,
    project: serverText(row.project) || null,
    at: data ? learnedAt({ data, created: Number(row.first) }) : Number(row.created),
  };
}
