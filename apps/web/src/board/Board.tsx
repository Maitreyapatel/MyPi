// The board (0.36, STEP4, `#/board`): the goals of your teams in four columns, who works on what, and what you may take.
// `#/board/older` has the goals that are not on it, and `#/board/results` the team's runs, as Work had them.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { AGENT_NAME } from '../sessions/agents.js';
import type { SessionAgent } from '@mypi/shared';
import { pageFrame } from '../shell/local.js';
import { inATeam, type CloudStatus } from '../sync.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { useCloud } from '../useCloud.js';
import { agentsIn, filterRows, teamRows, teamTask, type WorkRow } from '../work/list.js';
import { filtered, WorkFilters, WorkRows, type WorkChoice } from '../work/parts.js';
import { runNow, useBoard, useDo, useTeamRuns, type FilesState, type LocalBoard } from './data.js';
import { doneWords, loose, type GoalRunNow, type HeadsUp, type NewGoal } from './model.js';
import {
  BoardFoot,
  BoardHead,
  Columns,
  GoalForm,
  HeadsUps,
  HeadsUpSwitches,
  Line,
  Older,
  Proposal,
  Steer,
  TellRun,
} from './parts.js';

export const goalHref = (goal: string) => href({ page: 'goal', goal });
const RESULTS = href({ page: 'board', show: 'results' });
const OLDER = href({ page: 'board', show: 'older' });

/** There is no board to show: why, and how to begin. */
function NoBoard({ children }: { children: ReactNode }) {
  return (
    <section className="board-page narrow">
      <h1>Board</h1>
      <div className="empty">{children}</div>
    </section>
  );
}
/** What stands in the board's place, or null when there is one. */
function whyNone(cloud: CloudStatus | null, board: LocalBoard | null): ReactNode {
  if (!host().can('goals/board'))
    return (
      <>
        <p>Update MyPi on {host().computer ?? 'this computer'} to see the board of your team.</p>
        <CopyLine command="mypi upgrade" />
      </>
    );
  if (cloud && !(cloud.server && inATeam(cloud)))
    return (
      <>
        <p>A board is for a team: what is worked on, by whom, and what you may take.</p>
        <p>
          Start one with <code>mypi team create NAME</code>, or join one with{' '}
          <code>mypi team join LINK</code>. <a href={href({ page: 'team' })}>Team</a> says more.
        </p>
      </>
    );
  if (board?.offered && !board.places.length)
    return (
      <>
        <p>Nothing is shared with your team yet, and a goal belongs to a project.</p>
        <p>
          Share the first one: <code>mypi team share</code> in its repository.
        </p>
      </>
    );
  return null;
}
/** Goals that agents proposed on this computer. They stand on the board only once you say so. */
function Proposals({ board, load }: { board: LocalBoard; load: () => Promise<void> }) {
  const { busy, error, run } = useDo();
  const [last, setLast] = useState('');
  if (!host().can('goals/proposal')) return null;
  const decide = (id: string, body: object, done: string) => {
    setLast(id);
    void run(() => api('goals/proposal', { id, ...body }).then(load), done);
  };
  return board.proposals.map((one) => (
    <Proposal
      key={one.id}
      text={one.body.text}
      why={one.body.why}
      done={<Line parts={doneWords(one.body.check)} />}
      agent={AGENT_NAME[one.agent as SessionAgent] ?? 'An agent'}
      place={one.place?.name ?? null}
      hers={one.private}
      busy={busy}
      error={last === one.id ? error : undefined}
      onPut={(text, may) =>
        decide(one.id, { put: true, text, ...(may && { private: true }) }, 'It is on the board.')
      }
      onDrop={() => decide(one.id, { put: false }, 'Dropped.')}
    />
  ));
}
/** The heads-up of each project, at the foot of the board. Nothing where the server has none. */
function Switches() {
  const [state, setState] = useState<FilesState | null>(null);
  const { busy, error, run } = useDo();
  const can = host().can('files/yes') && host().can('files/state');
  const load = useCallback(async () => {
    if (can) setState(await api<FilesState>('files/state', {}).catch(() => null));
  }, [can]);
  useEffect(() => void load(), [load]);
  if (!state || !(state.open || state.from) || !state.projects.length) return null;
  return (
    <>
      <HeadsUpSwitches
        projects={state.projects}
        from={state.open ? null : state.from}
        busy={busy}
        onChange={(project, on) =>
          void run(
            () => api('files/yes', { project, on }).then(load),
            on ? 'It is on.' : 'It is off. The names your computers sent are deleted.',
          )
        }
      />
      {error && <p className="notice error">{withCode(error)}</p>}
    </>
  );
}
/** Ask the teammate whose agent changes the same file: a thread with them, as People begins one. */
async function askUp(cloud: CloudStatus | null, up: HeadsUp, question: string) {
  const project = cloud?.projects.find((p) => p.id === up.project);
  const { id } = await api<{ id: string }>('threads/ask', {
    person: up.user,
    question,
    ...(project?.workspace ? { team: project.workspace } : {}),
    ...(project ? { project: project.remote } : {}),
  });
  location.hash = href({ page: 'thread', thread: id });
}

