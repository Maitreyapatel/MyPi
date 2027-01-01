import type { FilesState } from '@mypi/team';
import { getMeta, projectLabelMap, resolveProject, setMeta } from '@mypi/memory';
import {
  counted,
  Inbox,
  shortSha,
  TaskStore,
  watchHeadline,
  WatchStore,
  type TaskRecord,
} from '@mypi/research';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ACTIVE_STATES,
  AGENT_LABEL,
  commandName,
  CLOUD_URL,
  cloudUrl,
  errorMessage,
  EVERYONE,
  EVIDENCE_AT_COMPUTER,
  EVIDENCE_POST_CONFIRM,
  EVIDENCE_SENT,
  evidenceAnswers,
  evidenceQuestion,
  goalNeeds,
  hasLook,
  askedStep,
  lineText,
  doneWhen,
  quickstart,
  truncate,
  type Agent,
  type BoardView,
  type GetStarted,
  type GoalBody,
  type MemoryItem,
  type MyPiOpenedView,
  type ProgressResponse,
  type HomeRun,
  type HomeView,
  type QuickStepId,
  type SessionView,
  type TodayAction,
  type TodayFeed,
  type TodayItem,
  type TodayProject,
  type TodayRunning,
  type RequestView,
  type ThreadItem,
  type ThreadPage,
} from '@mypi/shared';
import { codingAgents } from './agents.js';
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
    // A run that waits for its provider reads running, and says until when (0.32).
    ...(t.state === 'paused' && t.resumeAt !== null ? { resumeAt: t.resumeAt } : {}),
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
/**
 * What a new user still has to do: the three steps of quickstart(), ticked from MyPi's own data.
 * The other progress ids (session, learn, cloud) are still told to the server, and are "Later".
 */
export async function getStarted(d: DaemonContext): Promise<GetStarted> {
  const { db } = d.memory;
  const count = (sql: string) => Number((db.prepare(sql).get() as Row).n);
  const settings = d.memory.settings() as {
    getStarted?: boolean;
    ntfyTopic?: string;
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
  // What this computer saw. `cloud` (a teammate) only the server can see. Since 0.32 `connect` is
  // "an agent to do the work": Pi has a model, or Claude Code or Codex can run here.
  const here: Record<QuickStepId, boolean> = {
    install: true,
    session: (logins > 0 || model) && count('SELECT count(*) AS n FROM sessions') > 0,
    learn: count(`SELECT count(*) AS n FROM items WHERE status IN ('active','pinned')`) > 0,
    cloud: false,
    connect: model || (await codingAgents().catch(() => [])).some((a) => a.ready),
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
  ).catch(() => null)) as (ProgressResponse & { asked?: boolean | null }) | null | undefined;
  const done = (id: QuickStepId) => here[id] || !!everywhere?.done.includes(id);
  // 0.32: the first-run page picks the agent, the repository and a measured goal.
  const href: Partial<Record<QuickStepId, { href: string; hrefLabel: string }>> = {
    research: { href: '#/start', hrefLabel: 'Find a goal' },
  };
  return {
    dismissed: settings.getStarted === false || everywhere?.hidden === true,
    steps: quickstart(c, `${cloudUrl() || CLOUD_URL}/install.sh`).flatMap((step) => {
      const own = { ...step, done: done(step.id), ...href[step.id] };
      // In a team, before the first run: what makes your MyPi answer teammates (0.35.1).
      return step.id === 'research' && typeof everywhere?.asked === 'boolean'
        ? [{ ...askedStep(c), done: everywhere.asked }, own]
        : [own];
    }),
    // What the six steps until 0.31 also asked: worth doing later.
    more: [
      { id: 'session', done: done('session'), label: 'Start a session', command: c },
      {
        id: 'learn',
        done: done('learn'),
        label: 'Remember something',
        command: `${c} remember "…"`,
        href: '#/memories',
      },
      { id: 'cloud', done: done('cloud'), label: 'MyPi Cloud and teams', command: `${c} login` },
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
      // 0.40: past sessions of other agents, or of another computer, into a draft first.
      {
        id: 'import',
        done: existsSync(join(d.memory.options.vault, 'imports')),
        label: 'Import past conversations',
        command: `${c} import`,
        href: '#/memories/import',
      },
    ],
  };
}
const DAY = 86_400_000;
/** Today's "since": the last visit, or a day ago when that was later; never more than 30 days. */
export function todaySince(lastVisit: number, now = Date.now()): number {
  if (!Number.isFinite(lastVisit) || lastVisit <= 0) return now - DAY;
  return Math.max(now - 30 * DAY, Math.min(lastVisit, now - DAY));
}
/** Another part of the service, asked here directly: null when it is missing (no team) or fails. */
async function ask<T>(d: DaemonContext, route: string, body: Record<string, unknown> = {}) {
  const handler = d.routes.get(route);
  if (!handler) return null;
  try {
    return (await handler(body)) as T;
  } catch (error) {
    d.log?.(`today: ${route}: ${errorMessage(error)}`);
    return null;
  }
}
/** What `team/view {needs: true}` answers (packages/team, teamNeeds). */
interface TeamComment {
  uid: string;
  on: string;
  text: string;
  suggestion: Record<string, unknown> | null;
  by: string;
  at: number;
  note?: MemoryItem;
}
interface TeamNeeds {
  held: MemoryItem[];
  conflicts: {
    uid: string;
    field: string;
    current?: string;
    other?: string;
    by: string;
    note?: MemoryItem;
  }[];
  suggestions: TeamComment[];
  comments: TeamComment[];
  /** The same note in two projects of one team: it may belong in the handbook (0.29). */
  teamWide?: { key: string; text: string; ids: number[]; projects: string[]; at: number }[];
}
/** What `team/handoffs` answers. */
interface Handed {
  uid: string;
  /** The team project's id on the server. */
  project: string;
  projectName: string;
  fromName: string;
  goal: string | null;
  done: string;
  nextStep: string | null;
  openThreads?: string[];
  toYou: boolean;
  created: number;
  dismissed: boolean;
}
/** A card as `evidence/pending` lists it (packages/team, evidence-routes.ts). */
interface PendingCard {
  project: string;
  name: string | null;
  branch: string;
  status: string;
  pr: number | null;
  url: string | null;
  at: number;
  message?: string;
  run?: string;
  cwd?: string;
}
/** What `evidence/pending` answers: only where the team plugin runs. */
interface EvidencePending {
  waiting: PendingCard[];
  marked: PendingCard[];
  refused: PendingCard[];
  questions: PendingCard[];
}
/** Names in a sentence: "api", "api and web", "api, web and docs". */
const andList = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
/** A sentence that ends as one. */
const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const ASKER: Record<string, string> = { worker: 'an agent', lead: 'the lead', system: 'MyPi' };
const REVIEW: Record<string, [string, string]> = {
  conflict: ['may conflict with a newer note', 'may conflict with a newer note'],
  missing: ['with files that are gone', 'with files that are gone'],
  stale: ['unused for two months', 'unused for two months'],
  unused: ['recalled often, never used', 'recalled often, never used'],
};
/**
 * A session's project: by its id where the session says it (0.29), so a project's page finds its
 * sessions; else by its folder's name.
 */
