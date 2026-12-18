// A watch (0.31, ADR 0010) as the pages say it: its schedule, values and headline in words, its
// chart, and a Build's measured commits. Pure, with types only from @mypi/shared and the words by
// relative path, as work/list.ts is: the Work list builds its rows with it, and MyPi Cloud compiles
// it with the rest of the page.
import type { ChartSeries, ChartSpec, WatchMeasurement, WatchView } from '@mypi/shared';
import {
  readableNumber,
  readableNumbers,
  type Word,
} from '../../../../packages/shared/src/words.js';
import { metricTitle } from '../util.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const two = (n: number) => String(n).padStart(2, '0');
/** A minute of the day as a clock reads it: 120 → "02:00". */
export const clock = (minute: number) => `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
export const shortSha = (commit: string | null | undefined) => (commit ?? '').slice(0, 7);

/** A schedule in words: "every hour", "every 6 hours", "every day", "every day at 02:00". */
export function scheduleWords(w: Pick<WatchView, 'everyMs' | 'atMinute'>): string {
  if (w.atMinute !== null) return `every day at ${clock(w.atMinute)}`;
  const ms = w.everyMs ?? DAY;
  if (ms % DAY === 0) return ms === DAY ? 'every day' : `every ${ms / DAY} days`;
  if (ms % HOUR === 0) return ms === HOUR ? 'every hour' : `every ${ms / HOUR} hours`;
  return `every ${Math.round(ms / MINUTE)} min`;
}
/** The choices of the schedule menu: every hour, every 6 hours, or every day at a time. */
export type ScheduleChoice = { every: '1h' | '6h' } | { at: string };
/**
 * The menu's choice for a watch's schedule, or null when the menu has none for it (one set in a
 * terminal, such as every 24 hours).
 */
export function scheduleChoice(w: Pick<WatchView, 'everyMs' | 'atMinute'>): ScheduleChoice | null {
  if (w.atMinute !== null) return { at: clock(w.atMinute) };
  if (w.everyMs === HOUR) return { every: '1h' };
  if (w.everyMs === 6 * HOUR) return { every: '6h' };
  return null;
}
/** When a watch measures next, in a few words; nothing while it is paused. */
export function nextWords(w: Pick<WatchView, 'state' | 'measuring' | 'nextAt'>, now = Date.now()) {
  if (w.state === 'paused') return '';
  if (w.measuring) return 'measuring now';
  if (w.nextAt <= now) return 'measures soon';
  const at = new Date(w.nextAt).toLocaleString(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `next ${at}`;
}

/** A unit read from a metric's name ("latency_ms" → "ms"), when it ends with one. */
export function unitOf(metric: string | null | undefined): string {
  const unit = /(?:^|[_\s.-])(ms|s|sec|seconds|us|ns|kb|mb|gb|bytes|pct|percent)$/i.exec(
    metric ?? '',
  )?.[1];
  if (!unit) return '';
  const lower = unit.toLowerCase();
  if (lower === 'pct' || lower === 'percent') return '%';
  if (lower === 'sec' || lower === 'seconds') return 's';
  return ['kb', 'mb', 'gb'].includes(lower) ? lower.toUpperCase() : lower;
}
/**
 * A watched value: "640 ms", "12%", or passes and fails for a Build's acceptance. Its number reads
 * as people read it (0.32), and never the same as a different value read `beside` it.
 */
export function valueText(
  w: Pick<WatchView, 'kind' | 'metric'>,
  value: number | null,
  beside: number | null = null,
): string {
  if (value === null) return '—';
  if (w.kind === 'build') return value >= 1 ? 'passes' : 'fails';
  const unit = unitOf(w.metric);
  return `${readableNumbers([value, beside])[0]}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}
/** A watch's values and schedule in one line: "main · good 512 ms · last 640 ms · every day". */
export function watchProgress(w: WatchView): string {
  const last =
    w.lastValue !== null && w.lastCommit !== w.goodCommit
      ? `last ${valueText(w, w.lastValue, w.goodValue)}`
      : '';
  return [
    w.branch,
    w.goodValue === null
      ? 'not measured yet'
      : `good ${valueText(w, w.goodValue, last ? w.lastValue : null)}`,
    last,
    scheduleWords(w),
  ]
    .filter(Boolean)
    .join(' · ');
}
/** How far worse than the good value counts: the spec's minimum, else twice the noise. */
export const watchMargin = (w: Pick<WatchView, 'threshold' | 'noiseSd'>) =>
  (w.threshold ?? 0) > 0 ? w.threshold! : 2 * (w.noiseSd ?? 0);
