// The end of a finished Improve or Build run (0.32, STEP6 R6): "What next" on its Overview, for
// every such run, and for a run that failed. And "Watch this" (0.31), which "What next" shows for a
// run that kept a change.
import { useEffect, useState, type ReactNode } from 'react';
import type { ExperimentView, TaskView } from '@mypi/shared';
import { specKeptLine } from '../../../../packages/shared/src/research-types.js';
import { api, type ApiError } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { refreshSnapshot, refreshTasks, useStore } from '../store.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { WatchThis } from '../watch/Watch.js';
import { agentsSaid, agentsSaidLine, confirmedLine, mostlyWithdrawn } from '../words.js';
import { endingOf, pullRequestCommand, whatWorked } from './ending.js';
import { OpenPull } from './OpenPull.js';

/** Whether the run's spec is still in its repository, of the run's kind. A run has its spec's name. */
function useSpecHere(task: TaskView, ask: boolean): boolean {
  const [here, setHere] = useState(false);
  useEffect(() => {
    if (!ask || !host().can('research/specs')) {
      setHere(false);
      return;
    }
    let live = true;
    api<{ specs: { name: string; error: string | null; kind?: string }[] }>('research/specs', {
      repo: task.repo,
    }).then(
      (r) =>
        live &&
        setHere(
          r.specs.some(
            (s) => s.name === task.name && !s.error && (s.kind ?? task.kind) === task.kind,
          ),
        ),
      () => live && setHere(false),
    );
    return () => {
      live = false;
    };
  }, [ask, task.repo, task.name, task.kind]);
  return here;
}
/**
 * "Watch this" on a finished Improve or Build run (0.31), while its spec is still in the
 * repository. In "What next", `beside` shares its row (0.32), and stays when there is no watch.
 */
export function RunWatch({ task, beside }: { task: TaskView; beside?: ReactNode }) {
  const finished = task.state === 'done' && (task.kind === 'optimize' || task.kind === 'build');
  const spec = useSpecHere(task, finished && host().can('research/watch'));
  if (finished && spec) return <WatchThis repo={task.repo} name={task.name} beside={beside} />;
  return beside ? <div className="next-pair">{beside}</div> : null;
}
/**
 * Run longer: the same spec through `research/launch`. A stopped run goes on where it stopped; a
 * finished one starts again with a new budget. Same agent, mode, number of agents and second
 * opinion. A failed run (0.32) offers it as "Run again", once its error is fixed.
 */
