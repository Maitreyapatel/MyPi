// A chat whose words end with a team (0.35): with the lead of a run the team gets, or one that sets up such
// a run. It writes the run's spec, plan, directions and playbook, so it reads what the run may read: the
// notes the team has, and the runs the team gets. Code gives it no more than that. An instruction to a
// model could not hold it (STEP3 A4).
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { UserError, type MemoryItem, type PageContext, type TaskView } from '@mypi/shared';
import {
  applyMemory,
  batchFor,
  noteLine,
  toolText,
  type MemoryToolDeps,
  type TurnEnv,
} from './tools-memory.js';
import type { Call } from './tools-research.js';

export interface TeamOnly {
  /** Which team: the chat keeps it. One that began to read more may not go on. */
  team: string;
  /** The project, by its id here and by the one its team's server knows. */
  scope: string | null;
  project: string | null;
  /** The notes this team has that fit a query. */
  search: (query: string) => Promise<MemoryItem[]>;
  /** One note this team has, in the words it has; null for any other. */
  note: (id: number) => MemoryItem | null;
  /** Whether the team gets what this run says. */
  run: (name: string) => boolean;
}

const refuse = (what: string) =>
  new UserError(`${what} may hold what the team does not have, so this chat cannot read it.`);
const SAVING = ['save', 'edit', 'pin', 'unpin', 'forget'] as const;
/** The `memory` tool of such a chat: search, read one, and the changes a person asks for. */
export function teamMemoryTool(deps: MemoryToolDeps, only: TeamOnly, env: () => TurnEnv) {
  return defineTool({
    name: 'memory',
    label: 'Memory',
    description:
      'The notes the team of this project has. Read: search {query}, get {id}. ' +
      'Change (undoable): save {text, type?} (a note of the project, which the team gets), ' +
      'edit {id, text}, pin {id}, unpin {id}, forget {ids}. ' +
      "The owner's private notes are not here: the team gets what this run says.",
    parameters: Type.Object({
      op: Type.Union(['search', 'get', ...SAVING].map((o) => Type.Literal(o))),
      query: Type.Optional(Type.String()),
      id: Type.Optional(Type.Number()),
      ids: Type.Optional(Type.Array(Type.Number(), { maxItems: 50 })),
      text: Type.Optional(Type.String({ maxLength: 600 })),
      type: Type.Optional(Type.String()),
    }),
    async execute(_call, p) {
      const known = (id: number | undefined) => {
        const note = id === undefined ? null : only.note(id);
        if (!note) throw new UserError(`The team has no note ${id ?? '(give the id)'}.`);
        return note;
      };
      if (p.op === 'search') {
        const found = await only.search(p.query ?? '');
        return toolText(found.length ? found.map(noteLine).join('\n') : 'No matching notes.');
      }
      if (p.op === 'get') return toolText(noteLine(known(p.id)));
      for (const id of p.ids?.length ? p.ids : p.op === 'save' ? [] : [p.id]) known(id);
      const e = env();
      const done = applyMemory(deps, { ...p, scope: only.scope ?? undefined }, batchFor(e));
      e.actions.record({
        chat: e.chat,
        turn: e.turn,
        kind: `memory.${p.op}`,
        summary: done.summary,
        status: 'done',
        undo: done.undo,
      });
      return toolText(`${done.summary}. (Undoable.)`);
    },
  }) as unknown as ToolDefinition;
}

/** Runs by route: these read one run, and these write in one. */
const READS_RUN = new Set(['/research/get', '/research/snapshot', '/research/report']);
const WRITES_RUN =
  /^\/research\/(note|note\/retire|plan|mode|agents|pause|resume|budget|stop|remove|start|launch)$/;
/** The routes behind the chat's tools, as far as they tell nothing the team does not have. */
export const teamCall =
  (call: Call, only: TeamOnly): Call =>
  async (route, body) => {
    if (route === '/research/list') {
      const { tasks } = (await call(route, body)) as { tasks: TaskView[] };
      return { tasks: tasks.filter((task) => only.run(task.id)) };
    }
    if (READS_RUN.has(route)) {
      if (!only.run(String(body.task ?? ''))) throw refuse('That run');
      return call(route, body);
    }
    if (route === '/team/runs')
      return ((await call(route, body)) as { team?: string }[]).filter(
        (run) => run.team === only.project,
      );
    if (WRITES_RUN.test(route)) return call(route, body);
    throw refuse('That');
  };
/** What such a chat may draw: numbers of runs the team gets. */
export function mayShow(only: TeamOnly, source: string, runs: (string | undefined)[]) {
  if (source.startsWith('notes_')) throw refuse('That');
  if (source !== 'table' && !runs.every((run) => run === undefined || only.run(run)))
    throw refuse('That run');
}
const PAGES = new Set(['run', 'note', 'new', 'home', 'help', 'team', 'people', 'settings']);
/** What such a chat may open. A project's topics have names a model made from all its notes. */
export function mayOpen(page: unknown) {
  if (!PAGES.has(String(page))) throw refuse('That page');
}
/** The person's page, for the model: what they selected elsewhere may be of a private note. */
export function teamPage(page: PageContext): PageContext {
  if (['run', 'setup', 'new'].includes(page.page)) return page;
  return { page: 'home' };
}