export function BoardPage({ show }: { show?: 'older' | 'results' | undefined }) {
  const { cloud } = useCloud();
  if (show === 'results') return <ResultsPage cloud={cloud} />;
  if (show === 'older') return <OlderPage cloud={cloud} />;
  return <Goals cloud={cloud} />;
}
function Goals({ cloud }: { cloud: CloudStatus | null }) {
  const { board, error, load } = useBoard();
  const none = whyNone(cloud, board);
  // An older server has no board: the team's runs are what there is, as before 0.36.
  const without = !none && !!board && !board.offered && !pageFrame().board;
  // Where the page around MyPi keeps teams (MyPi Cloud), their runs are there too.
  const team = useTeamRuns(!!board?.offered && !none && !pageFrame().team);
  const [open, setOpen] = useState(false);
  const adding = useDo();
  if (none) return <NoBoard>{none}</NoBoard>;
  if (without) return <ResultsPage cloud={cloud} />;
  if (!board || !cloud)
    return error ? (
      <p className="notice error">{withCode(error)}</p>
    ) : (
      <p className="muted">Loading…</p>
    );
  const runs = loose(
    teamRows({ live: team.view?.live ?? [], projects: team.view?.projects ?? [] }),
    board.cards,
  );
  const add = async (project: string, goal: NewGoal) => {
    const made = await adding.run(
      () => api('goals/add', { project, ...goal }).then(load),
      'It is on the board.',
    );
    if (made) setOpen(false);
  };
  return (
    <section className="board-page">
      <BoardHead
        board={board}
        runs={runs.length}
        onNew={host().can('goals/add') && !open ? () => setOpen(true) : undefined}
      />
      {error && <p className="notice error">{withCode(error)}</p>}
      {open && (
        <GoalForm
          places={board.places}
          me={board.me}
          busy={adding.busy}
          error={adding.error}
          onSend={(project, goal) => void add(project, goal)}
          onCancel={() => setOpen(false)}
        />
      )}
      <Proposals board={board} load={load} />
      <HeadsUps
        ups={board.headsUp}
        onAsk={host().can('threads/ask') ? (up, text) => askUp(cloud, up, text) : undefined}
      />
      <Columns board={board} runs={runs} hrefOf={goalHref} runsHref={RESULTS} />
      <Switches />
      <BoardFoot
        older={OLDER}
        results={RESULTS}
        finished={cloud.server && cloud.results ? `${cloud.server}/app#/results` : undefined}
      />
    </section>
  );
}
const Crumb = ({ children }: { children: ReactNode }) => (
  <p className="crumb small muted">
    <a href={href({ page: 'board' })}>Board</a> › {children}
  </p>
);
function OlderPage({ cloud }: { cloud: CloudStatus | null }) {
  const { board, error } = useBoard(true);
  const none = whyNone(cloud, board);
  if (none) return <NoBoard>{none}</NoBoard>;
  if (!board)
    return error ? (
      <p className="notice error">{withCode(error)}</p>
    ) : (
      <p className="muted">Loading…</p>
    );
  return (
    <section className="board-page narrow">
      <Crumb>Not on it</Crumb>
      <header className="board-head">
        <div>
          <h1>Set aside, and done before</h1>
          <p className="muted">Open one to bring it back.</p>
        </div>
      </header>
      <Older board={board} hrefOf={goalHref} />
    </section>
  );
}

