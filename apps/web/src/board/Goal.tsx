// A goal's page (0.36, STEP4, `#/board/<id>`): when it is done, what happened, the run that works on it, and everything
// the person may do with it. Taking it can start a run on this computer.
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { useCloud } from '../useCloud.js';
import { useRunWords } from './Board.js';
import { runNow, useDo, useGoal, useTeamRuns, type LocalGoal } from './data.js';
import { pullAddress, type GoalAct, type NewGoal } from './model.js';
import {
  Acts,
  Bare,
  Change,
  CheckNow,
  DoneWhen,
  Follow,
  GoalForm,
  GoalHead,
  Happened,
  Offered,
  Refused,
  RunLeft,
  runnable,
  running,
  startBody,
  Steer,
  Steps,
  TellRun,
  Tried,
  Ways,
  type Checked,
} from './parts.js';

/** What starts a run on it here, or why none can. */
function Start({
  goal,
  busy,
  onStart,
}: {
  goal: LocalGoal;
  busy: boolean;
  onStart: (bare: boolean) => void;
}) {
  const [bare, setBare] = useState(false);
  const line = (
    <CopyLine command={`mypi board take ${goal.n} --run`} where="in the project's folder" />
  );
  if (!goal.here)
    return (
      <>
        <p className="small warn-text">
          {goal.place.name} is not on {host().computer ?? 'this computer'}. Clone it, then:
        </p>
        {line}
      </>
    );
  if (!host().can('goals/start')) return line;
  const take = goal.can.includes('take');
  return (
    <>
      {goal.tells === false && (
        <p className="small muted">
          Results of your runs stay on this computer, as you set. Your team does not hear how it
          went.
        </p>
      )}
      {goal.bare && <Bare computer="this computer" on={bare} busy={busy} onChange={setBare} />}
      <div className="board-buttons">
        <button
          className={take ? 'primary' : undefined}
          disabled={busy || (goal.bare && !bare)}
          onClick={() => onStart(bare)}
        >
          {busy ? 'Starting…' : take ? 'Take it and start' : 'Start a run'}
        </button>
      </div>
    </>
  );
}
export function GoalPage({ id }: { id: string }) {
  const { goal, error, load, show } = useGoal(id);
  const { cloud } = useCloud();
  const team = useTeamRuns(!!goal?.run);
  const words = useRunWords(team.load);
  const { busy, error: refused, run } = useDo();
  const [starting, setStarting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  useEffect(() => {
    setEditing(false);
    setChecked(null);
  }, [id]);
  const board = href({ page: 'board' });
  if (!goal)
    return error ? (
      <section className="board-page narrow">
        <p className="crumb small">
          <a href={board}>Board</a>
        </p>
        <p className="notice warn">{withCode(error)}</p>
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );
  const can = (route: string) => host().can(route);
  const act = (what: GoalAct, more: object = {}, done?: string) =>
    run(
      () =>
        api<LocalGoal>('goals/act', { id, act: what, ...more }).then(show, (e: unknown) => {
          // It is not as it was seen: the newest shows under why.
          void load();
          throw e;
        }),
      done,
    );
  /** It may have changed since it was read: the newest shows under why. */
  const startedNot = (e: unknown) => {
    void load();
    throw e;
  };
  const check = async (bare: boolean) => {
    setChecking(true);
    await run(() =>
      api<LocalGoal & { checked: Checked }>('goals/check', startBody(goal, bare)).then(
        ({ checked: said, ...now }) => {
          setChecked(said);
          show(now);
        },
        startedNot,
      ),
    );
    setChecking(false);
  };
  const live = team.view?.live?.find((one) => one.uid === goal.run?.uid);
  const now = live && runNow(live);
  const shared = team.view?.runs?.some((one) => one.uid === goal.run?.uid);
  /** What the run tries, then what it came to: on this computer's own page of it, or in the project. */
  let left: ReactNode = null;
  const own = goal.task ? href({ page: 'run', run: goal.task }) : undefined;
  if (now) left = <Tried run={now} goal={goal} href={own} />;
  else if (own) left = <RunLeft own href={own} />;
  else if (goal.run && shared)
    left = <RunLeft href={href({ page: 'team-run', uid: goal.run.uid })} />;
  else if (goal.run?.ended) left = <RunLeft href={href({ page: 'board', show: 'results' })} />;
  const mine = goal.owner === goal.me;
  const mayCheck =
    mine && goal.here && goal.check.kind === 'command' && can('goals/check') && !running(goal);
  const start = async (bare: boolean) => {
    setStarting(true);
    await run(
      () => api('goals/start', startBody(goal, bare)).then(load, startedNot),
      'Your MyPi works on it. The first idea shows here in a few minutes.',
    );
    setStarting(false);
  };
  // A goal of yours that no run works on can be given to one, also after one that did not get there.
  const mayRun =
    runnable(goal) &&
    (goal.can.includes('take') || (mine && goal.column === 'work' && !running(goal)));
  const remote = cloud?.projects.find((p) => p.id === goal.project)?.remote;
  return (
    <section className="board-page narrow">
      <GoalHead goal={goal} board={board}>
        {can('goals/follow') && (
          <Follow
            goal={goal}
            busy={busy}
            onFollow={(on) => void run(() => api('goals/follow', { id, on }).then(load))}
          />
        )}
      </GoalHead>
      <Steps column={goal.column} />
      <Refused why={refused || error || words.error} />
      <Offered goal={goal} busy={busy} onAct={(what) => void act(what)} />
      <div className="board-two">
        <div className="board-stack">
          {editing ? (
            <GoalForm
              goal={goal}
              places={[{ ...goal.place, people: goal.people }]}
              me={goal.me}
              busy={busy}
              onSend={(_project, { text, why, check }: NewGoal) =>
                void act('edit', { text, why: why ?? '', check }, 'Changed.').then(
                  (done) => done && setEditing(false),
                )
              }
              onCancel={() => setEditing(false)}
            />
          ) : (
            <DoneWhen
              goal={can('goals/act') ? goal : { ...goal, can: [] }}
              busy={busy}
              onAct={(what, more) => void act(what, more)}
            />
          )}
          {can('goals/act') && !editing && (
            <Ways goal={goal} busy={busy} onTake={() => void act('take', {}, 'It is yours now.')}>
              {mayRun && <Start goal={goal} busy={starting} onStart={(bare) => void start(bare)} />}
            </Ways>
          )}
          {mayCheck && (goal.column === 'work' || checked) && (
            <CheckNow
              busy={checking}
              last={checked}
              bare={goal.bare ? { computer: 'this computer' } : undefined}
              onCheck={(bare) => void check(bare)}
            />
          )}
          {left}
          {now && !now.mine && can('team/comment') && (
            <TellRun run={now} onTell={(text, direction) => words.tell(now, text, direction)} />
          )}
          {now?.mine && can('team/steer') && (
            <Steer run={now} onSteer={(on) => words.steer(now, on)} />
          )}
        </div>
        <div className="board-stack">
          <Happened goal={goal} />
          <Change goal={goal} pullHref={pullAddress(remote, goal.pull?.number)} />
          {can('goals/act') && !editing && (
            <Acts
              goal={goal}
              busy={busy}
              onAct={(what, more) => act(what, more)}
              onEdit={() => setEditing(true)}
              onDelete={() =>
                run(() => api('goals/delete', { id }), 'Deleted.').then((gone) => {
                  if (gone) location.hash = board;
                })
              }
            />
          )}
        </div>
      </div>
    </section>
  );
}
