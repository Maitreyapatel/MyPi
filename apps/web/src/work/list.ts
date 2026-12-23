// The Work list's rows (0.29): runs and sessions as one list, newest activity first, and its
// filters. From 0.31 the watches of this computer too. Pure, with no host and no store, so MyPi
// Cloud can build the same list from its own data. Types only from @mypi/shared, and the words by
// relative path, as in shell/model.ts.
import type {
  ResearchKind,
  SessionAgent,
  SessionView,
  TaskView,
  WatchView,
  WorkFilter,
  WorkKind,
} from '@mypi/shared';
import {
  askedForBy,
  runState,
  sessionState,
  STATE_WORDS,
  startToBest,
  watchState,
  type Word,
} from '../../../../packages/shared/src/words.js';
import { AGENT_NAME, agentOf } from '../sessions/agents.js';
import { RUN_KIND, runProgress, sessionProgress } from '../today/feed.js';
import { pct } from '../util.js';
import { watchProgress } from '../watch/model.js';

/** A row's project: its name, and its id and folder on the computer that has it, when known. */
export interface WorkProject {
  name: string;
  scope?: string;
  root?: string | null;
}
/**
 * One run, session or watch in the list. `run` is a run whose kind is not known (a teammate's).
 */
export interface WorkRow {
  /** `run:<task>`, `session:<id>`, `watch:<id>` (0.31), or `team:<uid>` for a teammate's run. */
  id: string;
  kind: ResearchKind | 'run' | 'session' | 'watch';
  title: string;
  /** The page that has it. A teammate's run at work has none: its row has what you can do. */
  href?: string;
  project?: WorkProject;
  /** The coding agent that does the work, when known. */
  agent?: SessionAgent;
  /** A teammate's run: whose it is. */
  by?: string;
  /** Work a teammate asked for (0.35): "Asked for by Ann". */
  asked?: string;
  /** Its state, in the words of words.ts. */
  word: Word & { reason?: string | null };
  /** One line: how far a run got, what a session last did, or a watch's values. */
  progress: string;
  /** When it was last active. A run at work, or one that waits for the person, is active now. */
  at: number;
}
/** What the page calls each kind of row. */
export const ROW_KIND: Record<WorkRow['kind'], string> = {
  ...RUN_KIND,
  run: 'Run',
  session: 'Session',
  watch: 'Watch',
};
/**
 * The kind filter's choices, in the order the page lists them. "All runs" and the run kinds leave
 * the watches out; the list with no kind chosen has them.
 */
export const WORK_KINDS: readonly [WorkKind, string][] = [
  ['runs', 'All runs'],
  ['optimize', RUN_KIND.optimize],
  ['build', RUN_KIND.build],
  ['explore', RUN_KIND.explore],
  ['watches', 'Watches'],
  ['sessions', 'Sessions'],
];
export { AGENT_NAME, STATE_WORDS };

const enc = encodeURIComponent;
/** The agent a model's work runs in: Claude Code or Codex for `claude-code/…` and `codex/…`. */
const agentOfModel = (model: string | null | undefined): SessionAgent | undefined => {
  if (!model) return undefined;
  const who = model.split('/')[0];
  return who === 'claude-code' || who === 'codex' ? who : 'pi';
};
/**
 * A run of this computer. Its project's name comes with it from 0.29; before, the folder's name
 * stands in. The agent of an older computer's run is known only when a model was chosen for it.
 */
