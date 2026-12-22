// A teammate's page (0.35, STEP3 A8): the teams you share, what they shared where you both read, and the
// areas they know. All of it is what this computer has already, by name and date. It counts nothing
// about a person and says nothing of when they were last at work.
import { toItem, type Row } from '@mypi/memory';
import {
  isPlainId,
  keyKind,
  pathWords,
  serverText,
  surePath,
  UserError,
  type KnownArea,
  type PersonView,
  type TeamProjectView,
  type ThreadPeople,
} from '@mypi/shared';
import { teamProjects } from './drafts.js';
import type { TeamSync } from './sync.js';

/** What the page lists at most. A project's Knowledge has the rest. */
const NOTES = 8;
const AREAS = 12;
const MEMBERS_MS = 60_000;
const members = new WeakMap<TeamSync, Map<string, { at: number; ids: string[] }>>();
/** Who is in a project, asked at most once a minute; null when the server cannot say now. */
async function membersOf(sync: TeamSync, project: string): Promise<string[] | null> {
  const cache = members.get(sync) ?? new Map<string, { at: number; ids: string[] }>();
  members.set(sync, cache);
  const hit = cache.get(project);
  if (hit && Date.now() - hit.at < MEMBERS_MS && hit.at <= Date.now()) return hit.ids;
  const answer = await sync.api
    ?.get<{ members?: { id?: unknown }[] }>(`projects/${project}`)
    .catch(() => null);
  if (!Array.isArray(answer?.members)) return hit?.ids ?? null;
  const ids = answer.members.map((m) => m?.id).filter(isPlainId);
  cache.set(project, { at: Date.now(), ids });
  return ids;
}
/** `everyone`: the people of your teams (`threadPeople`). */
export async function personView(
  sync: TeamSync,
  everyone: ThreadPeople[],
  id: string,
): Promise<PersonView> {
  const teams = everyone.flatMap(({ team, people }) => {
    const person = people.find((p) => p.id === id);
    return person ? [{ team, person }] : [];
  });
  const [first] = teams;
  if (!first)
    throw new UserError(
      'Nobody by this address is in your teams. They may have left.',
      'People lists who is there now.',
      'NOT_FOUND',
    );
  const { name, you } = first.person;
  if (you) return { id, name, you, teams: [], shared: [], more: false, areas: [] };
  const theirs = (
    sync.db
      .prepare(
        `SELECT i.* FROM items i JOIN team_projects p ON p.project = i.project AND p.personal = 0
         WHERE i.author = ? AND i.kind = 'project' AND i.status IN ('active','pinned')
           AND i.held = 0 AND i.hidden = 0 ORDER BY i.created DESC, i.id DESC`,
      )
      .all(id) as Row[]
  ).map(toItem);
  const wrote = new Set(theirs.map((item) => item.project));
  const places = new Map<string, TeamProjectView>();
  const shown: PersonView['teams'] = [];
  for (const { team, person } of teams) {
    const both: TeamProjectView[] = [];
    await Promise.all(
      teamProjects(sync, team.id, true).map(async (p) => {
        const view = { key: p.remote, name: p.name, scope: p.project };
        const book = keyKind(p.remote) === 'handbook';
        // Without the server: they are where a note of theirs came from.
        const there = book || ((await membersOf(sync, p.id))?.includes(id) ?? wrote.has(p.project));
        if (!there) return;
        places.set(p.project, view);
        if (!book) both.push(view);
      }),
    );
    both.sort((a, b) => a.name.localeCompare(b.name));
    const { on, answers, work } = person;
    shown.push({ team, on, answers, work, projects: both });
  }
  const notes = theirs.filter((item) => item.project && places.has(item.project));
  const areas = new Map<string, KnownArea>();
  for (const item of notes) {
    const rule = item.type === 'convention' && !!item.paths?.length;
    const project = places.get(item.project!)!;
    for (const path of rule ? item.paths! : pathWords(item.text).filter(surePath)) {
      const key = `${project.key} ${path}`;
      // The newest note that names it. A rule for the place says more than a mention of it.
      if (!areas.has(key) || (rule && !areas.get(key)!.rule))
        areas.set(key, { path, project, rule, note: item.id, text: item.text });
    }
  }
  return {
    id,
    name,
    you,
    teams: shown,
    shared: notes.slice(0, NOTES).map((item) => ({
      id: item.id,
      type: item.type,
      text: item.text,
      at: item.created,
      project: places.get(item.project!)!,
    })),
    more: notes.length > NOTES,
    areas: [...areas.values()]
      .sort((a, b) => a.path.localeCompare(b.path) || a.project.name.localeCompare(b.project.name))
      .slice(0, AREAS),
  };
}
