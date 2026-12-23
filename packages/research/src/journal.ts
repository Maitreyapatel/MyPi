import { existsSync } from 'node:fs';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  agentsSaid,
  agentsSaidLine,
  attemptResult,
  movedWords,
  noteWords,
  readableNumber,
  readableNumbers,
  resultCounts,
  runState,
  truncate,
  type ExperimentView,
  type FindingView,
  type ItemRow,
} from '@mypi/shared';
import { constantItems } from './per-item.js';
import { maxRunsOf } from './policy.js';
import { exploreReport } from './explore.js';
import { firstReason, opinionSentence } from './opinion.js';
import { endReason, nothingMeasured, unmeasured } from './ending.js';
import type { TaskRecord } from './store.js';

/** Every digit worth keeping: for results.tsv, which is data. */
const fmt = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : Number(value.toPrecision(6)).toString();
/** A number as people read it (0.32): in the report, the chart and the event lines. */
const num = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : readableNumber(value);
const signed = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : `${value > 0 ? '+' : ''}${num(value)}`;
/** Numbers read side by side (0.32): a best never reads as a different start. Missing: "—". */
const nums = (...values: (number | null | undefined)[]) =>
  readableNumbers(values).map((text) => text ?? '—');
/** An attempt's result word, and what it tried or why it stopped, as people read them (0.32). */
const resultWord = (e: ExperimentView, direction: string | null) =>
  attemptResult(e, direction).label;
const tried = (e: ExperimentView) => e.hypothesis ?? noteWords(e.note ?? '');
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
      return `<circle cx="${x(i + 1)}" cy="${y(e.metric)}" r="4" fill="${color}"><title>#${e.n} ${resultWord(e, task.direction)}: ${num(e.metric)}</title></circle>`;
    })
    .join('');
  const label = `${task.metricName ?? 'metric'} (${task.direction ?? ''}) — green: kept, grey: not kept`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="sans-serif" font-size="11">`,
    `<rect width="${w}" height="${h}" fill="white"/>`,
    `<text x="${pad}" y="16" fill="#374151">${label}</text>`,
    `<line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#d1d5db"/>`,
    `<text x="4" y="${y(max) + 4}" fill="#6b7280">${num(max)}</text>`,
    `<text x="4" y="${y(min) + 4}" fill="#6b7280">${num(min)}</text>`,
    `<polyline points="${bestLine.join(' ')}" fill="none" stroke="#2563eb" stroke-width="2"/>`,
    `<circle cx="${x(0)}" cy="${y(task.baseline ?? values[0]!)}" r="4" fill="#2563eb"><title>baseline ${num(task.baseline)}</title></circle>`,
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

/**
 * The result as the paired runs at the end measured it (baseline and best alternately), not the
 * best of the noisy runs during the run, which tends to overstate the gain.
 */