export function runRow(task: TaskView, now = Date.now()): WorkRow {
  const word = runState(task);
  const name = task.projectName ?? task.repo.split('/').filter(Boolean).pop();
  const agent = task.agent ?? agentOfModel(task.model);
  return {
    id: `run:${task.id}`,
    kind: task.kind,
    title: task.name,
    href: `#/research/${enc(task.id)}`,
    ...(name && {
      project: { name, ...(task.project && { scope: task.project }), root: task.repo },
    }),
    ...(agent && { agent }),
    ...(task.request && { asked: askedForBy(task)! }),
    word,
    progress: runProgress(task),
    // At work, or waiting for an answer: nothing in the list is newer than that.
    at:
      word.label === 'running' || word.label === 'needs you'
        ? now
        : (task.ended ?? task.started ?? task.created),
  };
}
const VIA: Partial<Record<SessionView['via'], string>> = {
  dashboard: 'from a browser',
  terminal: 'terminal',
};
/** A coding session of this computer, live or ended. */
export function sessionRow(s: SessionView): WorkRow {
  const where = s.project?.name ?? s.cwd?.split('/').filter(Boolean).pop();
  const last = sessionProgress({
    ...(s.waiting && { waiting: s.waiting }),
    ...(s.live && s.tool ? { tool: s.tool } : {}),
    at: s.activity,
  });
  return {
    id: `session:${s.id}`,
    kind: 'session',
    title: s.title,
    href: `#/sessions/${enc(s.id)}`,
    ...(where && {
      project: {
        name: where,
        ...(s.scope && { scope: s.scope }),
        root: s.project?.root ?? s.cwd,
      },
    }),
    agent: agentOf(s),
    word: sessionState(s),
    progress: [last, VIA[s.via]].filter(Boolean).join(' · '),
    at: s.activity,
  };
}
/**
 * A watch of this computer (0.31): the spec it measures, its state, its values and schedule. It
 * is as recent as its last measurement.
 */
export function watchRow(w: WatchView): WorkRow {
  const name = w.projectName ?? w.repo.split('/').filter(Boolean).pop();
  return {
    id: `watch:${w.id}`,
    kind: 'watch',
    title: w.name,
    href: `#/watch/${enc(w.id)}`,
    ...(name && {
      project: { name, ...(w.project && { scope: w.project }), root: w.repo },
    }),
    word: watchState(w),
    progress: watchProgress(w),
    at: w.lastAt ?? w.created,
  };
}
/** A run at work that the team sees: its uid (`<person>:<task>`), whose, and its team project. */
export interface TeamLive {
  uid: string;
  /** "You" for your own. */
  by: string;
  project: string;
  card: {
    name: string;
    state: string;
    metric: string | null;
    baseline: number | null;
    best: number | null;
    experiments: number;
    /** Its owner lets teammates suggest directions (0.26), and the suggestions used so far. */
    steer?: boolean;
    used?: string[];
  };
}
/** What `team/view` says of the team's runs, as far as the list uses it. */
export interface TeamWork {
  /** Runs at work now, each with the team project it is in. */
  live?: TeamLive[];
  /** Results that were shared, newest first. */
  runs?: {
    uid: string;
    by: string;
    /** The team project it is in. */
    team?: string;
    mine?: boolean;
    at?: number;
    name: string;
    state: string;
    metric: string | null;
    baseline: number | null;
    best: number | null;
    experiments?: number;
    /** The model its agents ran on (`claude-code/opus`), from servers that keep it. */
    agent?: string;
    finished?: number;
  }[];
  projects?: { id: string; name: string }[];
}
/**
 * A metric from a run's start to its best, and the change: "score 1.1968 → 1.1966 (-0.0%)". The two
 * read side by side (0.32), so a best never reads as a different start.
 */
