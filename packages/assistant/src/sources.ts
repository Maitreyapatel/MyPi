import type { DatabaseSync } from 'node:sqlite';
import { memoryMap, projectHub, projectLabelMap } from '@mypi/memory';
import { Ideas, TaskStore } from '@mypi/research';
import { agentLine, UserError, type ChartSpec, type ShowSpec, type TableSpec } from '@mypi/shared';

/** Named data sources the assistant can chart. MyPi fills the numbers from its database. */
export const SOURCES = {
  run_metric: 'one run: every experiment’s metric, kept vs not, with the noise band (needs run)',
  best_so_far: 'runs over time: the best value after each experiment (needs runs)',
  compare_runs: 'runs side by side: baseline, best, change, experiments, verdict (needs runs)',
  by_idea: 'one run: experiments and wins per idea (needs run)',
  by_model: 'experiments and wins per model (needs run or runs)',
  notes_by_topic: 'notes per topic in a project (needs scope; "profile" for you)',
  notes_over_time: 'notes saved per week (scope optional)',
} as const;
export type SourceName = keyof typeof SOURCES;
export interface SourceArgs {
  run?: string | undefined;
  runs?: string[] | undefined;
  scope?: string | undefined;
}
const round = (v: number) => Number(v.toPrecision(6));
const pct = (base: number | null, best: number | null) =>
  base && best !== null ? `${(((best - base) / Math.abs(base)) * 100).toFixed(1)}%` : '—';

