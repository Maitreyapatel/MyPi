// What a run reads of your notes, held where the notes are given out (0.35). The team gets the result of a
// run in its project, so that run is given the notes the team has (`runNotes`) and no other: not one you
// keep, none about you, none still on its way there, no session summary. The same goes for a chat whose
// words end in such a run: with its lead, and the one that sets a run up. A run you marked private reads
// everything, and the team gets nothing of it, its lessons neither. In your private workspace, and in a
// project that syncs nowhere, nothing is held back.
import { findScope, type TeamOnly } from '@mypi/assistant';
import type { Row } from '@mypi/memory';
import {
  readsOnlyTeam,
  readsTeam,
  recallOf,
  repeats,
  teamOfRun,
  type TaskRecord,
  type TaskStore,
} from '@mypi/research';
import {
  findSecret,
  isOtherAgent,
  runSessionId,
  UserError,
  type ChatView,
  type MemoryItem,
} from '@mypi/shared';
import { noteWords, runNotes, type TeamSync } from '@mypi/team';
import type { DaemonContext } from './main.js';

type Runs = Pick<TaskStore, 'get' | 'find'>;
/** The notes a project's team has, searched: yours in the words the team has, since the copy here may say more. */
async function searchTeam(
  memory: DaemonContext['memory'],
  sync: TeamSync,
  query: string,
  options: { project: string | null; session?: string; limit?: number },
): Promise<MemoryItem[]> {
  const { items } = await memory.search(query, {
    ...(options.project ? { project: options.project } : {}),
    only: runNotes(sync, options.project),
    limit: options.limit ?? 8,
    ...(options.session ? { session: options.session } : {}),
  });
  return items.flatMap((item) => asTheTeam(sync, item) ?? []);
}
function asTheTeam(sync: TeamSync, item: MemoryItem): MemoryItem | null {
  const words = item.author ? item : noteWords(sync, { id: item.id, onServer: true });
  return words && !findSecret(words.text) ? { ...item, text: words.text } : null;
}

/** The run's words go to its project's team. */
const teamGets = (d: Pick<DaemonContext, 'memory'>, run: TaskRecord | undefined) =>
  !!run && recallOf(d.memory.db, run) === 'team';
/**
 * An agent of yours tells a run something, and it may have read all your notes. What it says may not be a
 * copy of one the run's team does not have: about you, kept from the team, or not shared yet.
 */
function refuseCopy(sync: TeamSync, project: string, text: string) {
  const kept = sync.db
    .prepare(
      `SELECT text FROM items WHERE author IS NULL AND status IN ('active','pinned')
       AND (kind = 'profile' OR (project = ? AND (private_to = 'me' OR share IN ('private', 'local', 'blocked'))))`,
    )
    .all(project) as Row[];
  if (kept.some((note) => repeats(text, String(note.text))))
    throw new UserError(
      'That repeats a note that the person’s team does not have, and the team gets what this run says.',
      'Say it without that, or ask the person to type it themselves.',
      'BAD_REQUEST',
    );
}