export function metricProgress(
  metric: string,
  baseline: number | null,
  best: number | null,
): string {
  const gain = pct(baseline, best);
  return `${metric} ${startToBest(baseline, best)}${gain && ` (${gain})`}`;
}
/** A teammate's numbers in a line: the tries, then the metric from its start to its best. */
function teamProgress(run: {
  metric: string | null;
  baseline: number | null;
  best: number | null;
  experiments?: number;
}): string {
  return [
    run.experiments === undefined ? '' : `${run.experiments} tries`,
    run.metric && run.best !== null ? metricProgress(run.metric, run.baseline, run.best) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
/** The task of a run the team sees: its uid is `<person>:<task>`. */
export const teamTask = (uid: string) => uid.slice(uid.indexOf(':') + 1);
/**
 * The team's runs, as the team sees them: those at work now, then the shared results, yours
 * among them. A teammate's run at work has no page here; your own opens its page. A shared
 * result opens its page with the team's comments.
 */
export function teamRows(view: TeamWork, now = Date.now()): WorkRow[] {
  const projects = new Map((view.projects ?? []).map((p) => [p.id, p.name]));
  const live = (view.live ?? []).map((c): WorkRow => {
    const name = projects.get(c.project);
    return {
      id: `team:${c.uid}`,
      kind: 'run',
      title: c.card.name,
      ...(c.by === 'You' && { href: `#/research/${enc(teamTask(c.uid))}` }),
      ...(name && { project: { name } }),
      by: c.by,
      word: runState(c.card),
      progress: teamProgress(c.card),
      at: now,
    };
  });
  const at = new Set(live.map((row) => row.id));
  const results = (view.runs ?? [])
    .filter((r) => !at.has(`team:${r.uid}`))
    .map((r): WorkRow => {
      const agent = agentOfModel(r.agent);
      const name = r.team && projects.get(r.team);
      return {
        id: `team:${r.uid}`,
        kind: 'run',
        title: r.name,
        href: `#/team/run/${enc(r.uid)}`,
        ...(name && { project: { name } }),
        ...(agent && { agent }),
        by: r.mine ? 'You' : r.by,
        word: runState(r),
        progress: teamProgress(r),
        at: r.finished ?? r.at ?? 0,
      };
    });
  return [...live, ...results];
}
/** Whether a row is of the kind asked for: every run, one kind of run, the sessions or watches. */
const ofKind = (row: WorkRow, kind: WorkKind) =>
  kind === 'runs'
    ? row.kind !== 'session' && row.kind !== 'watch'
    : kind === 'sessions'
      ? row.kind === 'session'
      : kind === 'watches'
        ? row.kind === 'watch'
        : row.kind === kind;
/**
 * Whether a row is in a project: by its id, or by its folder for a row that names no id (a
 * session of a computer before 0.29).
 */
export const rowInProject = (row: WorkRow, project: { scope: string; root?: string | null }) =>
  row.project?.scope
    ? row.project.scope === project.scope
    : !!project.root && row.project?.root === project.root;
/** The rows a filter leaves, newest activity first. */
export function filterRows(rows: WorkRow[], filter: WorkFilter & { project?: string }): WorkRow[] {
  const { project } = filter;
  return rows
    .filter(
      (row) =>
        (!filter.kind || ofKind(row, filter.kind)) &&
        (!filter.agent || row.agent === filter.agent) &&
        (!filter.state || row.word.label === filter.state) &&
        (!project || row.project?.scope === project),
    )
    .sort((a, b) => b.at - a.at);
}
/** The agents the rows have, in a fixed order: the agent filter offers these. */
export const agentsIn = (rows: WorkRow[]): SessionAgent[] =>
  (Object.keys(AGENT_NAME) as SessionAgent[]).filter((agent) =>
    rows.some((row) => row.agent === agent),
  );
/** The projects the rows are in, by name: the project filter offers these. */
export function projectsIn(rows: WorkRow[]): { scope: string; name: string }[] {
  const names = new Map<string, string>();
  // A run names its project as the pages do; a session by its folder. The run's name wins.
  for (const row of [...rows].sort(
    (a, b) => Number(a.kind === 'session') - Number(b.kind === 'session'),
  ))
    if (row.project?.scope && !names.has(row.project.scope))
      names.set(row.project.scope, row.project.name);
  return [...names]
    .map(([scope, name]) => ({ scope, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
/** Each row with its project named as `projectsIn` names it: one name for one project. */
export function nameProjects(rows: WorkRow[]): WorkRow[] {
  const names = new Map(projectsIn(rows).map((p) => [p.scope, p.name]));
  return rows.map((row) => {
    const name = row.project?.scope && names.get(row.project.scope);
    return name && name !== row.project!.name
      ? { ...row, project: { ...row.project!, name } }
      : row;
  });
}