const firstLine = (text: string | null | undefined) => (text ?? '').trim().split('\n')[0]!.trim();
/** What a watch that got worse or could not measure says first, as Today says it. */
export function watchHeadline(w: Pick<WatchView, 'state' | 'reason' | 'lastError' | 'name'>) {
  if (w.state === 'failing') return `Could not measure: ${firstLine(w.lastError) || 'unknown'}`;
  return w.reason ?? `${w.name} got worse`;
}
/** The first lines of an error, for the page to show under its headline. */
export const errorLines = (text: string | null | undefined, most = 8) =>
  (text ?? '').trim().split('\n').slice(0, most).join('\n');

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
/**
 * An Improve watch's chart: one dot per measurement in the order they were made, the good value
 * as a line, and the band where it stays quiet (good ± margin). While it is worse, the runs of the
 * commit it got worse at are a series of their own. Null for a Build, or before any value.
 */
export function watchChart(w: WatchView, history: WatchMeasurement[]): ChartSpec | null {
  const measured = history.filter((m) => m.value !== null);
  if (w.kind === 'build' || !measured.length) return null;
  const worse = w.state === 'tripped' ? w.trippedCommit : null;
  const dots = (name: string, keep: (m: WatchMeasurement) => boolean): ChartSeries => {
    const at = measured.flatMap((m, i) => (keep(m) ? [i] : []));
    return {
      name,
      style: 'dots',
      points: at.map((i) => [i, measured[i]!.value!]),
      tips: at.map((i) => {
        const commit = measured[i]!.commit;
        return `${shortSha(commit)}${commit && commit === w.goodCommit ? ' · the good commit' : ''}`;
      }),
    };
  };
  const good = w.goodValue;
  const margin = watchMargin(w);
  const series: ChartSeries[] = [
    dots('measured', (m) => !worse || m.commit !== worse),
    ...(good === null
      ? []
      : [
          {
            name: 'good value',
            style: 'line' as const,
            points: measured.map((_, i): [number, number] => [i, good]),
          },
        ]),
    ...(worse ? [dots(`got worse at ${shortSha(worse)}`, (m) => m.commit === worse)] : []),
  ];
  return {
    kind: 'scatter',
    title: metricTitle(w.metric, w.direction),
    x: 'measured',
    y: w.metric ?? 'metric',
    labels: measured.map((m) => when(m.at)),
    series: series.filter((s) => s.points.length),
    band:
      good !== null && margin > 0
        ? { lo: good - margin, hi: good + margin, label: `good ± ${readableNumber(margin)}` }
        : null,
  };
}

/** One commit a Build watch measured: how its acceptance went, and when it was last run. */
export interface BuildCommit {
  commit: string | null;
  at: number;
  word: Word;
}
/**
 * A Build watch's measured commits, newest first: passes, fails, or how many runs passed. A value
 * of 1 or more passes (acceptance scored by its exit code gives 1 or 0). The watch's own decision
 * wins for its good commit, and for the commit it got worse at.
 */
export function buildCommits(w: WatchView, history: WatchMeasurement[], most = 20): BuildCommit[] {
  const byCommit = new Map<string, WatchMeasurement[]>();
  for (const m of history) {
    const key = m.commit ?? '';
    byCommit.set(key, [...(byCommit.get(key) ?? []), m]);
  }
  return [...byCommit]
    .map(([commit, runs]): BuildCommit => {
      const values = runs.flatMap((m) => (m.value === null ? [] : [m.value]));
      const passed = values.filter((v) => v >= 1).length;
      const word: Word =
        w.state === 'tripped' && commit === w.trippedCommit
          ? { label: 'fails', tone: 'bad' }
          : commit === w.goodCommit && w.goodValue !== null
            ? { label: 'passes', tone: 'good' }
            : !values.length
              ? { label: 'could not measure', tone: 'warn' }
              : passed === values.length
                ? { label: 'passes', tone: 'good' }
                : passed === 0
                  ? { label: 'fails', tone: 'bad' }
                  : { label: `passed ${passed} of ${values.length}`, tone: 'warn' };
      return { commit: commit || null, at: Math.max(...runs.map((m) => m.at)), word };
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, most);
}
