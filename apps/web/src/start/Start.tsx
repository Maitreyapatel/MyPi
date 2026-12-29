// The first-run page (0.32, STEP6 R5): an agent to do the work, a repository, then a goal MyPi can
// measure there, and Start with a small first budget. One column of three steps; a finished step
// folds to one line with "Change". `mypi try` is the same path in a terminal.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { GoalReportView, GoalView, SessionAgentChoice, TaskView } from '@mypi/shared';
import { goalLine } from '../../../../packages/shared/src/research-types.js';
import { api, type ApiError } from '../api.js';
import { goalHref } from '../board/Board.js';
import { foundCheck, quarterBetter, typedNumber, type GoalPage } from '../board/model.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { TalkItThrough } from '../research/NewResearch.js';
import { RepoPicker, type Repo } from '../research/RepoPicker.js';
import { refreshTasks } from '../store.js';
import type { CloudStatus } from '../sync.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { agentToSend, budgetWords, goalName, preselect, type AgentName } from './first.js';

/** Where measuring the goals is. */
type Goals =
  | { state: 'idle' }
  | { state: 'measuring'; started: number }
  | { state: 'cancelled' }
  | { state: 'done'; report: GoalReportView }
  | { state: 'error'; error: string };
/** A first run's agents: two at once (STEP6). */
const AGENTS_AT_ONCE = 2;
const said = (e: unknown) => {
  const err = e as ApiError;
  return `${err.message}${err.fix ? ` ${err.fix}` : ''}`;
};
/** A fix in words, then each command in it on a line of its own, to copy. */
function Fix({ text, where }: { text: string; where?: string | undefined }) {
  const commands = [...text.matchAll(/`([^`]+)`/g)]
    .map((m) => m[1]!)
    // `/login` is typed in Pi, not in a terminal.
    .filter((command) => !command.startsWith('/'));
  return (
    <>
      <span>{withCode(text)}</span>
      {commands.map((command) => (
        <CopyLine key={command} command={command} where={where} />
      ))}
    </>
  );
}
/** A reason in brackets: "It varies by 30%." → "it varies by 30%". */
const aside = (reason: string) =>
  reason.charAt(0).toLowerCase() + reason.slice(1).replace(/\.$/, '');
/** Minutes and seconds since `since`, ticking. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.round((now - since) / 1000));
  return (
    <span className="elapsed">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </span>
  );
}
/** One of the three steps: its number (a tick once done), its heading and its body. */
function Step({
  n,
  done,
  title,
  folded,
  children,
}: {
  n: number;
  done: boolean;
  title: string;
  /** The step in one line, with its Change button. */
  folded?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={done ? 'done' : undefined}>
      <span className="step-mark" aria-hidden="true">
        {done ? '✓' : n}
      </span>
      <div className={`step-body${folded ? ' folded' : ''}`}>
        <h2>
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </h2>
        {children}
      </div>
    </li>
  );
}
export function StartPage({ repo: asked }: { repo: string | null }) {
  const [agents, setAgents] = useState<SessionAgentChoice[] | null>(null);
  const [agentsError, setAgentsError] = useState('');
  const [setting, setSetting] = useState<string | null>(null);
  const [agent, setAgent] = useState<AgentName | null>(null);
  const [changingAgent, setChangingAgent] = useState(false);
  const [checking, setChecking] = useState(false);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repo, setRepo] = useState<string | null>(null);
  const [specs, setSpecs] = useState<{ name: string; text: string }[]>([]);
  /** The repository is a project of a team whose server has a board (0.36). */
  const [boards, setBoards] = useState(false);
  const [refused, setRefused] = useState('');
  const [changingRepo, setChangingRepo] = useState(false);
  const [sampling, setSampling] = useState(false);
  const [sampleError, setSampleError] = useState('');
  const [goals, setGoals] = useState<Goals>({ state: 'idle' });
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The goals being measured: aborted to stop waiting (the route goes on and cleans up itself).
  const waiting = useRef<AbortController | null>(null);
  const can = (route: string) => host().can(route);

  /** Which agents can run here; `fresh` asks them again, after a sign-in. */
  const loadAgents = async (fresh: boolean) => {
    setChecking(true);
    try {
      const [models, settings] = await Promise.all([
        api<{ agents?: SessionAgentChoice[] }>('sessions/models', fresh ? { fresh: true } : {}),
        api<{ researchModel?: string | null }>('memory/settings', {}).catch(
          () => ({}) as { researchModel?: string | null },
        ),
      ]);
      const list = models.agents ?? [];
      setAgents(list);
      setSetting(settings.researchModel ?? null);
      setAgentsError('');
      setAgent((now) =>
        now && list.some((a) => a.agent === now && a.ready)
          ? now
          : preselect(list, settings.researchModel),
      );
    } catch (e) {
      setAgentsError(said(e));
    } finally {
      setChecking(false);
    }
  };
  /** Use a repository: the computer checks it as a launch would, and says which specs it has. */
  const useRepo = async (root: string) => {
    setRefused('');
    setError('');
    try {
      const found = await api<{
        repo: string;
        specs: { name: string; text: string }[];
        team?: boolean;
      }>('research/specs', { repo: root });
      setBoards(false);
      if (found.team && can('goals/add'))
        void api<CloudStatus>('cloud/status').then(
          (cloud) => setBoards(!!cloud.board),
          () => {},
        );
      waiting.current?.abort();
      waiting.current = null;
      setRepo(found.repo);
      setSpecs(found.specs);
      setChangingRepo(false);
      setGoals({ state: 'idle' });
    } catch (e) {
      setRefused(said(e));
    }
  };
  /** Measure the goals in a copy of the repository: a few minutes. */
  const measure = (root: string) => {
    waiting.current?.abort();
    const mine = new AbortController();
    waiting.current = mine;
    setPicked(0);
    setError('');
    setGoals({ state: 'measuring', started: Date.now() });
    api<GoalReportView>('research/goals', { repo: root }, mine.signal).then(
      (report) => {
        if (waiting.current === mine) setGoals({ state: 'done', report });
      },
      (e: unknown) => {
        if (waiting.current === mine && !mine.signal.aborted)
          setGoals({ state: 'error', error: said(e) });
      },
    );
  };
  const cancel = () => {
    waiting.current?.abort();
    waiting.current = null;
    setGoals({ state: 'cancelled' });
  };
  const sample = async () => {
    setSampling(true);
    setSampleError('');
    try {
      const made = await api<{ repo: string }>('research/sample');
      await useRepo(made.repo);
    } catch (e) {
      setSampleError(said(e));
    } finally {
      setSampling(false);
    }
  };
  const start = async (goal: GoalView) => {
    if (!repo || !agent || !agents) return;
    const named = goalName(goal, specs);
    if (!named) return setError(`Too many specs named ${goal.name} in this repository.`);
    setBusy(true);
    setError('');
    try {
      const send = agentToSend(agents, agent, setting);
      const { task } = await api<{ task: TaskView }>('research/launch', {
        repo,
        name: named.name,
        text: named.text,
        files: named.files,
        mode: 'auto',
        agents: AGENTS_AT_ONCE,
        ...(send ? { agent: send } : {}),
      });
      void refreshTasks();
      location.hash = href({ page: 'run', run: task.id, first: true });
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void loadAgents(false);
    api<{ repos: Repo[] }>('research/repos').then(
      (r) => setRepos(r.repos),
      () => {},
    );
    if (asked) void useRepo(asked);
    return () => waiting.current?.abort();
  }, []);
  // Measuring starts once there are both an agent and a repository.
  useEffect(() => {
    if (repo && agent && goals.state === 'idle') measure(repo);
  }, [repo, agent, goals.state]);

  const label = agents?.find((a) => a.agent === agent)?.label ?? agent ?? '';
  const ready = (agents ?? []).filter((a) => a.ready);
  const runs = can('research/goals') && can('research/launch');
  const sampleButton = can('research/sample') && (
    <button disabled={sampling} onClick={() => void sample()}>
      {sampling ? 'Making the sample…' : 'Try a sample instead'}
    </button>
  );
  const where = repo ? `in ${repo}` : undefined;
  return (
    <section className="start">
      <h1>Find a goal</h1>
      <p className="muted">
        MyPi finds goals it can measure in a repository, shows their noise, and starts a small run.
      </p>
      {!runs ? (
        <p className="notice">
          This browser can only look: it cannot measure goals or start a run.
        </p>
      ) : (
        <ol className="start-steps">
          <Step n={1} done={!!agent} title="Agent" folded={!!agent && !changingAgent}>
            {agents === null && !agentsError && <p className="muted">Loading…</p>}
            {agentsError && <p className="notice error small">{agentsError}</p>}
            {agent && !changingAgent && (
              <>
                <span>{label} will do the work.</span>
                <button className="link small" onClick={() => setChangingAgent(true)}>
                  Change
                </button>
              </>
            )}
            {agents && ready.length === 0 && (
              <>
                <p>No agent can do the work here yet. Fix one of these, then check again.</p>
                <ul className="start-fixes">
                  {agents.map((a) => (
                    <li key={a.agent}>
                      <strong>{a.label}</strong>
                      <Fix text={a.why ?? 'It cannot run here.'} />
                    </li>
                  ))}
                </ul>
                <div className="row">
                  <button disabled={checking} onClick={() => void loadAgents(true)}>
                    {checking ? 'Checking…' : 'Check again'}
                  </button>
                </div>
              </>
            )}
            {agents && ready.length > 0 && (!agent || changingAgent) && (
              <div className="agent-choices" role="radiogroup" aria-label="Agent">
                {agents.map((a) =>
                  a.ready ? (
                    <button
                      key={a.agent}
                      role="radio"
                      aria-checked={agent === a.agent}
                      className="agent-choice"
                      onClick={() => {
                        setAgent(a.agent as AgentName);
                        setChangingAgent(false);
                      }}
                    >
                      <strong>{a.label}</strong>
                      <span className="small muted">Ready</span>
                    </button>
                  ) : (
                    <div key={a.agent} className="agent-choice off">
                      <strong>{a.label}</strong>
                      <span className="small muted">
                        {withCode(a.why ?? 'It cannot run here.')}
                      </span>
                    </div>
                  ),
                )}
              </div>
            )}
          </Step>
          {agent && (
            <Step n={2} done={!!repo} title="Repository" folded={!!repo && !changingRepo}>
              {repo && !changingRepo ? (
                <>
                  <span className="start-repo">{repo}</span>
                  <button className="link small" onClick={() => setChangingRepo(true)}>
                    Change
                  </button>
                </>
              ) : (
                <>
                  <RepoPicker
                    repos={repos}
                    chosen={repo}
                    onPick={(root) => void useRepo(root)}
                    refused={refused}
                  />
                  {sampleButton && (
                    <div className="row">
                      {sampleButton}
                      <span className="small muted">
                        A small project with a slow function, made in ~/mypi-sample.
                      </span>
                    </div>
                  )}
                  {sampleError && <p className="notice error small">{sampleError}</p>}
                  <p className="small muted">
                    MyPi measures in a copy of the repository. Nothing in your folder changes until
                    you start.
                  </p>
                </>
              )}
            </Step>
          )}
          {agent && (
            <Step n={3} done={false} title="Goal">
              {!repo && <p className="small muted">Pick a repository first.</p>}
              {repo && goals.state === 'measuring' && (
                <div className="start-measuring" role="status">
                  <p>
                    Measuring in a copy of your repository. This takes a few minutes.{' '}
                    <Elapsed since={goals.started} />
                  </p>
                  <button className="small" onClick={cancel}>
                    Cancel
                  </button>
                </div>
              )}
              {repo && goals.state === 'cancelled' && (
                <div className="row">
                  <span className="small muted">Measuring stopped.</span>
                  <button className="small" onClick={() => measure(repo)}>
                    Measure again
                  </button>
                </div>
              )}
              {repo && goals.state === 'error' && (
                <>
                  <p className="notice error small">{goals.error}</p>
                  <div className="row">
                    <button className="small" onClick={() => measure(repo)}>
                      Measure again
                    </button>
                  </div>
                </>
              )}
              {repo && goals.state === 'done' && (
                <Found
                  report={goals.report}
                  picked={picked}
                  onPick={setPicked}
                  where={where}
                  again={() => measure(repo)}
                  {...(boards && { board: repo })}
                  describe={
                    <>
                      <p>
                        <strong>Describe your goal.</strong> An agent looks at the repository with
                        you and writes the spec.
                      </p>
                      <TalkItThrough key={repo} repo={repo} chat={null} kind={null} />
                      {sampleButton && <div className="row">{sampleButton}</div>}
                      {sampleError && <p className="notice error small">{sampleError}</p>}
                    </>
                  }
                  start={(goal) => (
                    <div className="start-go">
                      <p>{budgetWords(goal.text, AGENTS_AT_ONCE, label)}</p>
                      <div className="row">
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() => void start(goal)}
                        >
                          {busy ? 'Starting…' : 'Start'}
                        </button>
                      </div>
                      {error && <p className="notice error small">{error}</p>}
                    </div>
                  )}
                />
              )}
            </Step>
          )}
        </ol>
      )}
    </section>
  );
}
/**
 * Put a found goal on the team's board (0.36, STEP4 A4): the sentence, the number as it was measured here, and what it
 * should come to. Whoever takes it has their own MyPi measure it again.
 */
function OnBoard({ goal, repo }: { goal: GoalView; repo: string }) {
  const build = goal.kind === 'build';
  const [to, setTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<{ id: string; n: number } | null>(null);
  if (made)
    return (
      <p className="small goal-board">
        It is on the board: <a href={goalHref(made.id)}>#{made.n}</a>
      </p>
    );
  if (to === null)
    return (
      <p className="goal-board">
        <button className="small" onClick={() => setTo(build ? '' : String(quarterBetter(goal)))}>
          Put it on the board
        </button>
      </p>
    );
  const send = async () => {
    const wanted = typedNumber(to);
    if (Number.isNaN(wanted)) return setError('Write the number in figures, such as 30.');
    const check = foundCheck(goal, wanted);
    if (!check) return setError('Its spec names no command to check it with.');
    setBusy(true);
    setError('');
    try {
      const { id, n } = await api<GoalPage>('goals/add', {
        cwd: repo,
        from: 'mypi',
        text: goal.title,
        why: goal.why.replace(/`/g, ''),
        check,
      });
      setMade({ id, n });
    } catch (e) {
      setError(said(e));
      setBusy(false);
    }
  };
  return (
    <form
      className="goal-board"
      aria-label={`Put “${goal.title}” on the board`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void send();
      }}
    >
      {build ? (
        <span className="small">It is done when its command passes.</span>
      ) : (
        <label className="small">
          Done when it is {goal.direction === 'minimize' ? 'under' : 'over'}
          <input
            autoFocus
            type="text"
            inputMode="decimal"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          {goal.unit}
        </label>
      )}
      <span className="row">
        <button className="small primary" disabled={busy}>
          Put it on the board
        </button>
        <button type="button" className="small" disabled={busy} onClick={() => setTo(null)}>
          Cancel
        </button>
      </span>
      {error && <span className="notice error small">{error}</span>}
    </form>
  );
}
/** What the measuring found: up to three goals to pick from, what was left out, or the problems. */
function Found({
  report,
  picked,
  onPick,
  where,
  again,
  board,
  describe,
  start,
}: {
  report: GoalReportView;
  picked: number;
  onPick: (n: number) => void;
  where: string | undefined;
  again: () => void;
  /** The repository, when its team has a board: each goal can go there too. */
  board?: string;
  /** No goal and no problem: describe one, or try the sample. */
  describe: ReactNode;
  start: (goal: GoalView) => ReactNode;
}) {
  const goal = report.goals[picked] ?? report.goals[0];
  return (
    <>
      <p>{report.line}</p>
      {report.goals.length > 0 && (
        <div className="goal-cards" role="radiogroup" aria-label="Goals">
          {report.goals.map((g, i) => (
            <div key={g.name} className={`goal-card${i === picked ? ' picked' : ''}`}>
              <button
                role="radio"
                aria-checked={i === picked}
                className="goal-pick"
                onClick={() => onPick(i)}
              >
                <strong>{g.title}</strong>
                <span className="goal-numbers">{goalLine(g)}</span>
                <span className="small muted">{withCode(g.why)}</span>
              </button>
              <details>
                <summary className="small">See the spec</summary>
                <pre className="small">{g.text}</pre>
              </details>
              {board && <OnBoard goal={g} repo={board} />}
            </div>
          ))}
        </div>
      )}
      {report.dropped.length > 0 && (
        <p className="small muted">
          Left out: {report.dropped.map((d) => `${d.title} (${aside(d.reason)})`).join('; ')}.
        </p>
      )}
      {report.problems.length > 0 && (
        <>
          <ul className="check-problems">
            {report.problems.map((p, i) => (
              <li key={i}>
                <strong>{p.message}</strong>
                <Fix text={p.fix} where={where} />
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="small" onClick={again}>
              Measure again
            </button>
          </div>
        </>
      )}
      {!report.goals.length && !report.problems.length && describe}
      {goal && start(goal)}
    </>
  );
}
