import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  type Board,
  describeEvent,
  experimentDiff,
  type Ideas,
  type Inbox,
  itemTable,
  Measurements,
  metricNotes,
  Playbook,
  readPace,
  readTranscript,
  type TaskRecord,
  type TaskStore,
} from '@mypi/research';
import { UserError, type ResearchSnapshot, type TaskView } from '@mypi/shared';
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
    baseCommit: _b,
    bestCommit: _c,
    bestRuns: _r,
    stopRequested: _s,
    pauseRequested: _q,
    resumeAt: _a,
    heartbeat: _hb,
    pid: _pid,
    question: _qq,
    notebook: _n,
    leadState: _ls,
    budgetExtra: _be,
    confirmRequest: _cr,
    ...rest
  } = task;
  return rest;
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
  routes.set('/research/list', () => ({
    tasks: store.list(60).map(view),
  }));
  routes.set('/research/get', (b) => {
    const task = require(str(b, 'task'));
    return {
      task: view(task),
      experiments: store.experiments(task.id),
      spec: task.spec,
      repo: task.repo,
    };
  });
  routes.set('/research/snapshot', (b): ResearchSnapshot => {
    const task = require(str(b, 'task'));
    const metric = task.spec?.metric;
    const measured = metric?.items || metric?.notes ? new Measurements(db).list(task.id) : [];
    const experiments = store.experiments(task.id);
    const rows = (sql: string) => db.prepare(sql).all(task.id) as Record<string, unknown>[];
    return {
      task: view(task),
      experiments,
      ...(metric?.items ? { items: itemTable(measured, task, experiments) } : {}),
      ...(metric?.notes ? { metricNotes: metricNotes(measured) } : {}),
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
          text: describeEvent(e.type, e.data) ?? '',
        }))
        .filter((e) => e.text),
      pace: (({ limit, cooldownUntil }) => ({ limit, cooldownUntil }))(readPace(db)),
      playbook: new Playbook(db).list(task.id),
      seq: board.latestSeq(),
    };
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
  routes.set('/research/report', (b) => {
    const task = require(str(b, 'task'));
    const path = join(artifacts, task.id, 'report.md');
    return {
      path: existsSync(path) ? path : null,
      text: existsSync(path) ? readFileSync(path, 'utf8') : null,
      dir: join(artifacts, task.id),
    };
  });
  routes.set('/research/log', (b) => {
    const task = require(str(b, 'task'));
    const lines = board
      .recent(task.id, 400)
      .map((e) => {
        const text = describeEvent(e.type, e.data);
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
