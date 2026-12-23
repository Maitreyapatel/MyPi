import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  type Board,
  describeEvent,
  experimentDiff,
  groupTried,
  type Ideas,
  type Inbox,
  itemTable,
  Measurements,
  metricNotes,
  Playbook,
  readPace,
  readTranscript,
  recallOf,
  type TaskRecord,
  type TaskStore,
  triedRows,
  whoRan,
} from '@mypi/research';
import { getMeta, projectLabelMap, resolveProject } from '@mypi/memory';
import {
  ACTIVE_STATES,
  isOtherAgent,
  UserError,
  type ResearchSnapshot,
  type SessionAgent,
  type TaskView,
  type TriedFinding,
} from '@mypi/shared';
import { runWords } from '@mypi/team';
import { optStr, str } from './body.js';
import type { DaemonContext } from './main.js';

/** What the browser and CLI may see of a run (internal state left out). */
export const view = (task: TaskRecord): TaskView => {
  const {
    spec: _spec,
    specPath: _p,
    specHash: _h,
    worktree: _w,
    lanes: _l,
    base: _base,
    baseCommit: _b,
    bestCommit: _c,
    bestRuns: _r,
    stopRequested: _s,
    pauseRequested: _q,
    heartbeat: _hb,
    pid: _pid,
    question: _qq,
    reads: _reads,
    notebook: _n,
    leadState: _ls,
    budgetExtra: _be,
    confirmRequest: _cr,
    ...rest
  } = task;
  return rest;
};
/** With what it reads of your notes, when a team has a part in that (0.35). */
export const viewWithRecall = (db: DatabaseSync, task: TaskRecord): TaskView => {
  const recall = recallOf(db, task);
  // One that ended before 0.35 and never went to the team: nothing is known of it, or said.
  const old = recall === 'before' && task.reads === null && !ACTIVE_STATES.includes(task.state);
  return { ...view(task), ...(recall && !old ? { recall } : {}) };
};
/** Who runs a model's agents: Claude Code or Codex for `claude-code/…` and `codex/…`, else Pi. */
const agentOf = (model: string | null | undefined): SessionAgent => {
  const who = model?.split('/')[0];
  return isOtherAgent(who) ? who : 'pi';
};
/** Routes that only read research runs: lists, snapshots, transcripts, reports, diffs. */
export function readRoutes(deps: {
  routes: DaemonContext['routes'];
  db: DatabaseSync;
  store: TaskStore;
  board: Board;
  inbox: Inbox;
  ideas: Ideas;
  require: (ref: string) => TaskRecord;
  artifacts: string;
}) {
  const { routes, db, store, board, inbox, ideas, require, artifacts } = deps;
  // 0.35: who asked for a run, by the name the thread has. For this computer: a team's card has neither.
  const asker = db.prepare('SELECT asker_name FROM threads WHERE id = ?');
  const askedBy = (task: TaskRecord) => {
    const row = task.request
      ? (asker.get(task.request) as { asker_name?: string } | undefined)
      : undefined;
    // 0.35: either of the two may have deleted the thread. The run goes on, and can still be proposed.
    if (task.request && !row) return { requestGone: true };
    return row?.asker_name ? { askedBy: String(row.asker_name) } : {};
  };
  // 0.29, for the Work list: each run with its project's name and the agent that does its work.
  routes.set('/research/list', () => {
    const labels = projectLabelMap(db);
    const setting = getMeta<{ researchModel?: string }>(db, 'settings')?.researchModel;
    const ran = db.prepare(
      `SELECT model FROM agents WHERE task = ? AND model IS NOT NULL AND role NOT IN ('lead', 'critic')
       ORDER BY started DESC LIMIT 1`,
    );
    return {
      tasks: store.list(60).map((task): TaskView => {
        const name = task.project ? labels.get(resolveProject(db, task.project)) : undefined;
        const model = (ran.get(task.id) as { model?: string } | undefined)?.model;
        return {
          ...viewWithRecall(db, task),
          ...askedBy(task),
          ...(name ? { projectName: name } : {}),
          agent: agentOf(model ?? task.model ?? setting),
        };
      }),
    };
  });
  routes.set('/research/get', (b) => {
    const task = require(str(b, 'task'));
    return {
      task: { ...viewWithRecall(db, task), ...askedBy(task) },
      experiments: store.experiments(task.id),
      spec: task.spec,
      repo: task.repo,
    };
  });
  routes.set('/research/snapshot', (b): ResearchSnapshot => {
    const task = require(str(b, 'task'));
    const metric = task.spec?.metric;
    // A spec stored by an older release may lack a part: nothing is assumed to be there.
    const costLimit = (task.spec as { budget?: { costUsd?: number | null } } | null)?.budget
      ?.costUsd;
    const measured = metric?.items || metric?.notes ? new Measurements(db).list(task.id) : [];
    const experiments = store.experiments(task.id);
    const rows = (sql: string) => db.prepare(sql).all(task.id) as Record<string, unknown>[];
    return {
      task: { ...viewWithRecall(db, task), ...askedBy(task) },
      experiments,
      ...(metric?.items ? { items: itemTable(measured, task, experiments) } : {}),
      ...(metric?.notes ? { metricNotes: metricNotes(measured) } : {}),
      ...(costLimit ? { maxCost: costLimit } : {}),
      agents: board.agents(task.id),
      notes: board.notes(task.id),
      questions: inbox.list({ task: task.id, limit: 50 }),
      ideas: ideas.list(task.id),
      findings: rows(`SELECT * FROM findings WHERE task = ? ORDER BY id`).map((r) => ({
        id: Number(r.id),
        task: String(r.task),
        idea: r.node === null ? null : Number(r.node),
        text: String(r.text),
        sources: JSON.parse(String(r.sources)) as string[],
        confidence: (r.confidence as string | null) ?? null,
        status: r.status as 'active',
        created: Number(r.created),
      })),
      timeline: board
        .recent(task.id, 150)
        .map((e) => ({
          seq: e.seq,
          at: e.at,
          type: e.type,
          text: describeEvent(e.type, e.data, { people: true, direction: task.direction }) ?? '',
        }))
        .filter((e) => e.text),
      pace: (({ limit, cooldownUntil }) => ({ limit, cooldownUntil }))(readPace(db)),
      playbook: new Playbook(db).list(task.id),
      seq: board.latestSeq(),
    };
  });
  // 0.30: a project's record of what was tried, as findings (ADR 0009), for the pages. A run
  // names its project; an id from before a merge reads the project it moved into. A row from
  // another computer says who ran it.
  routes.set('/research/tried', (b): { project: string | null; findings: TriedFinding[] } => {
    const named = optStr(b, 'task');
    if (!named && !optStr(b, 'project'))
      throw new UserError('Name a project or a run.', undefined, 'BAD_REQUEST');
    const project = named ? require(named).project : str(b, 'project', 300);
    if (!project) return { project: null, findings: [] };
    const findings = whoRan(db, groupTried(triedRows(db, project)));
    return { project: resolveProject(db, project), findings };
  });
  routes.set('/research/transcript', async (b) => {
    const agent = board.agent(str(b, 'agent', 100));
    if (!agent) throw new UserError('No such agent.', undefined, 'NOT_FOUND');
    if (!agent.sessionPath) return { agent, entries: [], offset: 0, live: agent.ended === null };
    const result = await readTranscript(agent.sessionPath, Number(b.offset ?? 0));
    return { agent, ...result, live: agent.ended === null };
  });
  routes.set('/research/events', (b) => {
    const task = optStr(b, 'task') ? require(str(b, 'task')).id : undefined;
    return {
      events: board.since(Number(b.since ?? 0), Math.min(1000, Number(b.limit ?? 500)), task),
    };
  });
  // `team: true` (0.34.2): the report as others may read it, for a pull request. Without the lines that
  // have words of a note the person keeps, or of one about them.
  routes.set('/research/report', (b) => {
    const task = require(str(b, 'task'));
    const path = join(artifacts, task.id, 'report.md');
    const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const { name, goal, metricName: metric } = task;
    const said = () =>
      runWords(db, { project: task.project, run: task.id }, { name, goal, metric, report: text });
    return {
      path: existsSync(path) ? path : null,
      text: text && b.team === true ? String(said().report ?? '') : text,
      dir: join(artifacts, task.id),
    };
  });
  routes.set('/research/log', (b) => {
    const task = require(str(b, 'task'));
    const lines = board
      .recent(task.id, 400)
      .map((e) => {
        const text = describeEvent(e.type, e.data, { people: true, direction: task.direction });
        return text ? `${new Date(e.at).toLocaleString()}  ${text}` : null;
      })
      .filter(Boolean);
    return { text: lines.join('\n') };
  });
  routes.set('/research/diff', async (b) => {
    const task = require(str(b, 'task'));
    const n = Number(b.n);
    const experiment = store.experiments(task.id).find((e) => e.n === n);
    if (!experiment) throw new UserError(`No experiment ${n}.`, undefined, 'NOT_FOUND');
    return { diff: await experimentDiff(task.repo, experiment, '%s%n') };
  });
}
