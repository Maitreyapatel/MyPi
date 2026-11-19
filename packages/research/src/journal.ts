import { existsSync } from 'node:fs';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { truncate, type ExperimentView, type FindingView, type ItemRow } from '@mypi/shared';
import { constantItems } from './per-item.js';
import { exploreReport } from './explore.js';
import type { TaskRecord } from './store.js';

const fmt = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : Number(value.toPrecision(6)).toString();
const signed = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : `${value > 0 ? '+' : ''}${fmt(value)}`;
const shown = (e: ExperimentView) =>
  e.status !== 'running' && e.status !== 'cancelled' && e.status !== 'withdrawn';

export async function appendResult(dir: string, e: ExperimentView) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'results.tsv');
  const header = existsSync(file) ? '' : 'n\tlane\tstatus\tmetric\tdelta\tseconds\thypothesis\n';
  const seconds = e.durationMs ? Math.round(e.durationMs / 1000) : '';
  const hypothesis = (e.hypothesis ?? e.note ?? '').replace(/\s+/g, ' ');
  const line = [e.n, e.lane, e.status, fmt(e.metric), fmt(e.delta), seconds, hypothesis].join('\t');
  await appendFile(file, `${header}${line}\n`, { mode: 0o600 });
}

/** A small SVG line chart of the metric across experiments (kept points green, best-so-far blue). */
export function chartSvg(task: TaskRecord, all: ExperimentView[]): string {
  const experiments = all.filter(shown);
  const points = experiments.filter((e) => e.metric !== null);
  const values = [task.baseline, ...points.map((e) => e.metric)].filter(
    (v): v is number => v !== null,
  );
  if (values.length < 2) return '';
  const w = 640;
  const h = 220;
  const pad = 36;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (n: number) => pad + (n / Math.max(1, experiments.length)) * (w - pad * 2);
  const y = (v: number) => h - pad - ((v - min) / span) * (h - pad * 2);
  let best = task.baseline ?? values[0]!;
  const bestLine: string[] = [`${x(0)},${y(best)}`];
  experiments.forEach((e, i) => {
    if (e.status === 'kept' && e.metric !== null) best = e.metric;
    bestLine.push(`${x(i + 1)},${y(best)}`);
  });
  const dots = experiments
    .map((e, i) => {
      if (e.metric === null) return '';
      const color = e.status === 'kept' ? '#16a34a' : '#9ca3af';
      return `<circle cx="${x(i + 1)}" cy="${y(e.metric)}" r="4" fill="${color}"><title>#${e.n} ${e.status}: ${fmt(e.metric)}</title></circle>`;
    })
    .join('');
  const label = `${task.metricName ?? 'metric'} (${task.direction ?? ''}) — green: kept, grey: discarded`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="sans-serif" font-size="11">`,
    `<rect width="${w}" height="${h}" fill="white"/>`,
    `<text x="${pad}" y="16" fill="#374151">${label}</text>`,
    `<line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#d1d5db"/>`,
    `<text x="4" y="${y(max) + 4}" fill="#6b7280">${fmt(max)}</text>`,
    `<text x="4" y="${y(min) + 4}" fill="#6b7280">${fmt(min)}</text>`,
    `<polyline points="${bestLine.join(' ')}" fill="none" stroke="#2563eb" stroke-width="2"/>`,
    `<circle cx="${x(0)}" cy="${y(task.baseline ?? values[0]!)}" r="4" fill="#2563eb"><title>baseline ${fmt(task.baseline)}</title></circle>`,
    dots,
    '</svg>',
  ].join('\n');
}

export interface ReportExtras {
  diffStat: string;
  lessons: string[];
  nextIdeas: string[];
  /** Directions the owner gave during the run. */
  notes?: string[];
  /** Per-item results, when the metric reports them. */
  items?: ItemRow[];
}

