import { useEffect, useState } from 'react';
import type { ChartSpec, ExperimentView, ResearchSnapshot, TaskView } from '@mypi/shared';
import { EvidenceSection, NoEvidence, useEvidence } from '../evidence/EvidenceSection.js';
import { noEvidenceLine } from '../evidence/evidence.js';
import { host } from '../host.js';
import { href, replacePage } from '../routes.js';
import { useStore } from '../store.js';
import { Chart } from '../ui/Chart.js';
import { ago, metricTitle } from '../util.js';
import { attemptResult, readableNumbers, runState, waitsForProvider, WordBadge } from '../words.js';
import { Playbook } from './Playbook.js';
import { RigorCard } from './Rigor.js';
import { isLive } from './run.js';
import { WhatNext } from './WhatNext.js';

const shown = (e: ExperimentView) =>
  e.status !== 'running' && e.status !== 'cancelled' && e.status !== 'withdrawn';
/** Metric per experiment (kept vs not), the best-so-far step line, and the measured noise band. */
function RunChart({ task, experiments }: { task: TaskView; experiments: ExperimentView[] }) {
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
    title: metricTitle(task.metricName, task.direction),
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
/** Where the run is: what it does now, what comes next, and the agents at work. */
function Focus({ snap }: { snap: ResearchSnapshot }) {
  const activity = useStore((s) => s.activity);
  const { task } = snap;
  const working = snap.agents
    .filter((a) => a.ended === null)
    .map((a) => ({ ...a, ...(activity[a.id] ?? {}) }))
    .filter((a) => a.ended === null);
  const idea = (id: number | null) => snap.ideas.find((i) => i.id === id)?.title;
  // Paused by its provider's limit (0.32): until when, and that it goes on by itself.
  const waits = waitsForProvider(task);
  return (
    <section
      className={task.state === 'failed' ? 'focus failed' : 'focus'}
      aria-label="Where it is"
    >
      <div className="row spread">
        <h2>
          {waits
            ? runState(task).reason
            : (task.focus?.headline ??
              (isLive(task) ? 'Starting…' : (task.stopReason ?? runState(task).label)))}
        </h2>
        {task.focus && (
          <span className="muted small">
            {task.focus.by === 'lead' ? 'lead' : 'auto'} · {ago(task.focus.at)}
          </span>
        )}
      </div>
      {task.focus?.narrative && <p>{task.focus.narrative}</p>}
      {!!task.focus?.next.length && (
        <p className="small">
          <strong>Next:</strong> {task.focus.next.join(' · ')}
        </p>
      )}
      {working.length > 0 && (
        <ul className="working">
          {working.map((a) => (
            <li key={a.id}>
              <a href={href({ page: 'run', run: task.id, tab: 'agents', item: a.id })}>
                <strong>{a.role === 'lead' ? 'Lead' : `Agent ${a.lane ?? '?'}`}</strong>
              </a>{' '}
              {a.experiment ? <span className="muted">#{a.experiment}</span> : null}{' '}
              {idea(a.idea) && <span className="muted">“{idea(a.idea)}”</span>} ·{' '}
              <span>{a.activity ?? 'starting'}</span>{' '}
              <span className="muted small">({ago(a.started).replace(' ago', '')})</span>
            </li>
          ))}
        </ul>
      )}
      {/* A failed run's error is in What next, with what to do (0.32). */}
      {task.error && task.state !== 'failed' && <p className="notice error">{task.error}</p>}
      {snap.pace.cooldownUntil > Date.now() && !waits && (
        <p className="notice">
          The model provider asked us to slow down. New agents start after{' '}
          {new Date(snap.pace.cooldownUntil).toLocaleTimeString()}.
        </p>
      )}
    </section>
  );
}
/**
 * What an attempt's agent expected, and what MyPi measured: two cells, read side by side (0.32).
 */
function Measures({ e }: { e: ExperimentView }) {
  const [expected, measured] = readableNumbers([e.expected, e.metric]);
  return (
    <>
      <td className="muted">{expected ?? ''}</td>
      <td>{measured ?? ''}</td>
    </>
  );
}
/** The five latest attempts: what was tried, what was expected, what MyPi measured. */
function Latest({ snap }: { snap: ResearchSnapshot }) {
  const { task } = snap;
  const latest = snap.experiments.slice(-5).reverse();
  const measures = task.kind !== 'explore';
  const attempt = (n?: number) =>
    href({ page: 'run', run: task.id, tab: 'attempts', ...(n && { item: String(n) }) });
  return (
    <section aria-labelledby="run-latest">
      <div className="row spread">
        <h3 id="run-latest">Latest attempts</h3>
        {snap.experiments.length > 0 && (
          <a className="small" href={attempt()}>
            All {snap.experiments.length} attempts
          </a>
        )}
      </div>
      {latest.length ? (
        <div className="table-wrap">
          <table className="latest">
            <thead>
              <tr>
                <th>#</th>
                <th>Idea</th>
                {measures && <th>Expected</th>}
                {measures && <th>Measured</th>}
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {latest.map((e) => (
                <tr key={e.n} className={e.status}>
                  <td>
                    <a href={attempt(e.n)}>{e.n}</a>
                  </td>
                  <td className="hypothesis">{e.hypothesis ?? ''}</td>
                  {measures && <Measures e={e} />}
                  <td>
                    <WordBadge word={attemptResult(e, task.direction)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted small">Nothing was tried yet.</p>
      )}
    </section>
  );
}
/** What the agents found and wrote down: the newest first. */
function Learned({ snap }: { snap: ResearchSnapshot }) {
  const [all, setAll] = useState(false);
  const learned = snap.findings.filter((f) => f.status === 'active').reverse();
  if (!learned.length) return null;
  return (
    <section aria-labelledby="run-learned">
      <h3 id="run-learned">
        What this run learned <span className="count">{learned.length}</span>
      </h3>
      <ul className="plain">
        {(all ? learned : learned.slice(0, 8)).map((f) => (
          <li key={f.id}>{f.text}</li>
        ))}
      </ul>
      {learned.length > 8 && (
        <button className="link small" onClick={() => setAll(!all)}>
          {all ? 'Show the latest 8' : `Show all ${learned.length}`}
        </button>
      )}
    </section>
  );
}
function Timeline({ snap, limit = 30 }: { snap: ResearchSnapshot; limit?: number }) {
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
/**
 * The evidence of a run that ended (0.33, STEP1 E9): the card's word, what it covers and what
 * nobody checked, and where it stands. A run with none says so in one sentence; nothing shows
 * while it is read, and a question run (no change) or an older computer shows nothing.
 */
function RunEvidence({ task, open }: { task: TaskView; open: boolean }) {
  const shows = !isLive(task) && task.kind !== 'explore' && host().can('evidence/get');
  const { answer, failed, loaded, reload } = useEvidence(shows ? { run: task.id } : null);
  if (!shows || !loaded) return null;
  const none = noEvidenceLine(answer, task, failed);
  if (none || !answer) return <NoEvidence id="run-evidence" line={none ?? ''} />;
  return (
    <EvidenceSection
      answer={answer}
      post={{ run: task.id }}
      reload={reload}
      id="run-evidence"
      open={open}
    />
  );
}
/**
 * A first run, opened from the first-run page (0.32): what happens now, until it is hidden. Hiding
 * takes `?first=1` out of the address, so it stays hidden.
 */
function FirstNote({ task }: { task: TaskView }) {
  return (
    <div className="notice first-note" role="note">
      <p>
        MyPi measures the starting point first. Then agents try changes, each in its own copy. A
        change is kept only when it beats the noise.
      </p>
      <button className="link small" onClick={() => replacePage({ page: 'run', run: task.id })}>
        Hide
      </button>
    </div>
  );
}
/**
 * A run at a glance: what next once it has ended, the chart, how sure the result is, its evidence
 * (0.33), where the run is, its latest attempts, what it learned, and the playbook its agents
 * read. `item` is `playbook` or `evidence` to open at that part; `first` is a first run, with a
 * note on what happens.
 */
export function OverviewTab({
  snap,
  item,
  first = false,
}: {
  snap: ResearchSnapshot;
  item?: string | undefined;
  first?: boolean;
}) {
  const { task } = snap;
  useEffect(() => {
    if (item === 'playbook')
      document.getElementById('run-playbook')?.scrollIntoView({ block: 'start' });
  }, [item]);
  return (
    <div className="overview">
      {first && <FirstNote task={task} />}
      <WhatNext task={task} experiments={snap.experiments} />
      {task.kind !== 'explore' && <RunChart task={task} experiments={snap.experiments} />}
      <RigorCard task={task} />
      <RunEvidence task={task} open={item === 'evidence'} />
      <Focus snap={snap} />
      <Latest snap={snap} />
      <Learned snap={snap} />
      <Playbook snap={snap} />
      <section aria-labelledby="run-timeline">
        <h3 id="run-timeline">Timeline</h3>
        <Timeline snap={snap} />
      </section>
    </div>
  );
}
