import type { ChartSpec, ExperimentView, ResearchSnapshot, TaskView } from '@mypi/shared';
import { Chart } from '../ui/Chart.js';
import { fmt } from '../util.js';
import { RigorCard } from './Rigor.js';

const shown = (e: ExperimentView) =>
  e.status !== 'running' && e.status !== 'cancelled' && e.status !== 'withdrawn';
/** Metric per experiment (kept vs not), the best-so-far step line, and the measured noise band. */
export function RunChart({ task, experiments }: { task: TaskView; experiments: ExperimentView[] }) {
  const list = experiments.filter((e) => shown(e) && e.metric !== null);
  if (!list.length || task.baseline === null)
    return (
      <p className="muted small chart-empty">
        The chart appears after the first measured experiment.
      </p>
    );
  let best = task.baseline;
  const steps: [number, number][] = [[0, best]];
  for (const e of list) if (e.status === 'kept') steps.push([e.n, (best = e.metric!)]);
  steps.push([list.at(-1)!.n, best]);
  const dots = (kept: boolean) => list.filter((e) => (e.status === 'kept') === kept);
  const series = (name: string, items: ExperimentView[]) => ({
    name,
    style: 'dots' as const,
    points: items.map((e) => [e.n, e.metric!] as [number, number]),
    tips: items.map((e) => `#${e.n} agent ${e.lane}: ${(e.hypothesis ?? '').slice(0, 80)}`),
  });
  const cal = task.calibration;
  const spec: ChartSpec = {
    kind: 'scatter',
    title: `${task.metricName ?? 'Metric'} (${task.direction === 'maximize' ? 'higher' : 'lower'} is better)`,
    x: 'experiment',
    y: task.metricName ?? 'metric',
    series: [
      { name: 'best so far', style: 'step', points: steps },
      series('kept', dots(true)),
      series('not kept', dots(false)),
    ],
    band: cal
      ? {
          lo: cal.mean - (task.noise?.used ?? cal.sd),
          hi: cal.mean + (task.noise?.used ?? cal.sd),
          label: 'baseline ± noise',
        }
      : null,
  };
  return <Chart spec={spec} />;
}
export function Timeline({ snap, limit = 30 }: { snap: ResearchSnapshot; limit?: number }) {
  const items = snap.timeline.slice(-limit).reverse();
  if (!items.length) return <p className="muted small">Nothing has happened yet.</p>;
  return (
    <ol className="timeline">
      {items.map((e) => (
        <li key={e.seq} className={e.type.replace(/\./g, '-')}>
          <time className="muted small">{new Date(e.at).toLocaleTimeString()}</time> {e.text}
        </li>
      ))}
    </ol>
  );
}
export function OverviewTab({ snap }: { snap: ResearchSnapshot }) {
  const { task } = snap;
  const kept = snap.experiments.filter((e) => e.status === 'kept');
  return (
    <div className="overview">
      <RigorCard task={task} />
      {task.kind !== 'explore' && <RunChart task={task} experiments={snap.experiments} />}
      <div className="split">
        <section>
          {task.kind === 'optimize' && kept.length > 0 && (
            <>
              <h3>Leaderboard</h3>
              <ol className="leaderboard">
                {[...kept]
                  .sort(
                    (a, b) =>
                      ((a.metric ?? 0) - (b.metric ?? 0)) *
                      (task.direction === 'minimize' ? 1 : -1),
                  )
                  .slice(0, 5)
                  .map((e, i) => (
                    <li key={e.n}>
                      <strong>{fmt(e.metric)}</strong> #{e.n} {e.hypothesis}{' '}
                      {i === 0 && task.confirmation && (
                        <span
                          className={`badge verdict ${task.confirmation.verdict.replace(' ', '-')}`}
                        >
                          {task.confirmation.verdict}
                        </span>
                      )}
                    </li>
                  ))}
              </ol>
            </>
          )}
          <h3>{task.kind === 'explore' ? 'Investigations with findings' : 'What worked'}</h3>
          {kept.length ? (
            <ul className="plain">
              {kept
                .slice(-8)
                .reverse()
                .map((e) => (
                  <li key={e.n}>
                    <strong>#{e.n}</strong> {e.hypothesis}{' '}
                    <span className="good">{fmt(e.metric)}</span>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="muted small">Nothing has beaten the baseline yet.</p>
          )}
          {snap.findings.length > 0 && (
            <>
              <h3>Findings</h3>
              <ul className="plain">
                {snap.findings
                  .filter((f) => f.status === 'active')
                  .slice(-8)
                  .map((f) => (
                    <li key={f.id}>{f.text}</li>
                  ))}
              </ul>
            </>
          )}
        </section>
        <section>
          <h3>Timeline</h3>
          <Timeline snap={snap} />
        </section>
      </div>
    </div>
  );
}