function RunLonger({ task, again = false }: { task: TaskView; again?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const { task: next } = await api<{ task: TaskView }>('research/launch', {
        repo: task.repo,
        name: task.name,
        autonomy: task.autonomy,
        agents: task.agentsTarget,
        ...(task.model ? { model: task.model } : {}),
        ...(task.checker ? { checker: task.checker } : {}),
        ...(task.private ? { private: true } : {}),
      });
      void refreshTasks();
      location.hash = href({ page: 'run', run: next.id });
    } catch (e) {
      const err = e as ApiError;
      setError(`${err.message}${err.fix ? ` ${err.fix}` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        disabled={busy}
        title={
          again
            ? 'Start this goal again, with the same settings.'
            : task.state === 'stopped'
              ? 'Go on from where it stopped.'
              : 'Start this goal again, with a new budget.'
        }
        onClick={() => void go()}
      >
        {busy ? 'Starting…' : again ? 'Run again' : 'Run longer'}
      </button>
      {error && <span className="notice error small span-row">{error}</span>}
    </>
  );
}
/**
 * What to do now that the run has ended: keep its change, or try another goal. With nothing kept
 * (0.32), it says why the agents withdrew their attempts, from `experiments`, when they did. When
 * they withdrew most of them, the number cannot move within the spec: Run longer gives way to
 * writing your own goal.
 */
export function WhatNext({
  task,
  experiments = [],
}: {
  task: TaskView;
  experiments?: readonly ExperimentView[];
}) {
  const ending = endingOf(task);
  const tasks = useStore((s) => s.tasks);
  const [report, setReport] = useState<string | null>(null);
  // The line the run itself wrote: its check again, or the report's "What worked".
  const asks = ending === 'none' && !task.confirmation;
  useEffect(() => {
    if (!asks) return;
    api<{ text: string | null }>('research/report', { task: task.id }).then(
      (r) => setReport(r.text),
      () => setReport(null),
    );
  }, [asks, task.id, task.state]);
  const failed = task.state === 'failed';
  // Its spec still in the repository: it can run longer, and What next says where it is kept.
  const here = useSpecHere(task, ending !== null || failed);
  const longer = here && (ending === 'none' || failed) && host().can('research/launch');
  // A run that failed (0.32), as when its agent could not run: the error with its fix, and Run
  // again once it is fixed.
  if (failed)
    return (
      <section className="what-next failed" aria-labelledby="run-what-next">
        <h3 id="run-what-next">What next</h3>
        <p className="run-error">{withCode(task.error ?? 'The run failed.')}</p>
        {longer && (
          <div className="next-pair">
            <RunLonger task={task} again />
          </div>
        )}
      </section>
    );
  if (!ending) return null;
  const honest = (task.confirmation && confirmedLine(task.confirmation)) ?? whatWorked(report);
  // 0.33: beside the merge line, a pull request with the run's evidence card first.
  const pr = pullRequestCommand(task, tasks);
  const button =
    task.kind === 'build' &&
    ending !== 'none' &&
    task.kept > 0 &&
    !!task.branch &&
    (host().can('research/pr') || !!task.pull?.url);
  const said = ending === 'none' && task.kept === 0 ? agentsSaid(experiments) : null;
  // The agents said the number cannot move here (0.32): more of the same would not help.
  const stuck = ending === 'none' && task.kept === 0 && mostlyWithdrawn(experiments);
  const ended = [honest, said && !honest?.includes(said) ? agentsSaidLine(said) : null]
    .filter(Boolean)
    .join(' ');
  // A browser that may only look cannot measure goals, so it is not offered another.
  const start = host().can('research/goals') ? href({ page: 'start', repo: task.repo }) : null;
  const another = start && (
    <a className="button" href={start}>
      {ending === 'none' ? 'Try another goal' : 'Find another goal'}
    </a>
  );
  const own = stuck && host().can('research/launch') && (
    <a
      className="button"
      href={href({
        page: 'new',
        kind: task.kind === 'build' ? 'build' : 'optimize',
        repo: task.repo,
      })}
    >
      Write your own goal
    </a>
  );
  return (
    <section className="what-next" aria-labelledby="run-what-next">
      <h3 id="run-what-next">What next</h3>
      {ending === 'gain' && task.branch && button && task.request && (
        // Work for a teammate goes back as a pull request: merging it by hand is not what they asked.
        <p>
          The change is on branch <code>{task.branch}</code>.
        </p>
      )}
      {ending === 'gain' && task.branch && !(button && task.request) && (
        <>
          <p>
            The kept change is on branch <code>{task.branch}</code>. To keep it, merge it into your
            branch:
          </p>
          <CopyLine command={`git merge ${task.branch}`} where={`in ${task.repo}`} />
          {pr && !button && (
            <>
              <p>
                Or open a pull request with evidence: its card comes first. It needs <code>gh</code>
                .
              </p>
              <CopyLine command={pr} where={`in ${task.repo}`} />
            </>
          )}
        </>
      )}
      {/* A Build's change can be proposed from here (0.35), at this computer. */}
      {button && (
        <>
          {ending === 'gain' && !task.request && !task.pull?.url && (
            <p>Or open a pull request with it:</p>
          )}
          <OpenPull
            run={task}
            asked={!!task.request}
            main={!!task.request}
            onDone={() => void refreshSnapshot(task.id)}
          />
        </>
      )}
      {/* One row of equal buttons (0.32): Watch this and another goal, or another goal and Run
          longer, or another goal and your own. */}
      {ending === 'gain' && <RunWatch task={task} beside={another} />}
      {ending === 'none' && ended && <p>{ended}</p>}
      {ending !== 'gain' && (another || own || (ending === 'none' && longer)) && (
        <div className="next-pair">
          {another}
          {stuck ? own : ending === 'none' && longer && <RunLonger task={task} />}
        </div>
      )}
      {/* MyPi leaves .mypi/ untracked (0.32): say what to do with it. */}
      {here && <p className="small spec-kept">{withCode(specKeptLine(task.name))}</p>}
    </section>
  );
}