export function reportMarkdown(
  task: TaskRecord,
  all: ExperimentView[],
  extras: ReportExtras,
): string {
  const experiments = all.filter(shown);
  const cancelled = all.filter((e) => e.status === 'cancelled').length;
  const withdrawn = all.filter((e) => e.status === 'withdrawn');
  const kept = experiments.filter((e) => e.status === 'kept');
  const failed = experiments.filter((e) => e.status !== 'kept' && e.status !== 'running');
  const change =
    task.baseline !== null && task.best !== null && task.baseline !== 0
      ? ` (${(((task.best - task.baseline) / Math.abs(task.baseline)) * 100).toFixed(1)}%)`
      : '';
  const counts = ['kept', 'discarded', 'rejected', 'crashed', 'timeout']
    .map((s) => [s, experiments.filter((e) => e.status === s).length] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`)
    .join(', ');
  const fence = '```';
  const lines = [
    `# Research report: ${task.name}`,
    '',
    `**Goal:** ${task.spec?.goal ?? ''}`,
    '',
    `**Result:** ${task.metricName} ${fmt(task.baseline)} → ${fmt(task.best)}${change} after ${experiments.length} experiments (${counts || 'none'}).`,
    `${task.state === 'stopped' ? 'Stopped' : 'Ended'} because: ${(task.stopReason ?? task.state).replace(/\.+$/, '')}. Branch: \`${task.branch ?? '—'}\`. Tokens: ${task.tokensIn + task.tokensOut}${task.cost ? `, est. API cost $${task.cost.toFixed(2)}` : ''}.${cancelled ? ` ${cancelled} attempts were cancelled (provider limits or stops) and are not counted.` : ''}${withdrawn.length ? ` ${withdrawn.length} were withdrawn by their agents and are not counted.` : ''}`,
    '',
    ...(task.confirmation ? [`**Checked again:** ${task.confirmation.line}`, ''] : []),
    ...(task.calibration
      ? [
          `Noise: ±${fmt(task.calibration.sd)} between identical runs (${task.calibration.runs.length} baseline runs); each change was measured ${task.calibration.repeat}× and needed to gain at least ${fmt(task.calibration.threshold)}.`,
          ...(task.noise && task.noise.df > task.calibration.runs.length - 1
            ? [
                `Measured during the run: ±${fmt(task.noise.sd)} from ${task.noise.runs} runs on ${task.noise.versions} versions; the keep rule used ±${fmt(task.noise.used)}.`,
              ]
            : []),
          '',
        ]
      : []),
    ...(task.review.filter((r) => r.severity !== 'low').length
      ? [
          'Checks before the run:',
          '',
          ...task.review.filter((r) => r.severity !== 'low').map((r) => `- ${r.text}`),
          '',
        ]
      : []),
    '![metric chart](chart.svg)',
    '',
    '## What worked',
    '',
    ...(kept.length
      ? kept.map((e) => `- #${e.n} ${e.hypothesis ?? ''} → ${fmt(e.metric)} (${signed(e.delta)})`)
      : ['- Nothing beat the baseline.']),
    '',
    ...(extras.diffStat ? ['Changes on the branch:', '', fence, extras.diffStat, fence, ''] : []),
    '## What did not work',
    '',
    ...(failed.length
      ? failed.map(
          (e) =>
            `- #${e.n} ${e.status}: ${truncate(e.hypothesis ?? e.note ?? '', 200)}${e.metric !== null ? ` (${fmt(e.metric)})` : ''}`,
        )
      : ['- Nothing failed.']),
    '',
    ...(extras.items?.length ? itemSection(extras.items) : []),
    ...(extras.notes?.length
      ? ['## Your directions', '', ...extras.notes.map((n) => `- ${n}`), '']
      : []),
    ...(extras.lessons.length
      ? ['## Lessons', '', ...extras.lessons.map((l) => `- ${l}`), '']
      : []),
    ...(extras.nextIdeas.length
      ? ['## Next ideas', '', ...extras.nextIdeas.map((l) => `- ${l}`), '']
      : []),
    '## Experiments',
    '',
    '| # | agent | status | metric | change | hypothesis |',
    '|---|---|---|---|---|---|',
    ...experiments.map(
      (e) =>
        `| ${e.n} | ${e.lane} | ${e.status} | ${fmt(e.metric)} | ${signed(e.delta)} | ${truncate((e.hypothesis ?? e.note ?? '').replace(/\|/g, '/'), 120)} |`,
    ),
    '',
    'Raw rows: results.tsv · agent transcripts: sessions/',
    '',
  ];
  return lines.join('\n');
}

/** Per-item results: what moved, and which items never changed (they carry no signal). */
function itemSection(items: ItemRow[]): string[] {
  const moved = items.filter((i) => !i.constant);
  return [
    '## Per item',
    '',
    ...(constantItems(items) ? [constantItems(items)!, ''] : []),
    ...(moved.length
      ? [
          '| item | baseline | best | range | runs |',
          '|---|---|---|---|---|',
          ...moved
            .slice(0, 60)
            .map(
              (i) =>
                `| ${i.name.replace(/\|/g, '/')} | ${fmt(i.baseline)} | ${fmt(i.best)} | ${fmt(i.min)}–${fmt(i.max)} | ${i.runs} |`,
            ),
          '',
        ]
      : []),
  ];
}
/** A run that failed: what went wrong, what was kept, and how to continue it. */
export function failedReport(
  task: TaskRecord,
  all: ExperimentView[],
  command: string,
  printed?: string,
): string {
  const experiments = all.filter(shown);
  const resume = `\`${command} research resume ${task.id.slice(0, 8)}\``;
  return [
    `# Research report: ${task.name}`,
    '',
    `**Goal:** ${task.spec?.goal ?? task.goal}`,
    '',
    `**The run failed:** ${task.error ?? 'unknown error'}`,
    '',
    ...(printed?.trim() ? ['What it printed last:', '', '```', printed.trim(), '```', ''] : []),
    ...(all.length
      ? [
          `The baseline runs, finished experiments and the branch \`${task.branch ?? '—'}\` are kept.`,
          `Fix the cause, then continue with ${resume}.`,
        ]
      : [
          `Fix the cause (commit the fix if it is in the repository), then run ${resume}.`,
          'A run that stopped before its first experiment starts again from your current commit and spec.',
        ]),
    '',
    ...(experiments.length
      ? [
          '## Experiments so far',
          '',
          '| # | status | metric | hypothesis |',
          '|---|---|---|---|',
          ...experiments.map(
            (e) =>
              `| ${e.n} | ${e.status} | ${fmt(e.metric)} | ${truncate((e.hypothesis ?? e.note ?? '').replace(/\|/g, '/'), 120)} |`,
          ),
          '',
        ]
      : []),
  ].join('\n');
}
export async function writeFailedReport(
  dir: string,
  task: TaskRecord,
  experiments: ExperimentView[],
  command: string,
  printed?: string,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'report.md');
  await writeFile(path, failedReport(task, experiments, command, printed), { mode: 0o600 });
  return path;
}
/** Explore runs: findings and investigations instead of a metric chart. */
export async function writeExploreReport(
  dir: string,
  task: TaskRecord,
  experiments: ExperimentView[],
  findings: FindingView[],
  synthesis: string,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'report.md');
  await writeFile(path, exploreReport(task, experiments, findings, synthesis), { mode: 0o600 });
  return path;
}
export async function writeReport(
  dir: string,
  task: TaskRecord,
  experiments: ExperimentView[],
  extras: ReportExtras,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, 'chart.svg'), chartSvg(task, experiments), { mode: 0o600 });
  const path = join(dir, 'report.md');
  await writeFile(path, reportMarkdown(task, experiments, extras), { mode: 0o600 });
  return path;
}