/** Give each run what it may read. After the routes of memory and of the team are there. */
export function runReads(d: Pick<DaemonContext, 'routes' | 'memory'>, sync: TeamSync, store: Runs) {
  const { routes, memory } = d;
  const prefix = runSessionId('');
  const runOf = (id: unknown) =>
    typeof id === 'string' && id.startsWith(prefix)
      ? store.get(id.slice(prefix.length))
      : undefined;
  /** The run of a session, when it may read only what its team has. */
  const limited = (session: unknown) => {
    const run = runOf(session);
    return run && readsOnlyTeam(memory.db, run) ? run : null;
  };
  const search = routes.get('/memory/search')!;
  routes.set('/memory/search', async (b) => {
    const run = limited(b.session);
    if (!run) return search(b);
    const { project } = run;
    const session = String(b.session);
    const items = await searchTeam(memory, sync, String(b.query ?? ''), { project, session });
    return { items, archive: [] };
  });
  const rules = routes.get('/rules/lane');
  if (rules)
    routes.set('/rules/lane', async (b) => {
      const run = limited(b.session);
      const said = (await rules(b)) as { text: string | null; rules: string[] };
      if (!run || !said.text) return said;
      const only = runNotes(sync, run.project);
      const lines = said.text.split('\n').filter((line) => {
        const id = /^- \[m:(\d+)\]/.exec(line)?.[1];
        return id !== undefined && only.has(Number(id));
      });
      return { ...said, text: lines.join('\n') || null };
    });
  // What a run learned goes where its result goes: a lesson of one the team gets nothing of is kept from it.
  const save = routes.get('/memory/save');
  if (save)
    routes.set('/memory/save', async (b) => {
      const run = runOf(b.source);
      const recall = run && recallOf(memory.db, run);
      return save(recall && recall !== 'team' ? { ...b, kept: 'me' } : b);
    });
  const told = (route: string, run: (b: Record<string, unknown>) => TaskRecord | undefined) => {
    const inner = routes.get(route);
    if (!inner) return;
    routes.set(route, (b) => {
      const to = isOtherAgent(b.agent) || isOtherAgent(b.via) ? run(b) : undefined;
      if (to && teamGets(d, to)) refuseCopy(sync, to.project!, String(b.text ?? b.answer ?? ''));
      return inner(b);
    });
  };
  told('/research/note', (b) => store.find(String(b.task ?? '')));
  told('/research/answer', (b) => {
    const asked = memory.db
      .prepare('SELECT task FROM questions WHERE id = ?')
      .get(Number(b.question ?? 0)) as Row | undefined;
    return asked && store.get(String(asked.task));
  });
}

/** What the chats ask of this (chat.ts). */
export interface RunReads {
  /** What a chat reads that writes for a run whose team gets the result; null: everything. */
  chat: (chat: Pick<ChatView, 'scope' | 'ref' | 'private'>) => TeamOnly | null;
  /** An agent of yours starts a run with this spec: refused when it copies a note that the team does not have. */
  start: (repo: string, spec: string) => void;
  /** Whether a team gets what is said to this run, or to a new one in this folder or project. */
  toTeam: (where: { run: string } | { repo: string }) => boolean;
}
export function chatReads(d: Pick<DaemonContext, 'memory'>, sync: TeamSync, store: Runs): RunReads {
  const { memory } = d;
  const only = (scope: string | null): TeamOnly => {
    const team = teamOfRun(memory.db, scope);
    return {
      team: readsTeam(team?.workspace ?? null),
      scope,
      project: team?.id ?? null,
      search: (query) => searchTeam(memory, sync, query, { project: scope, limit: 12 }),
      note: (id) => {
        const item = runNotes(sync, scope).has(id) ? memory.items.get(id) : undefined;
        return item ? asTheTeam(sync, item) : null;
      },
      run: (name) => {
        const run = store.find(name);
        return !!run && run.project === scope && teamGets(d, run);
      },
    };
  };
  return {
    chat({ scope, ref, private: isPrivate }) {
      if (scope === 'run') {
        const run = ref ? store.get(ref) : undefined;
        return run && readsOnlyTeam(memory.db, run) ? only(run.project) : null;
      }
      if (scope !== 'setup' || !ref || isPrivate) return null;
      const project = memory.project(ref).id;
      return teamOfRun(memory.db, project) ? only(project) : null;
    },
    start(repo, spec) {
      const project = memory.project(repo).id;
      if (teamOfRun(memory.db, project)) refuseCopy(sync, project, spec);
    },
    toTeam(where) {
      if ('run' in where) return teamGets(d, store.find(where.run));
      const named = where.repo.startsWith('/')
        ? memory.project(where.repo).id
        : findScope(memory.db, where.repo).scope;
      return teamOfRun(memory.db, named) !== null;
    },
  };
}