export function fillSource(db: DatabaseSync, source: string, args: SourceArgs): ShowSpec {
  const store = new TaskStore(db);
  const task = (id: string | undefined) => {
    const found = id
      ? (store.get(id) ?? store.list(200).find((t) => t.name === id || t.id.startsWith(id)))
      : undefined;
    if (!found) throw new UserError(`No run ${id ?? '(missing run)'}. Use research list first.`);
    return found;
  };
  const tasks = () => {
    const ids = args.runs?.length ? args.runs : args.run ? [args.run] : [];
    if (!ids.length) throw new UserError('Name the runs to chart.');
    return ids.slice(0, 8).map(task);
  };
  switch (source) {
    case 'run_metric': {
      const t = task(args.run);
      const done = store.experiments(t.id).filter((e) => e.metric !== null);
      const cal = t.calibration;
      const chart: ChartSpec = {
        kind: 'scatter',
        title: `${t.name}: ${t.metricName ?? 'metric'} per experiment`,
        x: 'experiment',
        y: t.metricName ?? 'metric',
        series: [
          {
            name: 'kept',
            points: done.filter((e) => e.status === 'kept').map((e) => [e.n, round(e.metric!)]),
          },
          {
            name: 'not kept',
            points: done.filter((e) => e.status !== 'kept').map((e) => [e.n, round(e.metric!)]),
          },
        ],
        band: cal
          ? {
              lo: round(cal.mean - cal.sd),
              hi: round(cal.mean + cal.sd),
              label: 'baseline ± noise',
            }
          : null,
      };
      return {
        source,
        title: chart.title,
        chart,
        note: `${done.length} measured experiments; baseline ${t.baseline}, best ${t.best}.`,
      };
    }
    case 'best_so_far': {
      const list = tasks();
      const chart: ChartSpec = {
        kind: 'line',
        title: `Best ${list[0]!.metricName ?? 'metric'} so far`,
        x: 'experiment',
        y: list[0]!.metricName ?? 'metric',
        series: list.map((t) => {
          let best = t.baseline;
          const points: [number, number][] = best === null ? [] : [[0, round(best)]];
          for (const e of store.experiments(t.id))
            if (e.status === 'kept' && e.metric !== null)
              points.push([e.n, round((best = e.metric))]);
          if (best !== null && t.experiments) points.push([t.experiments, round(best)]);
          return { name: t.name, points };
        }),
      };
      return { source, title: chart.title, chart };
    }
    case 'compare_runs': {
      const list = tasks();
      const table: TableSpec = {
        columns: ['Run', 'Metric', 'Baseline', 'Best', 'Change', 'Experiments', 'Kept', 'Checked'],
        rows: list.map((t) => [
          t.name,
          t.metricName,
          t.baseline,
          t.best,
          pct(t.baseline, t.best),
          t.experiments,
          t.kept,
          t.confirmation?.verdict ?? '—',
        ]),
      };
      const chart: ChartSpec = {
        kind: 'bar',
        title: 'Baseline and best',
        x: 'run',
        y: list[0]!.metricName ?? 'metric',
        labels: list.map((t) => t.name),
        series: [
          { name: 'baseline', points: list.map((t, i) => [i, round(t.baseline ?? 0)]) },
          { name: 'best', points: list.map((t, i) => [i, round(t.best ?? 0)]) },
        ],
      };
      return { source, title: 'Runs compared', table, chart };
    }
    case 'by_idea': {
      const t = task(args.run);
      const ideas = new Ideas(db).list(t.id).filter((i) => i.experiments > 0);
      const chart: ChartSpec = {
        kind: 'bar',
        title: `${t.name}: experiments per idea`,
        x: 'idea',
        y: 'experiments',
        labels: ideas.map((i) => i.title.slice(0, 40)),
        series: [
          { name: 'tried', points: ideas.map((i, n) => [n, i.experiments]) },
          { name: 'kept', points: ideas.map((i, n) => [n, i.kept]) },
        ],
      };
      return { source, title: chart.title, chart };
    }
    case 'by_model': {
      const list = tasks();
      const rows = db
        .prepare(
          `SELECT coalesce(model, 'default') AS model, count(*) AS n, sum(status = 'kept') AS kept
           FROM experiments WHERE task IN (${list.map(() => '?').join(',')}) GROUP BY 1 ORDER BY 2 DESC`,
        )
        .all(...list.map((t) => t.id)) as { model: string; n: number; kept: number }[];
      return {
        source,
        title: 'Experiments by model',
        table: {
          columns: ['Model', 'Experiments', 'Kept'],
          rows: rows.map((r) => [r.model, Number(r.n), Number(r.kept)]),
        },
      };
    }
    case 'notes_by_topic': {
      const hub = projectHub(db, args.scope ?? 'profile');
      const groups = hub.groups.filter((g) => g.notes.length);
      const chart: ChartSpec = {
        kind: 'bar',
        title: `${hub.name}: notes per topic`,
        x: 'topic',
        y: 'notes',
        labels: groups.map((g) => g.topic?.name ?? 'Unsorted'),
        series: [{ name: 'notes', points: groups.map((g, i) => [i, g.notes.length]) }],
      };
      return { source, title: chart.title, chart };
    }
    case 'notes_over_time': {
      const scope = args.scope;
      const rows = (
        scope && scope !== 'profile'
          ? db
              .prepare(
                `SELECT created FROM items WHERE status IN ('active','pinned') AND project = ?`,
              )
              .all(scope)
          : scope === 'profile'
            ? db
                .prepare(
                  `SELECT created FROM items WHERE status IN ('active','pinned') AND kind = 'profile'`,
                )
                .all()
            : db.prepare(`SELECT created FROM items WHERE status IN ('active','pinned')`).all()
      ) as { created: number }[];
      const week = 7 * 86_400_000;
      const counts = new Map<number, number>();
      for (const r of rows) {
        const w = Math.floor(Number(r.created) / week);
        counts.set(w, (counts.get(w) ?? 0) + 1);
      }
      const weeks = [...counts.keys()].sort((a, b) => a - b).slice(-26);
      const chart: ChartSpec = {
        kind: 'bar',
        title: 'Notes saved per week',
        x: 'week',
        y: 'notes',
        labels: weeks.map((w) => new Date(w * week).toISOString().slice(5, 10)),
        series: [{ name: 'notes', points: weeks.map((w, i) => [i, counts.get(w)!]) }],
      };
      return { source, title: chart.title, chart };
    }
    default:
      throw new UserError(
        `Unknown source ${source}. Use one of: ${Object.keys(SOURCES).join(', ')}.`,
      );
  }
}
/** A compact text the model gets back instead of the data (it already sees the chart's summary). */
export function describeShow(spec: ShowSpec): string {
  const lines = [`Shown to the owner: ${spec.title}.`];
  if (spec.note) lines.push(spec.note);
  if (spec.table)
    lines.push(
      [
        spec.table.columns.join(' | '),
        ...spec.table.rows.slice(0, 12).map((r) => r.map((c) => c ?? '—').join(' | ')),
      ].join('\n'),
    );
  else if (spec.chart)
    for (const s of spec.chart.series.slice(0, 6)) {
      const ys = s.points.map((p) => p[1]);
      if (ys.length)
        lines.push(
          `${s.name}: ${ys.length} points, min ${Math.min(...ys)}, max ${Math.max(...ys)}, last ${ys.at(-1)}`,
        );
    }
  return lines.join('\n');
}
/** The memory map in a few lines, for the start of a global chat. */
export function mapSummary(db: DatabaseSync, budget = 3200): string {
  const map = memoryMap(db);
  const lines = [
    `Profile: ${map.profile.notes} notes${map.profile.topics.length ? ` (${map.profile.topics.map((t) => t.name).join(', ')})` : ''}`,
  ];
  for (const p of map.projects) {
    const line = `${agentLine(p.name)} [scope ${p.scope}]: ${p.notes} notes, ${p.runs} runs${p.topics.length ? `; topics ${p.topics.map((t) => t.name).join(', ')}` : ''}`;
    if (lines.join('\n').length + line.length > budget) break;
    lines.push(line);
  }
  const name = (scope: string) =>
    agentLine(map.projects.find((p) => p.scope === scope)?.name ?? scope);
  for (const x of map.suggestions)
    lines.push(`Possible duplicate: ${name(x.from)} and ${name(x.into)} (${x.why})`);
  return lines.join('\n');
}
/** A project by id, display name or folder name ("profile" or "you": notes about the owner). */
export function findScope(db: DatabaseSync, text: string): { scope: string; name: string } {
  const want = text.trim().toLowerCase();
  if (want === 'profile' || want === 'you') return { scope: 'profile', name: 'About you' };
  const labels = projectLabelMap(db);
  const hits = [...labels].filter(
    ([id, label]) => id.toLowerCase() === want || label.toLowerCase() === want,
  );
  const loose = hits.length
    ? hits
    : [...labels].filter(([, l]) => l.toLowerCase().startsWith(want));
  if (loose.length === 1) return { scope: loose[0]![0], name: loose[0]![1] };
  throw new UserError(
    `${loose.length ? 'Several' : 'No'} projects match "${text}".`,
    `Use one of: ${[...labels.values()].slice(0, 20).join(', ')}.`,
  );
}