/** One readable line for a research event (CLI log, notifications). Null for noise. */
export function describeEvent(type: string, d: Record<string, unknown>): string | null {
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const value = (v: unknown) => (typeof v === 'number' ? fmt(v) : s(v));
  switch (type) {
    case 'research.state':
      return `state → ${s(d.state)}`;
    case 'research.baseline':
      return `baseline ${value(d.value)}`;
    case 'research.experiment':
      if (d.state === 'kept') return null; // research.kept says it better
      return d.state === 'started'
        ? `#${s(d.n)} started (agent ${s(d.lane)})`
        : `#${s(d.n)} ${s(d.state)}${d.metric !== null && d.metric !== undefined ? ` ${value(d.metric)}` : ''}${d.hypothesis ? `: ${truncate(s(d.hypothesis), 100)}` : d.note ? ` (${truncate(s(d.note), 100)})` : ''}`;
    case 'research.kept':
      return `#${s(d.n)} kept: ${value(d.previous)} → ${value(d.value)}${d.hypothesis ? ` · ${truncate(s(d.hypothesis), 100)}` : ''}`;
    case 'research.note':
      return `note to ${s(d.target) === 'task' ? 'the team' : s(d.target)}: ${truncate(s(d.text), 140)}`;
    case 'research.paused':
      return `paused${d.resumeAt ? ` until ${new Date(Number(d.resumeAt)).toLocaleTimeString()}` : ''}: ${s(d.reason)}`;
    case 'research.limit':
      return `provider limit: ${s(d.limit)} agents allowed${Number(d.cooldownUntil) > Date.now() ? `, waiting until ${new Date(Number(d.cooldownUntil)).toLocaleTimeString()}` : ''}`;
    case 'research.failed':
      return `failed: ${s(d.error)}${d.resume ? ` Fix it, then continue: \`${s(d.resume)}\`.` : ''}`;
    case 'research.done':
      return `${s(d.state)}: ${value(d.baseline)} → ${value(d.best)}, ${s(d.kept)} kept of ${s(d.experiments)}`;
    case 'research.question':
      return `question #${s(d.id)}: ${truncate(s(d.text), 140)}`;
    case 'research.question.closed':
      return `question #${s(d.id)} answered by ${s(d.answeredBy)}: ${truncate(s(d.answer), 100)}`;
    case 'research.mode':
      return `mode → ${s(d.autonomy)}`;
    case 'research.agents':
      return `agents → ${s(d.count)}`;
    case 'research.focus':
      return null;
    case 'research.plan':
      return `plan: ${s(d.summary)}`;
    case 'research.chat':
      return `you talked with the lead: “${truncate(s(d.owner), 160)}”${d.reply ? ` → ${truncate(s(d.reply), 200)}` : ''}${d.wake ? ' (asked for a re-plan)' : ''}`;
    case 'research.flag':
      return `#${s(d.n)} flagged by the reviewer${d.held ? ' and held for you' : ''}: ${truncate(s(d.reason), 160)}`;
    case 'research.lead':
      return d.state === 'resting'
        ? 'the lead had errors and rests for an hour; agents keep working'
        : d.state === 'on' || d.state === 'off'
          ? `lead turned ${s(d.state)}`
          : null;
    case 'research.digest':
      return `update: ${truncate(s(d.text), 200)}`;
    case 'research.calibrated':
      return `calibrated: noise ±${value(d.sd)} over ${s(d.runs)} runs; each change measured ${s(d.repeat)}×`;
    case 'research.confirmed':
      return `checked again: ${s(d.line)}`;
    case 'research.recheck':
      return `#${s(d.n)} measured again: ${value(d.first)} then ${value(d.second)}, ${d.keep ? 'still better' : 'not better after all'}`;
    case 'research.noise':
      return `noise is higher than calibrated: ±${value(d.before)} → ±${value(d.after)} (${s(d.runs)} runs on ${s(d.versions)} versions)`;
    case 'research.supervisor':
      return d.kind === 'environment'
        ? `paused: the metric fails on the best version too (${truncate(s(d.notes), 120)})`
        : `many failures (${s(d.failed)} of ${s(d.window)}); the lead was asked to rethink`;
    case 'research.review':
      return `setup review: ${s(d.items)} notes${Number(d.high) ? `, ${s(d.high)} serious` : ''}`;
    case 'research.error':
      return `error: ${truncate(s(d.error), 200)}`;
    default:
      return null;
  }
}