const sessionProject = (
  s: SessionView,
  project: (id: string | null | undefined) => TodayProject | undefined,
): TodayProject | undefined =>
  project(s.scope) ?? (s.project ? { name: s.project.name } : undefined);
/** A local time in a few characters: "2026-12-17 02:00". */
const localTime = (at: number) => {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
/**
 * Watches that got worse or could not measure (0.31): one item each, until "It's fine", a good
 * measurement or the watch is gone. Once an Investigate run exists, the item names it.
 */
function watchItems(
  d: DaemonContext,
  tasks: Map<string, TaskRecord>,
  project: (id: string | null | undefined) => TodayProject | undefined,
): TodayItem[] {
  const runs = new TaskStore(d.memory.db);
  return new WatchStore(d.memory.db)
    .list()
    .filter((w) => w.state === 'tripped' || w.state === 'failing')
    .map((w): TodayItem => {
      const where = project(w.project);
      const tripped = w.state === 'tripped';
      const at = (tripped ? w.trippedAt : w.lastAt) ?? w.created;
      const run = w.investigation
        ? (tasks.get(w.investigation) ?? runs.get(w.investigation))
        : undefined;
      const body = { id: w.id };
      const actions: TodayAction[] = tripped
        ? [
            ...(run
              ? []
              : [
                  {
                    label: 'Investigate it',
                    route: 'research/watch/investigate',
                    body,
                    confirm:
                      'Start a run that finds which commit made it worse? It uses your research model.',
                    done: 'Started. It shows under Work.',
                  },
                ]),
            {
              label: "It's fine",
              route: 'research/watch/accept',
              body,
              confirm: `Make ${shortSha(w.trippedCommit)} the good commit? The watch compares with it from now on.`,
              done: 'Done. It watches from there.',
            },
          ]
        : [
            {
              label: 'Measure now',
              route: 'research/watch/now',
              body,
              done: 'It measures in a moment.',
            },
          ];
      return {
        id: `watch:${w.id}`,
        kind: 'watch',
        ...(where && { project: where }),
        title: watchHeadline(w),
        detail: [
          `${w.name} on ${w.branch}${where ? ` in ${where.name}` : ''}`,
          `measured ${localTime(at)}`,
          run ? `investigating in ${run.name}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        at,
        href: `#/watch/${encodeURIComponent(w.id)}`,
        actions,
      };
    });
}
/** The kinds that need the person on this computer (`TodayItem`), newest first. */
async function todayNeeds(
  d: DaemonContext,
  since: number,
  tasks: TaskRecord[],
  project: (id: string | null | undefined) => TodayProject | undefined,
  sessions: SessionView[],
): Promise<TodayItem[]> {
  const { db } = d.memory;
  const needs: TodayItem[] = [];
  const named = new Map(tasks.map((t) => [t.id, t]));
  // Research questions, with their options and default as answers.
  for (const q of new Inbox(db).list({ status: 'open', limit: 50 })) {
    const answer = (label: string, body: Record<string, unknown>, said: string): TodayAction => ({
      label,
      route: 'research/answer',
      body: { question: q.id, via: 'web', ...body },
      confirm: `Answer “${said}”? The agents act on it.`,
      done: 'Answered.',
    });
    const actions = q.options.map((option) => answer(option, { answer: option }, option));
    if (q.defaultAnswer && !q.options.includes(q.defaultAnswer))
      actions.push(
        answer(`Use default: ${q.defaultAnswer}`, { useDefault: true }, q.defaultAnswer),
      );
    const detail = [
      `Asked in ${q.taskName ?? 'a run'} by ${ASKER[q.askedBy] ?? 'an agent'}`,
      q.blocking ? 'new work waits for this' : '',
      q.deadline && q.defaultAnswer ? `if you do not answer: ${q.defaultAnswer}` : '',
    ];
    const run = project(named.get(q.task)?.project);
    needs.push({
      id: `question:${q.id}`,
      kind: 'question',
      ...(run && { project: run }),
      title: q.text,
      detail: detail.filter(Boolean).join(' · '),
      at: q.created,
      href: `#/research/${encodeURIComponent(q.task)}`,
      actions,
    });
  }
  // Sessions waiting for the person. An approval is answered in its session, never from here.
  for (const s of sessions.filter((x) => x.waiting)) {
    const where = sessionProject(s, project);
    needs.push({
      id: `approval:${s.id}`,
      kind: 'approval',
      ...(where && { project: where }),
      title: s.waiting!.title || 'A session waits for you.',
      detail: s.waiting!.kind === 'terminal' ? `${s.title} · answer it in its terminal` : s.title,
      at: s.activity,
      href: `#/sessions/${encodeURIComponent(s.id)}`,
      actions: [],
    });
  }
  // Runs that failed since the last visit: open the run to see why and resume it.
  for (const t of tasks.filter((x) => x.state === 'failed' && (x.ended ?? x.created) >= since)) {
    const where = project(t.project);
    needs.push({
      id: `failed:${t.id}`,
      kind: 'failed',
      ...(where && { project: where }),
      title: t.name,
      detail: t.error ?? t.stopReason ?? 'It stopped with an error.',
      at: t.ended ?? t.created,
      href: `#/research/${encodeURIComponent(t.id)}`,
      actions: [],
    });
  }
  // Notes flagged for a look: one item for all of them.
  const flagged = d.memory.items.list({ review: true, limit: 1000 });
  if (flagged.length) {
    const why = new Map<string, number>();
    for (const n of flagged) why.set(n.review!.reason, (why.get(n.review!.reason) ?? 0) + 1);
    const n = flagged.length;
    needs.push({
      id: 'review:all',
      kind: 'review',
      title: `${n} note${n === 1 ? ' needs' : 's need'} a look`,
      detail: [...why]
        .sort(([a], [b]) => Object.keys(REVIEW).indexOf(a) - Object.keys(REVIEW).indexOf(b))
        .map(([reason, count]) => `${count} ${REVIEW[reason]?.[count === 1 ? 0 : 1] ?? reason}`)
        .join(' · '),
      at: Math.max(...flagged.map((f) => f.review!.at || f.updated)),
      href: '#/memories/all/review',
      actions: [],
    });
  }
  needs.push(...watchItems(d, named, project));
  needs.push(...(await teamItems(d, project, named)));
  needs.push(...(await threadItems(d, project)));
  needs.push(...(await goalItems(d, project)));
  needs.push(...(await openedItems(d, project)));
  needs.push(...(await evidenceItems(d, project, tasks)));
  return needs.sort((a, b) => b.at - a.at);
}
/**
 * Hand-offs, teammates' notes held for an OK, conflicts, comments, and notes that may belong in a
 * team's handbook: only when in a team. Each opens where the thing it is about is shown (0.29).
 */
async function teamItems(
  d: DaemonContext,
  project: (id: string | null | undefined) => TodayProject | undefined,
  named: Map<string, TaskRecord>,
): Promise<TodayItem[]> {
  const view = await ask<{ needs: TeamNeeds | null }>(d, '/team/view', { needs: true });
  if (!view?.needs) return [];
  const { held, conflicts, suggestions, comments, teamWide = [] } = view.needs;
  const { db } = d.memory;
  const of = (note: MemoryItem | undefined) => (note?.project ? project(note.project) : undefined);
  const items: TodayItem[] = [];
  const add = (item: Omit<TodayItem, 'project'>, where: TodayProject | undefined) =>
    items.push({ ...item, ...(where && { project: where }) });
  for (const n of held)
    add(
      {
        id: `held:${n.uid || `m${n.id}`}`,
        kind: 'held',
        title: n.text,
        detail: `From ${n.authorName ?? 'a teammate'}, learned from a run or the web. It waits for a teammate's OK.`,
        at: n.updated,
        href: `#/memories/note/${n.id}`,
        actions: [
          {
            label: 'OK it',
            route: 'memory/ok',
            body: { id: n.id },
            confirm: 'Recall this note for everyone in the team?',
            done: 'Recalled for everyone now.',
          },
          {
            label: 'Wrong',
            route: 'memory/wrong',
            body: { id: n.id },
            confirm: 'Mark this note wrong for the whole team?',
            done: 'Marked wrong for the team.',
          },
        ],
      },
      of(n),
    );
  for (const c of conflicts) {
    const choose = (label: string, choice: string, confirm: string): TodayAction => ({
      label,
      route: 'team/conflict',
      body: { uid: c.uid, choice },
      confirm,
      done: 'Done.',
    });
    add(
      {
        id: `conflict:${c.uid}`,
        kind: 'conflict',
        title: c.current ?? 'A note changed in two places at once.',
        detail: `${c.by} changed it at the same time${c.other ? `: ${c.other}` : '.'}`,
        at: c.note?.updated ?? 0,
        // The note itself, where it is shown with its project.
        href: c.note ? `#/memories/note/${c.note.id}` : '#/memories/all',
        actions: [
          choose('Keep yours', 'keep', 'Keep your version, and drop theirs?'),
          choose('Use theirs', 'other', 'Use their version instead of yours?'),
          ...(c.field === 'text'
            ? [choose('Keep both', 'both', 'Keep both, theirs as a note of its own?')]
            : []),
        ],
      },
      of(c.note),
    );
  }
  const dismiss: (uid: string) => TodayAction = (uid) => ({
    label: 'Dismiss',
    route: 'team/dismiss',
    body: { uid },
    done: 'Dismissed.',
  });
  // A comment on one of your runs opens the run: its shared result, which lists the comments,
  // or its own page while it has none yet. Its uid is `<you>:<task>`.
  const shared = comments.some((c) => c.on.startsWith('run:'))
    ? new Set(((await ask<{ uid: string }[]>(d, '/team/runs')) ?? []).map((r) => r.uid))
    : new Set<string>();
  const runOf = (on: string) => {
    const uid = on.slice('run:'.length);
    const task = named.get(uid.slice(uid.indexOf(':') + 1));
    return {
      task,
      href: shared.has(uid)
        ? `#/team/run/${encodeURIComponent(uid)}`
        : `#/research/${encodeURIComponent(uid.slice(uid.indexOf(':') + 1))}`,
    };
  };
  for (const c of [...suggestions, ...comments]) {
    const actions: TodayAction[] = [];
    if (c.suggestion)
      actions.push({
        label: 'Apply',
        route: 'team/suggestion',
        body: { uid: c.uid, apply: true },
        confirm: 'Change your note as suggested?',
        done: 'Applied.',
      });
    else if (c.on.startsWith('run:'))
      actions.push({
        label: 'Use as direction',
        route: 'team/direction',
        body: { uid: c.uid },
        confirm: 'Send this to the run as a direction for its agents?',
        done: 'Sent to the run as a direction.',
      });
    const run = c.on.startsWith('run:') ? runOf(c.on) : null;
    add(
      {
        id: `comment:${c.uid}`,
        kind: 'comment',
        title: c.text,
        detail: c.note
          ? `${c.by} ${c.suggestion ? 'suggests a change to' : 'on'} your note: ${c.note.text}`
          : `${c.by} on your run${run?.task ? ` ${run.task.name}` : ''}`,
        at: c.at,
        href: c.note ? `#/memories/note/${c.note.id}` : (run?.href ?? '#/work?who=team'),
        actions: [...actions, dismiss(c.uid)],
      },
      c.note ? of(c.note) : project(run?.task?.project),
    );
  }
  // Moved to the handbook, MyPi recalls the note in every project of the team.
  for (const t of teamWide)
    add(
      {
        id: `review:${t.key}`,
        kind: 'review',
        title: t.text,
        detail: `The same note is in ${andList(t.projects)}. In the team's handbook, MyPi recalls it in every project.`,
        at: t.at,
        href: `#/memories/note/${t.ids[0]}`,
        actions: [
          {
            label: 'Move to handbook',
            route: 'memory/team-wide',
            body: { id: t.ids[0] },
            confirm: "Move this note to the team's handbook?",
            done: 'Moved to the handbook.',
          },
          dismiss(t.key),
        ],
      },
      undefined,
    );
  for (const h of (await ask<Handed[]>(d, '/team/handoffs')) ?? []) {
    if (h.dismissed) continue;
    // The project it is about, by its id here: its page is where the work goes on.
    const local = db.prepare('SELECT project FROM team_projects WHERE id = ?').get(h.project) as
      | Row
      | undefined;
    const where = local ? project(String(local.project)) : undefined;
    add(
      {
        id: `handoff:${h.uid}`,
        kind: 'handoff',
        title: h.goal ?? h.done,
        detail: [
          sentence(`From ${h.fromName}${h.toYou ? '' : ' to the team'}`),
          h.goal && h.done ? sentence(h.done) : '',
          h.nextStep ? sentence(`Next: ${h.nextStep}`) : '',
          h.openThreads?.length ? sentence(`Open: ${h.openThreads.join(' · ')}`) : '',
        ]
          .filter(Boolean)
          .join(' '),
        at: h.created,
        href: where?.scope ? `#/p/${encodeURIComponent(where.scope)}` : '#/p',
        actions: [
          {
            label: 'Dismiss',
            route: 'team/handoff/dismiss',
            body: { uid: h.uid },
            done: 'Dismissed.',
          },
        ],
      },
      where ?? { name: h.projectName },
    );
  }
  return items;
}
/** What Today shows of an answer, or of a draft, at most. */
const SHOWN = 600;
/**
 * Threads with teammates (0.35, STEP3 A7): a question or request that waits for the person, an answer
 * they have not seen, and words of theirs the server refused. The id of each is the same from the
 * server, so it shows once. A draft may be sent from here only when all of it can be read here, and
 * nothing in it is private or copied from code: else Open shows what it used first.
 */
async function threadItems(
  d: DaemonContext,
  project: (id: string | null | undefined) => TodayProject | undefined,
): Promise<TodayItem[]> {
  const needs = await ask<{ threads: ThreadItem[] }>(d, '/threads/list', { needs: true });
  const items: TodayItem[] = [];
  for (const t of needs?.threads ?? []) {
    const page = await ask<ThreadPage>(d, '/threads/get', { id: t.id });
    if (!page) continue;
    const href = `#/threads/${encodeURIComponent(t.id)}`;
    const local = t.project
      ? (d.memory.db
          .prepare('SELECT project FROM team_projects WHERE remote = ? AND personal = 0')
          .get(t.project.key) as Row | undefined)
      : undefined;
    const where = project(local ? String(local.project) : null) ?? t.project;
    const about = where
      ? { project: { name: where.name, ...('scope' in where && { scope: where.scope }) } }
      : {};
    const last = page.messages.findLast((m) => m.mine !== t.mine);
    const add = (
      item: Pick<TodayItem, 'kind' | 'title' | 'actions'> & { detail: string; id?: string },
    ) => items.push({ id: `${item.kind}:${t.id}`, ...about, at: t.updated, href, ...item });
    // After an answer that went by itself (STEP3 A3b): that there is more to say, and none of it. It is
    // read on its own page before it is sent. The id is no thread's on the server, which has no such item.
    if (hasLook(t))
      add({
        id: `look:${t.id}`,
        kind: 'ask',
        title: `Your MyPi answered ${t.with.name}. You may want to add something.`,
        detail: `${t.with.name} asked: ${t.title}`,
        actions: [
          {
            label: 'Drop',
            route: 'threads/drop',
            body: { id: t.id },
            confirm: 'Drop this? The answer stays as it is.',
            done: 'Dropped.',
          },
        ],
      });
    else if (t.notSent)
      add({
        kind: t.mine ? 'answer' : 'ask',
        title: `Not sent to ${t.with.name}: ${t.title}`,
        detail: t.notSent.why,
        actions: [
          t.notSent.whole
            ? {
                label: 'Remove',
                route: 'threads/delete',
                body: { id: t.id },
                confirm: 'Remove what you wrote? The server never got it.',
                done: 'Removed.',
              }
            : { label: 'Dismiss', route: 'threads/seen', body: { id: t.id }, done: 'Dismissed.' },
        ],
      });
    else if (t.needsYou) {
      const draft = page.draft?.state === 'ready' ? page.draft : null;
      const plain = draft && !draft.private && !draft.copied.length && draft.text.length <= SHOWN;
      add({
        kind: 'ask',
        title: `${t.with.name} ${t.kind === 'work' ? 'requests work' : 'asks'}: ${t.title}`,
        // A plan is read and started on its own page, never from here.
        detail:
          t.kind === 'work'
            ? t.draft === 'ready'
              ? 'Your MyPi wrote a plan. Nothing starts before you have read it and said yes.'
              : 'Open it to decide. Nothing starts before you say yes.'
            : plain
              ? `Only you see this draft: ${draft.text}`
              : draft
                ? 'Your MyPi wrote a draft. Open it to see what it used.'
                : 'Open it to answer in your own words.',
        actions: draft
          ? [
              ...(plain
                ? [
                    {
                      label: 'Send',
                      route: 'threads/send',
                      body: { id: t.id },
                      confirm: `Send this draft to ${t.with.name} as your answer?`,
                      done: 'Sent.',
                    },
                  ]
                : []),
              {
                label: 'Drop',
                route: 'threads/drop',
                body: { id: t.id },
                confirm: 'Drop this draft? The question stays.',
                done: 'Dropped.',
              },
            ]
          : [],
      });
    } else if (t.state === 'checked' && !t.mine) {
      // The work is done. What comes next is said on its page, where the result is.
      const plan = await ask<RequestView>(d, '/threads/plan', { id: t.id });
      add({
        kind: 'ask',
        title: `The work for ${t.with.name} passed its check: ${t.title}`,
        detail:
          plan?.run?.pull?.unheard?.text ??
          plan?.run?.pull?.problem?.text ??
          'Look at the result. Then open the pull request, or say “not now”.',
        actions: [],
      });
    } else if (t.unread)
      add({
        kind: 'answer',
        // "Ben's MyPi opened a pull request for you.", then what was asked for.
        title:
          t.state === 'proposed'
            ? t.words
            : t.state === 'answered'
              ? `${last?.via === 'mypi' ? `${t.with.name}'s MyPi` : t.with.name} answered: ${t.title}`
              : `You asked ${t.with.name}: ${t.title}`,
        detail:
          t.state === 'proposed'
            ? t.title
            : t.state === 'answered' && last
              ? truncate(last.text.replace(/\s+/g, ' '), SHOWN)
              : t.state === 'declined' && last && last.via !== 'mypi'
                ? truncate(`${t.words} “${last.text.replace(/\s+/g, ' ')}”`, SHOWN)
                : t.words,
        actions: [
          { label: 'Dismiss', route: 'threads/seen', body: { id: t.id }, done: 'Dismissed.' },
        ],
      });
  }
  return items;
}
/** What `goals/board` answers (packages/team, goal-routes.ts), as far as Today reads it. */
interface Board extends BoardView {
  proposals: {
    id: string;
    body: Omit<GoalBody, 'id'>;
    agent: string | null;
    at: number;
    place: { id: string; name: string } | null;
    private: boolean;
  }[];
}
/**
 * A team's board (0.36, STEP4): the goals that need the person, in the words and with the ids that the server uses too,
 * and those that an agent proposed here. Nobody else knows of a proposal until its person puts it on the board.
 */
async function goalItems(
  d: DaemonContext,
  project: (id: string | null | undefined) => TodayProject | undefined,
): Promise<TodayItem[]> {
  const board = await ask<Board>(d, '/goals/board');
  if (!board) return [];
  const here = d.memory.db.prepare('SELECT project FROM team_projects WHERE id = ?');
  const names = new Map(board.places.map((place) => [place.id, place.name]));
  const where = (id: string | undefined): { project?: TodayProject } => {
    if (!id) return {};
    const row = here.get(id) as Row | undefined;
    const name = names.get(id);
    const known = project(row ? String(row.project) : null) ?? (name ? { name } : undefined);
    return known ? { project: known } : {};
  };
  const items = goalNeeds(board).map(
    ({ id, title, detail, at, goal, acts }): TodayItem => ({
      id,
      kind: 'goal',
      ...where(goal.project),
      title,
      detail,
      at,
      href: `#/board/${encodeURIComponent(goal.id)}`,
      actions: acts.map(({ act, saw, ...action }) => ({
        ...action,
        ...(act === 'seen'
          ? { route: 'goals/follow', body: { id: goal.id, on: false } }
          : { route: 'goals/act', body: { id: goal.id, act, ...(saw ? { saw } : {}) } }),
      })),
    }),
  );
  for (const { id, body, agent, at, place, private: hers } of board.proposals) {
    const { text, why, check } = body;
    const when =
      check.kind === 'look'
        ? 'someone looks at it'
        : lineText(
            { parts: doneWhen({ check, author: board.me }, {}), tone: 'plain' },
            () => '',
          ).replace(/`/g, '');
    items.push({
      id: `goal:proposal:${id}`,
      kind: 'goal',
      ...where(place?.id),
      title: `${AGENT_LABEL[agent as Agent] ?? 'An agent'} proposes a goal: ${text}`,
      detail: [`Done when ${when}.`, why && sentence(why)].filter(Boolean).join(' '),
      at,
      href: '#/board',
      words: text,
      actions: [
        ...(place
          ? [
              {
                label: 'Put it on the board',
                route: 'goals/proposal',
                body: { id, put: true, text, ...(hers ? { private: true } : {}) },
                confirm: hers
                  ? `It says what one of your private notes says. Everyone in ${place.name} reads it then.`
                  : `Everyone in ${place.name} sees it then.`,
                done: 'It is on the board.',
              },
            ]
          : []),
        {
          label: 'No',
          route: 'goals/proposal',
          body: { id, put: false },
          confirm: 'Drop it? Nobody else has seen it.',
          done: 'Dropped.',
        },
      ],
    });
  }
  const files = await ask<FilesState>(d, '/files/state');
  for (const { id, name, ask: asks } of files?.projects ?? []) {
    if (!asks) continue;
    const say = (label: string, on: boolean, done: string) => ({
      label,
      route: 'files/yes',
      body: { project: id, on },
      done,
    });
    items.push({
      id: `files:${id}`,
      kind: 'goal',
      ...where(id),
      title: `Shall your agent hear when a teammate’s agent changes the same file in ${name}?`,
      detail:
        'Names of files your agents are about to change then go to teammates who said yes too. Never what is in them.',
      at: Date.now(),
      href: '#/board',
      here: true,
      actions: [
        say('Yes', true, 'It is on. `mypi board heads-up off` turns it off.'),
        say('No', false, 'It stays off, and you are not asked again.'),
      ],
    });
  }
  return items;
}
/**
 * A rule of Your MyPi that opens more and was made on another computer of the person (0.35): if that was
 * not them, somebody has their sign-in. Said at this computer only (`here`), until they dismiss it.
 */
async function openedItems(
  d: DaemonContext,
  project: (id: string | null | undefined) => TodayProject | undefined,
): Promise<TodayItem[]> {
  const answer = await ask<{ opened: MyPiOpenedView[] }>(d, '/team/agent/opened');
  return (answer?.opened ?? []).map((o): TodayItem => {
    const { name } = o.project;
    return {
      id: `opened:${o.uid}`,
      kind: 'opened',
      here: true,
      project: project(o.project.id) ?? { name },
      title:
        o.person === null
          ? `Anyone in ${o.team ?? 'the team'} gets answers from ${name} now.`
          : o.person === EVERYONE
            ? `Everyone in ${name} gets more from it now.`
            : `${o.person} gets more from ${name} now.`,
      detail: 'It was set on another computer.',
      at: o.at,
      href: '#/you/agent/projects',
      actions: [
        {
          label: 'Dismiss',
          route: 'team/agent/opened',
          body: { dismiss: o.uid },
          done: 'Dismissed.',
        },
      ],
    };
  });
}
/** How a run is named in a command: by its name, or by its id when a newer run has that name. */
const runRef = (id: string, tasks: TaskRecord[]) => {
  const task = tasks.find((t) => t.id === id);
  if (!task) return id.slice(0, 8);
  return tasks.find((t) => t.name === task.name)?.id === id ? task.name : id.slice(0, 8);
};
/**
 * Evidence on pull requests (0.33, STEP1 E4 and E9), from `evidence/pending`: the one question
 * for a project, a card the server turned partial after a push, a card ready for the person's
 * yes ("ask each time"), and a card the server refused. Nothing where the team plugin is not.
 */
async function evidenceItems(
  d: DaemonContext,
  project: (id: string | null | undefined) => TodayProject | undefined,
  tasks: TaskRecord[],
): Promise<TodayItem[]> {
  const pending = await ask<EvidencePending>(d, '/evidence/pending');
  if (!pending) return [];
  const items: TodayItem[] = [];
  const enc = encodeURIComponent;
  const add = (card: PendingCard, item: Omit<TodayItem, 'project' | 'at' | 'href'>) => {
    const where = project(card.project) ?? (card.name ? { name: card.name } : undefined);
    // Its card where it is shown: the run's Overview, else the project's page.
    const href = card.run
      ? `#/research/${enc(card.run)}/overview/evidence`
      : where?.scope
        ? `#/p/${enc(where.scope)}`
        : '#/settings';
    items.push({ ...item, ...(where && { project: where }), at: card.at, href });
  };
  const nameOf = (card: PendingCard) => card.name ?? project(card.project)?.name ?? 'this project';
  const id = (kind: string, card: PendingCard) => `${kind}:${card.project}:${card.branch}`;
  const on = (card: PendingCard) => (card.pr ? `pull request ${card.pr}` : `branch ${card.branch}`);
  for (const card of pending.questions) {
    const name = nameOf(card);
    add(card, {
      id: `evidence-question:${card.project}`,
      kind: 'evidence-question',
      title: evidenceQuestion(name),
      detail: EVIDENCE_SENT,
      actions: evidenceAnswers(name).map(
        ({ post, label, confirm, done }): TodayAction => ({
          label,
          route: 'evidence/choose',
          body: { project: card.project, post },
          confirm,
          done,
        }),
      ),
      // Only the person at the computer decides what leaves it (`evidence/choose` is `never`).
      atComputer: EVIDENCE_AT_COMPUTER,
    });
  }
  for (const card of pending.marked)
    add(card, {
      id: id('evidence-partial', card),
      kind: 'evidence-partial',
      title: `The evidence on ${on(card)} turned partial`,
      detail: `New commits came after the checked one on ${card.branch}. Run the checks on them, then send the card again:`,
      actions: [],
      command: card.run
        ? { line: `mypi evidence --run ${runRef(card.run, tasks)}`, where: 'in a terminal' }
        : {
            line: 'mypi evidence',
            where: card.cwd ? `in ${card.cwd}` : `in the project, on ${card.branch}`,
          },
    });
  for (const card of pending.waiting) {
    const target = card.run ? { run: card.run } : card.cwd ? { cwd: card.cwd } : null;
    add(card, {
      id: id('evidence-ready', card),
      kind: 'evidence-ready',
      title: `The evidence of ${card.branch} is ready to post`,
      detail: `It reads ${card.status}. ${
        card.pr
          ? `Post puts it on pull request ${card.pr}.`
          : "Post sends it to MyPi's server, which puts it on the pull request once one opens."
      }`,
      actions: target
        ? [
            {
              label: 'Post',
              route: 'evidence/post',
              body: target,
              confirm: EVIDENCE_POST_CONFIRM,
              done: 'Sent.',
            },
          ]
        : [],
    });
  }
  for (const card of pending.refused)
    add(card, {
      id: id('evidence-refused', card),
      kind: 'evidence-refused',
      title: `MyPi's server did not post the evidence of ${card.branch}`,
      // The server's own words, as they are: the page shows them as text.
      detail: card.message || 'It gave no reason.',
      actions: [],
    });
  return items;
}
/**
 * Today on this computer: what needs the person, what is running, and what happened since
 * `lastVisit` (see `todaySince`). From data only: no model calls, and nothing from the server.
 */
export async function todayFeed(d: DaemonContext, lastVisit: number): Promise<TodayFeed> {
  const { db } = d.memory;
  const since = todaySince(lastVisit);
  const store = new TaskStore(db);
  const tasks = store.list(40);
  const labels = projectLabelMap(db);
  const project = (id: string | null | undefined): TodayProject | undefined => {
    if (!id) return undefined;
    const name = labels.get(resolveProject(db, id));
    return name ? { name, scope: id } : undefined;
  };
  const live =
    (await ask<{ live: SessionView[] }>(d, '/sessions/list'))?.live.filter((s) => s.live) ?? [];
  const working = new Set<string>([...ACTIVE_STATES, 'paused']);
  const running: TodayRunning[] = [
    ...tasks
      .filter((t) => working.has(t.state))
      .map((t): TodayRunning => {
        const where = project(t.project);
        return {
          id: `run:${t.id}`,
          kind: 'run',
          title: t.name,
          ...(where && { project: where }),
          state: t.state,
          at: t.started ?? t.created,
          href: `#/research/${encodeURIComponent(t.id)}`,
          run: homeRun(store, t),
        };
      })
      .sort((a, b) => b.at - a.at),
    ...live.slice(0, 8).map((s): TodayRunning => {
      const where = sessionProject(s, project);
      return {
        id: `session:${s.id}`,
        kind: 'session',
        title: s.title,
        ...(where && { project: where }),
        state: s.state,
        at: s.activity,
        href: `#/sessions/${encodeURIComponent(s.id)}`,
        ...(s.tool && { tool: s.tool }),
        ...(s.waiting && { waiting: s.waiting }),
      };
    }),
  ];
  const view = homeView(d, since);
  const attempts = { kept: 0, deadEnds: 0 };
  for (const r of db
    .prepare(
      `SELECT status, count(*) AS n FROM experiments
       WHERE started >= ? AND status NOT IN ('running', 'cancelled', 'withdrawn') GROUP BY status`,
    )
    .all(since) as Row[])
    attempts[r.status === 'kept' ? 'kept' : 'deadEnds'] += Number(r.n);
  // Get started stays until a first run has finished.
  const finished = db
    .prepare(
      `SELECT 1 FROM tasks WHERE ended IS NOT NULL AND state IN ('done', 'stopped') AND experiments > 0 LIMIT 1`,
    )
    .get();
  return {
    needs: await todayNeeds(d, since, tasks, project, live),
    running,
    since: {
      at: since,
      summary: view.summary,
      runs: tasks
        .filter((t) => (t.state === 'done' || t.state === 'stopped') && (t.ended ?? 0) >= since)
        .slice(0, 8)
        .map((t) => homeRun(store, t)),
      attempts,
      findings: view.findings,
      memory: view.memory,
    },
    start: finished ? null : await getStarted(d),
  };
}
export function homePlugin(d: DaemonContext) {
  const { memory, routes, events } = d;
  routes.set('/home', async (b) => ({
    ...homeView(d, Number(b.since) > 0 ? Number(b.since) : Date.now() - 86_400_000),
    start: await getStarted(d),
  }));
  // 0.28: Today. `home` stays for pages of older releases.
  routes.set('/today', (b) => todayFeed(d, Number(b.since)));
  /**
   * Once a day after the configured hour (default 8), write and announce the summary. Asked for
   * ("Write it now" on Today), it is written at once, whatever the hour (0.32).
   */
  const summarize = (at = Date.now(), asked = false) => {
    const hour = (memory.settings() as { summaryHour?: number }).summaryHour ?? 8;
    const last = getMeta<{ at: number }>(memory.db, 'summary');
    if (
      !asked &&
      (hour < 0 || new Date(at).getHours() < hour || (last && day(last.at) === day(at)))
    )
      return null;
    const since = at - 86_400_000;
    const view = homeView(d, since);
    const row = memory.db
      .prepare(
        `SELECT count(*) AS n, count(DISTINCT task) AS runs FROM experiments WHERE started > ?`,
      )
      .get(since) as Row;
    const summary = { text: summaryText(view, Number(row.n), Number(row.runs)), at };
    setMeta(memory.db, 'summary', summary);
    events.emit('mypi.summary', summary);
    return summary;
  };
  // Before 0.32 it waited for the hour, after clearing the last one: Today then had none.
  routes.set('/home/summary', () => summarize(Date.now(), true));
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