export function confirmedResult(task: TaskRecord): string | null {
  const c = task.confirmation;
  if (!c || !c.pairs.length || task.spec?.kind !== 'optimize') return null;
  // Said as the number moved (0.32): "10,237 lower (better, 16.3%; …)", not "improved by
  // +10237.1" for a lower-is-better metric.
  const moved = (gain: number) => movedWords(gain, task.direction);
  const [low, high] = c.ci;
  const a = Math.min(Math.abs(low), Math.abs(high));
  const b = Math.max(Math.abs(low), Math.abs(high));
  const interval = !Number.isFinite(low)
    ? ''
    : readableNumber(a) === readableNumber(b) && Math.sign(low) === Math.sign(high)
      ? `95% interval ${moved(low)}; `
      : (low > 0 && high > 0) || (low < 0 && high < 0)
        ? // One side: "9,605 to 10,869 lower", the smaller amount first.
          `95% interval ${readableNumber(a)} to ${moved(low > 0 ? b : -b)}; `
        : `95% interval ${moved(low)} to ${moved(high)}; `;
  const runs = `${interval}${c.pairs.length} paired runs`;
  const share =
    c.relative !== null && Number.isFinite(c.relative)
      ? `, ${readableNumber(Math.abs(c.relative))}%`
      : '';
  if (c.verdict === 'confirmed')
    return `${task.metricName} ${moved(c.effect)} (better${share}; ${runs}): confirmed.`;
  if (c.verdict === 'worse')
    return `${task.metricName} ${moved(c.effect)} (worse${share}; ${runs}).`;
  if (c.verdict === 'not confirmed')
    return `no confirmed gain. Measured side by side, it was ${moved(c.effect)} (${runs}): within noise.`;
  return c.line;
}
/** How noisy the metric is, how each change was measured, and what size of gain the run can find. */
export function noiseLine(task: TaskRecord): string {
  const cal = task.calibration!;
  const runs = cal.repeat === 1 ? '1 run' : `${cal.repeat} runs`;
  const most = task.spec ? maxRunsOf(task.spec) : cal.repeat;
  const [sd, threshold, detectable] = nums(cal.sd, cal.threshold, cal.detectable);
  return [
    `Noise: ±${sd} between identical runs (${cal.runs.length} baseline runs).`,
    `Each change got ${runs} up front${most > cal.repeat ? ` and up to ${most} when it looked promising` : ''}; a gain counted when it beat the noise${cal.threshold > 0 ? ` and your minimum of ${threshold}` : ''}.`,
    ...(cal.detectable !== undefined && cal.sd > 0
      ? [
          `The run finds a true gain of about ${detectable} 4 times in 5; smaller gains are often missed.`,
        ]
      : []),
  ].join(' ');
}
/** The report's lines that only mean something next to its files on this computer. */
const CHART_LINE = '![metric chart](chart.svg)';
const FILES_LINE = 'Raw rows: results.tsv · agent transcripts: sessions/';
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
  // In people's words (0.32): "1 kept, 4 no real gain, 1 broke".
  const counts = resultCounts(experiments, task.direction);
  const [start, best] = nums(task.baseline, task.best);
  const [pooled, used] = nums(task.noise?.sd, task.noise?.used);
  const fence = '```';
  // No attempt measured (0.32): the result says why, not "X → X (0.0%)".
  const why = unmeasured(task, all);
  // Nothing kept (0.32): what the agents said when they withdrew, after the result.
  const said = kept.length ? null : agentsSaid(all);
  const saying = said && !why?.includes(said) ? ` ${agentsSaidLine(said)}` : '';
  const lines = [
    `# Research report: ${task.name}`,
    '',
    `**Goal:** ${task.spec?.goal ?? ''}`,
    '',
    ...(why
      ? [`**Result:** ${nothingMeasured(why)} ${experiments.length} attempts (${counts}).${saying}`]
      : confirmedResult(task)
        ? [
            `**Result:** ${confirmedResult(task)}`,
            `Best during the run: ${task.metricName} ${start} → ${best}${change} after ${experiments.length} experiments (${counts || 'none'}). A best picked from noisy runs tends to overstate the gain; the paired runs above are the measure.`,
          ]
        : [
            `**Result:** ${task.metricName} ${start} → ${best}${change} after ${experiments.length} experiments (${counts || 'none'}).${saying}`,
          ]),
    `${task.state === 'stopped' ? 'Stopped' : 'Ended'} because: ${endReason(task.stopReason ?? task.state, why).replace(/\.+$/, '')}. Branch: \`${task.branch ?? '—'}\`. Tokens: ${(task.tokensIn + task.tokensOut).toLocaleString('en-US')}${task.cost ? `, est. API cost $${task.cost.toFixed(2)}` : ''}.${cancelled ? ` ${cancelled} attempts stopped early, at a provider limit or by you, and are not counted.` : ''}${withdrawn.length ? ` ${withdrawn.length} were stopped by their agents and are not counted.` : ''}`,
    '',
    // A Build run's second opinion (0.31) has its word after the check line, or alone without one.
    ...(task.confirmation
      ? [
          `**Checked again:** ${[task.confirmation.line, opinionSentence(task)].filter(Boolean).join(' ')}`,
          '',
        ]
      : opinionSentence(task)
        ? [`**${opinionSentence(task)}**`, '']
        : []),
    ...(task.calibration
      ? [
          noiseLine(task),
          ...(task.noise && task.noise.df > task.calibration.runs.length - 1
            ? [
                `Measured during the run: ±${pooled} from ${task.noise.runs} runs on ${task.noise.versions} versions; the keep rule used ±${used}${task.noise.source === 'tasks' ? ', estimated task by task' : ''}.`,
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
    CHART_LINE,
    '',
    '## What worked',
    '',
    ...(kept.length
      ? kept.map((e) => `- #${e.n} ${e.hypothesis ?? ''} → ${num(e.metric)} (${signed(e.delta)})`)
      : [`- ${why ? nothingMeasured(why) : 'Nothing beat the baseline.'}`]),
    '',
    ...(extras.diffStat ? ['Changes on the branch:', '', fence, extras.diffStat, fence, ''] : []),
    '## What did not work',
    '',
    ...(failed.length
      ? failed.map(
          (e) =>
            `- #${e.n} ${resultWord(e, task.direction)}: ${truncate(tried(e), 200)}${e.metric !== null ? ` (${num(e.metric)})` : ''}`,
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
    '| # | agent | result | metric | change | hypothesis |',
    '|---|---|---|---|---|---|',
    ...experiments.map(
      (e) =>
        `| ${e.n} | ${e.lane} | ${resultWord(e, task.direction)} | ${num(e.metric)} | ${signed(e.delta)} | ${truncate(tried(e).replace(/\|/g, '/'), 120)} |`,
    ),
    '',
    FILES_LINE,
    '',
  ];
  return lines.join('\n');
}

/**
 * A report for a pull request (0.33): without the chart and the line naming its files, which
 * stay on this computer and would show as a broken image and dead names on GitHub.
 */
export function reportForPullRequest(report: string): string {
  return report
    .split('\n')
    .filter((line) => line !== CHART_LINE && line !== FILES_LINE)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
          ...moved.slice(0, 60).map((i) => {
            const [baseline, best, min, max] = nums(i.baseline, i.best, i.min, i.max);
            return `| ${i.name.replace(/\|/g, '/')} | ${baseline} | ${best} | ${min}–${max} | ${i.runs} |`;
          }),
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
          '| # | result | metric | hypothesis |',
          '|---|---|---|---|',
          ...experiments.map(
            (e) =>
              `| ${e.n} | ${resultWord(e, task.direction)} | ${num(e.metric)} | ${truncate(tried(e).replace(/\|/g, '/'), 120)} |`,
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

/**
 * Who reads an event's line (0.32). People (the terminal, the page, the log) get the words of
 * words.ts and three significant digits, for a run that is better `direction`; agents get the raw
 * words and every digit.
 */
export interface EventReader {
  people?: boolean;
  direction?: string | null;
}
/** One readable line for a research event (CLI log, notifications). Null for noise. */
export function describeEvent(
  type: string,
  d: Record<string, unknown>,
  reader: EventReader = {},
): string | null {
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const value = (v: unknown) =>
    typeof v === 'number' ? (reader.people ? readableNumber(v) : fmt(v)) : s(v);
  // Two numbers read side by side: for people, a different one never reads the same (0.32).
  const values = (a: unknown, b: unknown): [string, string] => {
    if (!reader.people || typeof a !== 'number' || typeof b !== 'number')
      return [value(a), value(b)];
    const [x, y] = readableNumbers([a, b]);
    return [x!, y!];
  };
  const n = (v: unknown) => (typeof v === 'number' ? v : null);
  switch (type) {
    case 'research.state':
      return `state → ${s(d.state)}`;
    case 'research.baseline':
      return `baseline ${value(d.value)}`;
    case 'research.experiment': {
      if (d.state === 'kept') return null; // research.kept says it better
      if (d.state === 'started') return `#${s(d.n)} started (agent ${s(d.lane)})`;
      const note = reader.people ? noteWords(s(d.note)) : s(d.note);
      const result = reader.people
        ? attemptResult(
            {
              status: s(d.state),
              note: s(d.note),
              delta: n(d.delta),
              decision: (d.decision as { gain?: number | null } | null | undefined) ?? null,
            },
            reader.direction,
          ).label
        : s(d.state);
      return `#${s(d.n)} ${result}${d.metric !== null && d.metric !== undefined ? ` ${value(d.metric)}` : ''}${d.hypothesis ? `: ${truncate(s(d.hypothesis), 100)}` : note ? ` (${truncate(note, 100)})` : ''}`;
    }
    case 'research.kept': {
      const [from, to] = values(d.previous, d.value);
      return `#${s(d.n)} kept: ${from} → ${to}${d.hypothesis ? ` · ${truncate(s(d.hypothesis), 100)}` : ''}`;
    }
    case 'research.note':
      return `note to ${s(d.target) === 'task' ? 'the team' : s(d.target)}: ${truncate(s(d.text), 140)}`;
    case 'research.paused':
      return `paused${d.resumeAt ? ` until ${new Date(Number(d.resumeAt)).toLocaleTimeString()}` : ''}: ${s(d.reason)}`;
    case 'research.limit': {
      // Said as what happened (0.32), not "provider limit: 1 agents allowed".
      const limit = Number(d.limit);
      const until = Number(d.cooldownUntil) > Date.now() ? Number(d.cooldownUntil) : null;
      const when = until ? ` until ${new Date(until).toLocaleTimeString()}` : ' for now';
      return Number.isFinite(limit) && limit > 0
        ? `The provider asked MyPi to slow down: ${limit} agent${limit === 1 ? '' : 's'} at a time${when}.`
        : `The provider asked MyPi to slow down${until ? when : ''}.`;
    }
    case 'research.failed':
      return `failed: ${s(d.error)}${d.resume ? ` Fix it, then continue: \`${s(d.resume)}\`.` : ''}`;
    case 'research.done': {
      const [from, to] = values(d.baseline, d.best);
      return `${reader.people ? runState({ state: s(d.state) }).label : s(d.state)}: ${from} → ${to}, ${s(d.kept)} kept of ${s(d.experiments)}`;
    }
    case 'research.pr':
      return `pull request open: ${s(d.url)}`;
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
    case 'research.opinion': {
      const n = d.n === null || d.n === undefined ? 'the result' : `#${s(d.n)}`;
      const reasons = Array.isArray(d.reasons) ? (d.reasons as unknown[]).map(String) : [];
      const why = reasons[0] ? truncate(firstReason({ reasons }), 160) : '';
      return d.verdict === 'pass'
        ? `the second opinion agrees with ${n}`
        : d.verdict === 'fail'
          ? `the second opinion says ${n} misses the goal: ${why}`
          : d.verdict === 'kept'
            ? `you kept ${n} over the second opinion`
            : `the second opinion could not read ${n}: ${why}`;
    }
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
    case 'research.confirmed': {
      // The stored line keeps 4 digits; people read its start and best as elsewhere (0.32).
      const line = s(d.line);
      const said = reader.people ? /^(\S+) → ([^\s:]+)/.exec(line) : null;
      if (!said || !Number.isFinite(Number(said[1])) || !Number.isFinite(Number(said[2])))
        return `checked again: ${line}`;
      const [start, best] = values(Number(said[1]), Number(said[2]));
      return `checked again: ${start} → ${best}${line.slice(said[0].length)}`;
    }
    case 'research.firmed': {
      const [again, selected] = values(d.again, d.selected);
      return `#${s(d.n)} kept; measured again, the new best is ${again} (it was chosen at ${selected})`;
    }
    case 'research.restarted':
      return 'restarted from the beginning with the current spec and commit';
    case 'research.recheck': {
      const [first, second] = values(d.first, d.second);
      return `#${s(d.n)} measured again: ${first} then ${second}, ${d.keep ? 'still better' : 'not better after all'}`;
    }
    case 'research.noise': {
      const [before, after] = values(d.before, d.after);
      return `noise is higher than calibrated: ±${before} → ±${after} (${s(d.runs)} runs on ${s(d.versions)} versions)`;
    }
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