/** What can be said to a run at work, or by its owner: `team/comment` and `team/steer`. */
export function useRunWords(load: () => void) {
  const { error, run } = useDo();
  const tell = (to: GoalRunNow, text: string, direction: boolean) =>
    run(
      () =>
        api('team/comment', { on: `run:${to.uid}`, team: to.project, text, direction }).then(load),
      direction ? `Sent to ${to.by}'s run as a direction.` : `Sent to ${to.by}.`,
    );
  const steer = (to: GoalRunNow, on: boolean) =>
    run(
      () => api('team/steer', { task: teamTask(to.uid), on }).then(load),
      on ? 'Teammates can now suggest directions for this run.' : 'Only you direct this run again.',
    );
  return { error, tell, steer };
}
/** The team's runs, as Work had them until 0.36: those at work that have no goal, and the results shared. */
function ResultsPage({ cloud }: { cloud: CloudStatus | null }) {
  const [choice, setChoice] = useState<WorkChoice>({});
  const inTeam = !!cloud?.server && inATeam(cloud);
  const elsewhere = pageFrame().board;
  const { view, error, load } = useTeamRuns(inTeam && !elsewhere);
  const { board } = useBoard();
  const words = useRunWords(load);
  const without = !!board && !board.offered;
  if (!cloud) return <p className="muted">Loading…</p>;
  if (!inTeam) return <NoBoard>{whyNone(cloud, null)}</NoBoard>;
  const known = new Set(board?.cards.map((card) => card.run?.uid));
  const live = (view?.live ?? []).filter((run) => !known.has(run.uid));
  const all = teamRows({ ...view, live });
  const at = new Map(live.map((run) => [`team:${run.uid}`, runNow(run)]));
  const more = (row: WorkRow) => {
    const run = at.get(row.id);
    if (!run) return null;
    if (run.mine)
      return host().can('team/steer') ? (
        <Steer form run={run} onSteer={(on) => words.steer(run, on)} />
      ) : null;
    return host().can('team/comment') ? (
      <TellRun form run={run} onTell={(text, direction) => words.tell(run, text, direction)} />
    ) : null;
  };
  const rows = filterRows(all, choice);
  return (
    <section className="board-page narrow">
      {!without && <Crumb>Results</Crumb>}
      <header className="board-head">
        <div>
          <h1>{without ? 'Your team’s runs' : 'Results from before'}</h1>
          <p className="muted">
            {without
              ? 'Runs of your teammates now, and what they came to. A board needs a newer version of your server.'
              : 'What your team’s runs came to, also those that no goal on the board stands for.'}
          </p>
        </div>
      </header>
      {elsewhere ? (
        <p className="notice">
          They are in your server&apos;s dashboard. <a href={`${elsewhere}/results`}>Open them</a>
        </p>
      ) : (
        <>
          {(all.length > 0 || filtered(choice)) && (
            <WorkFilters choice={choice} onChange={setChoice} agents={agentsIn(all)} />
          )}
          {(error || words.error) && (
            <p className="notice error">{withCode(error || words.error)}</p>
          )}
          {rows.length > 0 ? (
            <WorkRows rows={rows} more={more} />
          ) : !view ? (
            !error && <p className="muted">Loading…</p>
          ) : filtered(choice) ? (
            <p className="muted">Nothing matches these filters.</p>
          ) : (
            <p className="muted">Nobody on your team has a run going or a shared result yet.</p>
          )}
        </>
      )}
    </section>
  );
}
