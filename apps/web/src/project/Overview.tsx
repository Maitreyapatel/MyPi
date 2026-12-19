// A project's Overview (0.29): what needs you and what is running there (Today's feed, for this
// project), where you left off, its runs with the best value against the start, its latest dead
// end and kept change (0.30), the latest findings and the last sessions.
import type { MemoryMap, ProjectHub, ResearchKind, TaskView, TriedFinding } from '@mypi/shared';
import { host } from '../host.js';
import { Inline } from '../markdown.js';
import { href } from '../routes.js';
import { useStore } from '../store.js';
import { inProject } from '../today/feed.js';
import { NeedsYou, RunningNow } from '../today/parts.js';
import { act } from '../today/Today.js';
import { ago, fmt, pct } from '../util.js';
import { runState } from '../words.js';
import { rowInProject, sessionRow, type WorkRow } from '../work/list.js';
import { WorkRows } from '../work/parts.js';
import { useSessions } from '../work/Work.js';
import { useTried } from './KnowledgeTab.js';
import { Suggestions } from './Suggestions.js';

/** This many runs and sessions: the Work tab has them all. */
const FEW = 5;
const KINDS: readonly string[] = ['optimize', 'build', 'explore'] satisfies ResearchKind[];
/**
 * A run as the project keeps it: its metric from the start to the best, or when it began. Its
 * state is the one the Work list says (`listed`: a run that asked a question needs you).
 */
function runRow(run: ProjectHub['research'][number], listed?: TaskView): WorkRow {
  const gain = pct(run.baseline, run.best);
  return {
    id: `run:${run.id}`,
    kind: KINDS.includes(run.kind) ? (run.kind as ResearchKind) : 'run',
    title: run.name,
    href: href({ page: 'run', run: run.id }),
    word: runState(listed ?? run),
    progress:
      run.metricName && run.best !== null
        ? `${run.metricName} ${fmt(run.baseline)} → ${fmt(run.best)}${gain && ` (${gain})`}`
        : `started ${ago(run.created)}`,
    at: run.created,
  };
}
export function Overview({ hub, map }: { hub: ProjectHub; map: MemoryMap | null }) {
  const feed = useStore((s) => s.today);
  const tasks = useStore((s) => s.tasks);
  const { list } = useSessions(hub.scope);
  const project = { scope: hub.scope, name: hub.name, root: hub.root };
  const needs = inProject(feed?.needs ?? [], project);
  const running = inProject(feed?.running ?? [], project);
  // The last sessions, without the ones Running now already shows.
  const sessions = [...(list?.live ?? []), ...(list?.recent ?? [])]
    .map(sessionRow)
    .filter((row) => rowInProject(row, project) && !running.some((r) => r.id === row.id))
    .sort((a, b) => b.at - a.at);
  const last = hub.episodes[0];
  const runName = new Map(hub.research.map((r) => [r.id, r.name]));
  const work = href({ page: 'project-page', scope: hub.scope, tab: 'work' });
  // What was tried (0.30): the newest dead end and the newest change that was kept.
  const tried = useTried(hub.scope) ?? [];
  const latest = [tried.find((f) => f.deadEnd), tried.find((f) => !f.deadEnd && f.kept > 0)].filter(
    (f): f is TriedFinding => !!f,
  );
  return (
    <div className="project-overview">
      {map && <Suggestions map={map} only={hub.scope} />}
      {needs.length > 0 && (
        <NeedsYou items={needs} can={(route) => host().can(route)} act={act} inProject />
      )}
      <RunningNow running={running} empty="Nothing is running in this project." inProject />
      {last && (
        <section className="today-part" aria-labelledby="project-left-off">
          <h2 id="project-left-off">Where you left off</h2>
          <div className="card left-off">
            <p>
              <strong>{last.goal ?? 'Session'}</strong>{' '}
              <span className="muted small">{ago(last.ended ?? last.started ?? 0)}</span>
            </p>
            {last.summary && <p className="clamp">{last.summary}</p>}
            {last.nextStep && (
              <p>
                <span className="muted">Next:</span> {last.nextStep}
              </p>
            )}
            {last.openThreads.length > 0 && (
              <ul className="small">
                {last.openThreads.slice(0, 4).map((thread, i) => (
                  <li key={i}>{thread}</li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
      {hub.research.length > 0 && (
        <section className="today-part" aria-labelledby="project-runs">
          <h2 id="project-runs">Runs</h2>
          <WorkRows
            rows={hub.research.slice(0, FEW).map((run) =>
              runRow(
                run,
                tasks.find((task) => task.id === run.id),
              ),
            )}
            fixed
          />
          {hub.research.length > FEW && (
            <p className="small">
              <a href={`${work}?kind=runs`}>All runs in this project</a>
            </p>
          )}
        </section>
      )}
      {latest.length > 0 && (
        <section className="today-part" aria-labelledby="project-tried">
          <h2 id="project-tried">What was tried</h2>
          <ul className="tried-latest">
            {latest.map((f) => (
              <li key={f.deadEnd ? 'dead' : 'kept'}>
                <span className={`badge${f.deadEnd ? '' : ' good'}`}>
                  {f.deadEnd ? 'dead end' : 'kept'}
                </span>
                <span>
                  {f.cause}{' '}
                  <span className="small muted">
                    {f.rows.length} attempt{f.rows.length === 1 ? '' : 's'} · {ago(f.at)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <p className="small">
            <a
              href={href({
                page: 'project-page',
                scope: hub.scope,
                tab: 'knowledge',
                show: 'tried',
              })}
            >
              All that was tried in this project
            </a>
          </p>
        </section>
      )}
      {hub.findings.length > 0 && (
        <section className="today-part" aria-labelledby="project-findings">
          <h2 id="project-findings">Latest findings</h2>
          <ul className="findings">
            {hub.findings.slice(0, FEW).map((finding, i) => (
              <li key={i}>
                <Inline text={finding.text} />{' '}
                <a className="small" href={href({ page: 'run', run: finding.task })}>
                  {runName.get(finding.task) ?? 'its run'}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sessions.length > 0 && (
        <section className="today-part" aria-labelledby="project-sessions">
          <h2 id="project-sessions">Last sessions</h2>
          <WorkRows rows={sessions.slice(0, FEW)} fixed />
          {sessions.length > FEW && (
            <p className="small">
              <a href={`${work}?kind=sessions`}>All sessions in this project</a>
            </p>
          )}
        </section>
      )}
    </div>
  );
}
