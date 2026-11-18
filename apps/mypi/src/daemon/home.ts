import { getMeta, setMeta } from '@mypi/memory';
import { counted, TaskStore, type TaskRecord } from '@mypi/research';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  commandName,
  CLOUD_URL,
  cloudUrl,
  quickstart,
  type GetStarted,
  type ProgressResponse,
  type HomeRun,
  type HomeView,
  type QuickStepId,
} from '@mypi/shared';
import type { DaemonContext } from './main.js';

type Row = Record<string, unknown>;
const pct = (t: { baseline: number | null; best: number | null }) =>
  t.baseline && t.best !== null
    ? ` (${(((t.best - t.baseline) / Math.abs(t.baseline)) * 100).toFixed(1)}%)`
    : '';
function homeRun(store: TaskStore, t: TaskRecord): HomeRun {
  let best = t.baseline;
  const spark = best === null ? [] : [best];
  for (const e of store.experiments(t.id).filter(counted))
    if (e.status === 'kept' && e.metric !== null) spark.push((best = e.metric));
    else if (best !== null) spark.push(best);
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    state: t.state,
    metricName: t.metricName,
    direction: t.direction,
    baseline: t.baseline,
    best: t.best,
    experiments: t.experiments,
    kept: t.kept,
    maxExperiments: t.maxExperiments,
    openQuestions: t.openQuestions,
    verdict: t.confirmation?.verdict ?? null,
    focus: t.focus?.headline ?? null,
    spark: spark.slice(-60),
  };
}
/** Everything Home shows, from data only (no model calls). */
export function homeView(d: DaemonContext, since: number): HomeView {
  const db = d.memory.db;
  const store = new TaskStore(db);
  const tasks = store.list(40);
  const active = new Set(['running', 'paused', 'queued', 'finishing', 'confirming']);
  const runs = [
    ...tasks.filter((t) => active.has(t.state)),
    ...tasks.filter((t) => !active.has(t.state) && (t.ended ?? t.created) > since - 6 * 86_400_000),
  ]
    .slice(0, 8)
    .map((t) => homeRun(store, t));
  const names = new Map(tasks.map((t) => [t.id, t.name]));
  const questions = (
    db
      .prepare(
        `SELECT id, task, text FROM questions WHERE status = 'open' ORDER BY id DESC LIMIT 6`,
      )
      .all() as Row[]
  ).map((r) => ({
    id: Number(r.id),
    task: String(r.task),
    name: names.get(String(r.task)) ?? 'run',
    text: String(r.text),
  }));
  const findings = (
    db
      .prepare(
        `SELECT task, text, created FROM findings WHERE status = 'active' AND created > ? ORDER BY id DESC LIMIT 6`,
      )
      .all(since) as Row[]
  ).map((r) => ({
    task: String(r.task),
    name: names.get(String(r.task)) ?? 'run',
    text: String(r.text),
    created: Number(r.created),
  }));
  const ops = new Map(
    (
      db
        .prepare(`SELECT op, count(*) AS n FROM journal WHERE at > ? AND undone = 0 GROUP BY op`)
        .all(since) as Row[]
    ).map((r) => [String(r.op), Number(r.n)]),
  );
  const memory = {
    added: ops.get('add') ?? 0,
    changed: (ops.get('supersede') ?? 0) + (ops.get('update') ?? 0) + (ops.get('pin') ?? 0),
    forgot: ops.get('forget') ?? 0,
    topics: Number(
      (db.prepare('SELECT count(*) AS n FROM curation WHERE curated_at > ?').get(since) as Row).n,
    ),
  };
  return {
    summary: getMeta<{ text: string; at: number }>(db, 'summary') ?? null,
    runs,
    questions,
    findings,
    memory,
    since,
  };
}
/** The morning summary: one short paragraph about the last day, built from data. */
export function summaryText(view: HomeView, experiments: number, runs: number): string {
  const parts: string[] = [];
  if (experiments)
    parts.push(
      `In the last day agents ran ${experiments} experiment${experiments === 1 ? '' : 's'} across ${runs} run${runs === 1 ? '' : 's'}.`,
    );
  for (const r of view.runs.filter((x) => x.state === 'done' || x.state === 'stopped').slice(0, 3))
    parts.push(
      r.kind === 'optimize'
        ? `${r.name} finished: ${r.metricName ?? 'metric'} ${r.baseline ?? '—'} → ${r.best ?? '—'}${pct(r)}${r.verdict ? `, ${r.verdict}` : ''}.`
        : `${r.name} finished with ${r.kept} result${r.kept === 1 ? '' : 's'}.`,
    );
  const running = view.runs.filter((x) => x.state === 'running');
  if (running.length)
    parts.push(
      `Still running: ${running.map((r) => `${r.name} (${r.experiments}/${r.maxExperiments ?? '?'})`).join(', ')}.`,
    );
  if (view.questions.length)
    parts.push(
      `${view.questions.length} question${view.questions.length === 1 ? ' is' : 's are'} waiting for you.`,
    );
  if (view.findings.length)
    parts.push(`${view.findings.length} new finding${view.findings.length === 1 ? '' : 's'}.`);
  const m = view.memory;
  if (m.added || m.changed || m.forgot)
    parts.push(
      `Memory: ${[m.added && `${m.added} new notes`, m.changed && `${m.changed} changed`, m.forgot && `${m.forgot} forgotten`].filter(Boolean).join(', ')}${m.topics ? `; topics refreshed in ${m.topics} project${m.topics === 1 ? '' : 's'}` : ''}.`,
    );
  return parts.length ? parts.join(' ') : 'A quiet day: nothing new in research or memory.';
}
const day = (at: number) => new Date(at).toDateString();
/** What a new user still has to do: the six steps of quickstart(), ticked from MyPi's own data. */
export async function getStarted(d: DaemonContext): Promise<GetStarted> {
  const { db } = d.memory;
  const count = (sql: string) => Number((db.prepare(sql).get() as Row).n);
  const settings = d.memory.settings() as {
    getStarted?: boolean;
    ntfyTopic?: string;
    learnClaudeCode?: boolean;
    learnCodex?: boolean;
  };
  let logins = 0;
  try {
    logins = Object.keys(
      JSON.parse(readFileSync(join(d.context.dirs.agent, 'auth.json'), 'utf8')) as object,
    ).length;
  } catch {
    /* not logged in */
  }
  const model = Boolean(await d.llm().catch(() => null));
  const c = commandName();
  // What this computer saw. `cloud` (a teammate) only the server can see.
  const here: Record<QuickStepId, boolean> = {
    install: true,
    session: (logins > 0 || model) && count('SELECT count(*) AS n FROM sessions') > 0,
    learn: count(`SELECT count(*) AS n FROM items WHERE status IN ('active','pinned')`) > 0,
    cloud: false,
    connect: settings.learnClaudeCode === true || settings.learnCodex === true,
    research: count(`SELECT count(*) AS n FROM tasks`) > 0,
  };
  // Signed in: tell the server, and tick what the person did anywhere, as the dashboard does.
  const everywhere = (await Promise.resolve(
    d.routes.get('/team/progress')?.({
      done: Object.entries(here)
        .filter(([, on]) => on)
        .map(([id]) => id),
      hidden: settings.getStarted === false,
    }),
  ).catch(() => null)) as ProgressResponse | null | undefined;
  const done = (id: QuickStepId) => here[id] || !!everywhere?.done.includes(id);
  const href: Partial<Record<QuickStepId, string>> = {
    learn: '#/memories',
    research: '#/research/new',
  };
  return {
    dismissed: settings.getStarted === false || everywhere?.hidden === true,
    steps: quickstart(c, `${cloudUrl() || CLOUD_URL}/install.sh`).map((step) => ({
      ...step,
      done: done(step.id),
      ...(href[step.id] ? { href: href[step.id] } : {}),
    })),
    more: [
      {
        id: 'search',
        done: Boolean(d.memory.embedder),
        label: 'Search by meaning',
        command: `${c} memory install-search`,
      },
      {
        id: 'alerts',
        done: Boolean(settings.ntfyTopic),
        label: 'Alerts on your phone',
        href: '#/settings',
      },
      {
        id: 'remote',
        done: false,
        label: 'Use this computer from any browser',
        command: `${c} remote on`,
      },
    ],
  };
}
export function homePlugin(d: DaemonContext) {
  const { memory, routes, events } = d;
  routes.set('/home', async (b) => ({
    ...homeView(d, Number(b.since) > 0 ? Number(b.since) : Date.now() - 86_400_000),
    start: await getStarted(d),
  }));
  /** Once a day after the configured hour (default 8), write and announce the summary. */
  const summarize = (now = Date.now()) => {
    const hour = (memory.settings() as { summaryHour?: number }).summaryHour ?? 8;
    const last = getMeta<{ at: number }>(memory.db, 'summary');
    if (hour < 0 || new Date(now).getHours() < hour || (last && day(last.at) === day(now)))
      return null;
    const since = now - 86_400_000;
    const view = homeView(d, since);
    const row = memory.db
      .prepare(
        `SELECT count(*) AS n, count(DISTINCT task) AS runs FROM experiments WHERE started > ?`,
      )
      .get(since) as Row;
    const summary = { text: summaryText(view, Number(row.n), Number(row.runs)), at: now };
    setMeta(memory.db, 'summary', summary);
    events.emit('mypi.summary', summary);
    return summary;
  };
  routes.set('/home/summary', () => {
    setMeta(memory.db, 'summary', null);
    return summarize(Date.now() + 0) ?? getMeta(memory.db, 'summary');
  });
  const tick = () => {
    try {
      summarize();
    } catch (error) {
      d.log?.(`summary: ${String(error)}`);
    }
  };
  d.lead(() => {
    setInterval(tick, 15 * 60_000).unref();
    setTimeout(tick, 60_000).unref();
  });
  return { summarize };
}
