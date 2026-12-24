// A teammate's request for work, for the person who was asked (0.35, STEP3 A9): the plan their MyPi wrote, as
// text to read and start, and with Change as fields. With it what the work may use, and Start, Not now,
// Answer instead. It is under the thread's messages, in the frame of what only you see. Nothing starts from
// here but by Start, and only the plan as it stands on this page: the command that checks the work and the
// test it runs are there in full before it. In a browser you paired it is there to read.
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import type { PlanFields, PlanMark, PlanView, RequestView, StartAnswer } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { OpenPull } from '../research/OpenPull.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';
import { TITLE_MAX, workTitle } from '../words.js';
import { day } from './model.js';
import { Problem, UsedNote, UsedRow } from './parts.js';
import { setTyped, useTyped } from './typed.js';

/** What was changed in a plan and not saved: it stays while the tab is open, as other typed text does. */
export const planKey = (thread: string) => `plan:${thread}`;
const EMPTY: PlanFields = {
  goal: '',
  title: '',
  check: '',
  test: null,
  files: [],
  tests: null,
  condition: '',
  network: false,
  pr: false,
};
type Patch = Partial<PlanFields>;
const readPatch = (text: string | undefined): Patch => {
  try {
    return JSON.parse(text ?? '{}') as Patch;
  } catch {
    return {};
  }
};

/** The request as this computer has it, read again when its thread changes or its run goes on. */
export function useRequest(id: string, on: boolean) {
  const [view, setView] = useState<RequestView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      api<RequestView>('threads/plan', { id }).then(
        (next) => {
          setView(next);
          setError('');
        },
        (e: unknown) => setError(errorText(e)),
      ),
    [id],
  );
  useEffect(() => {
    if (!on) return;
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      const ours = e.type === 'team.thread' && (!e.thread || e.thread === id);
      if (!ours && e.type !== 'reset' && !e.type.startsWith('research.')) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 150);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load, on, id]);
  return { view, error, load, setView };
}

/** One part of the plan: its name, what it is for, the field, then what is to be known of it. */
function Part({
  label,
  hint,
  id,
  children,
  below,
}: {
  label: string;
  hint?: ReactNode;
  id: string;
  children: ReactNode;
  below?: ReactNode;
}) {
  return (
    <div className="plan-part">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p className="small muted" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {children}
      {below}
    </div>
  );
}
/** A command, whole: it goes on in the next line where it is long, and stays one line of a shell. */
const Command = ({
  id,
  value,
  example,
  readOnly,
  onChange,
}: {
  id: string;
  value: string;
  /** What such a command looks like, while there is none. */
  example: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) => (
  <textarea
    id={id}
    aria-describedby={`${id}-hint`}
    className="mono"
    rows={Math.max(1, Math.ceil(value.length / 60), value.split('\n').length)}
    value={value}
    placeholder={example}
    spellCheck={false}
    readOnly={readOnly}
    onKeyDown={(e) => {
      if (e.key === 'Enter') e.preventDefault();
    }}
    onChange={(e) => onChange(e.target.value)}
  />
);
const WHERE: Record<PlanMark['part'], string> = {
  goal: 'The goal',
  title: 'The title',
  check: 'The check',
  test: 'The test',
  files: 'The files',
  tests: 'The tests',
};
/** Words of a private note in a part that the project's people will read. */
const Marked = ({ marks, part }: { marks: PlanMark[]; part: PlanMark['part'] }) =>
  marks
    .filter((mark) => mark.part === part)
    .map(({ source }) => (
      <p key={`${source.kind}${source.id}`} className="notice warn small">
        {WHERE[part]} has words of a private note: “{source.text}” The project’s people will read
        them.
      </p>
    ));
/** What the one trial of the check said. */
function Trial({ plan, changed }: { plan: PlanView; changed: boolean }) {
  const { trial } = plan;
  if (changed) return <p className="small muted">MyPi tries it again when you save.</p>;
  if (!trial) return null;
  const look = { fails: ' fine', later: '', passes: ' wrong', cannot: ' wrong' }[trial.state];
  return (
    <div className={`plan-trial${look}`}>
      <p className="small">
        <span aria-hidden="true">{trial.state === 'fails' ? '✓' : '○'}</span> {trial.text}
      </p>
      {trial.tail && (
        <details className="small">
          <summary>What it printed</summary>
          <pre>{trial.tail}</pre>
        </details>
      )}
    </div>
  );
}
const Tick = ({
  label,
  means,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  means: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) => (
  <label className="tick">
    <input
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
    <span>
      <strong>{label}</strong> <span className="small muted">{means}</span>
    </span>
  </label>
);

/** Your own standards, which go to the agent with the condition. */
const Standards = ({ lines }: { lines: string[] }) =>
  lines.length > 0 && (
    <details className="small">
      <summary>
        Your standards go with it, from <a href={href({ page: 'your-mypi' })}>your page</a>
      </summary>
      <ul className="plan-standards">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
/** One part of the plan as text, with what is to be known of it. */
const Read = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="plan-part">
    <h3>{label}</h3>
    {children}
  </div>
);
/** Files or patterns in a line. */
const Paths = ({ paths }: { paths: string[] }) =>
  paths.map((path, i) => (
    <span key={path}>
      {i > 0 && ', '}
      <code>{path}</code>
    </span>
  ));
/**
 * The plan to read: what will work, how MyPi knows, what may change. The command and the test it runs are
 * whole here, with nothing folded away: they are what Start says yes to.
 */
function PlanText({ plan, asker }: { plan: PlanView; asker: string }) {
  return (
    <>
      <Read label="What works when it is done">
        <p className="plan-read">{plan.goal}</p>
        {plan.repeatsRequest && (
          <p className="notice warn small">
            It says a sentence of {asker}’s request again, and the project’s people will read it.
          </p>
        )}
        <Marked marks={plan.marks} part="goal" />
      </Read>
      <Read label="The pull request’s title">
        <p className="plan-read">{plan.title || workTitle(plan.goal)}</p>
        <Marked marks={plan.marks} part="title" />
      </Read>
      <Read label="How MyPi knows that it is done">
        <p className="small muted">This command fails today, and must pass 3 times in the end.</p>
        <pre className="plan-command">{plan.check}</pre>
        <Trial plan={plan} changed={false} />
        <Marked marks={plan.marks} part="check" />
        {plan.test && (
          <>
            <p className="small muted">
              It runs this test, <code>{plan.test.name}</code>. It only checks this work and is not
              kept. The agent adds one to the project’s own tests.
            </p>
            <pre className="plan-command">{plan.test.text.trimEnd()}</pre>
            <Marked marks={plan.marks} part="test" />
          </>
        )}
      </Read>
      <div className="plan-two">
        <Read label="Files it may change">
          <p>{plan.files.length ? <Paths paths={plan.files} /> : 'None yet'}</p>
          {plan.keeps.length > 0 && (
            <p className="small muted">
              Not <Paths paths={plan.keeps} />: the check runs it.
            </p>
          )}
          <Marked marks={plan.marks} part="files" />
        </Read>
        <Read label="The project’s own tests">
          {plan.tests ? (
            <>
              <pre className="plan-command">{plan.tests}</pre>
              <p className="small muted">Every change must pass them too.</p>
            </>
          ) : (
            <p>None are run.</p>
          )}
          <Marked marks={plan.marks} part="tests" />
        </Read>
      </div>
    </>
  );
}

interface PlanProps {
  thread: { id: string; name: string };
  view: RequestView;
  /** Null: one the person writes themselves, in this project. */
  plan: PlanView | null;
  project: { key: string; name: string };
  onView: (view: RequestView) => void;
  reload: () => Promise<void>;
  /** What stands beside Start: "Not now", and "Answer instead". */
  others: ReactNode;
}
function Plan({ thread, view, plan, project, onView, reload, others }: PlanProps) {
  const { id, name: asker } = thread;
  const field = useId();
  const [typed, setChanges] = useTyped(planKey(id));
  const patch = readPatch(typed?.text);
  const was: PlanFields = plan ?? EMPTY;
  const now: PlanFields = { ...was, ...patch };
  const changed = Object.keys(patch).length > 0;
  // It opens as text. A condition can be added to that; anything else is changed in its field.
  const [opened, setOpened] = useState(false);
  const [adds, setAdds] = useState(false);
  const fields = opened || !plan || Object.keys(patch).some((part) => part !== 'condition');
  /** Another plan than the one these changes were made in. */
  const moved = changed && !!plan && typed?.of !== plan.at;
  const [busy, setBusy] = useState<'save' | 'start' | null>(null);
  const [error, setError] = useState('');
  const [alone, setAlone] = useState(false);
  const [mayGo, setMayGo] = useState(false);
  const [offer, setOffer] = useState<Extract<StartAnswer, { started: false }>['offer'] | null>(
    null,
  );
  const can = host().can('threads/plan/save') && host().can('threads/start');
  const locked = !can || !!busy;
  const change = (next: Patch) => {
    const all: Patch = { ...patch, ...next };
    for (const key of Object.keys(all) as (keyof PlanFields)[])
      if (JSON.stringify(all[key]) === JSON.stringify(was[key])) delete all[key];
    setChanges(
      Object.keys(all).length
        ? { text: JSON.stringify(all), ...(plan && { of: moved ? typed!.of! : plan.at }) }
        : null,
    );
    setOffer(null);
  };
  const save = async (more: Patch = {}) => {
    setBusy('save');
    setError('');
    try {
      onView(
        await api<RequestView>('threads/plan/save', {
          id,
          ...(plan ? { print: plan.print } : { project: project.key }),
          ...patch,
          ...more,
        }),
      );
      setChanges(null);
      setOpened(false);
      setAdds(false);
    } catch (e) {
      setError(errorText(e));
      await reload();
    } finally {
      setBusy(null);
    }
  };
  const start = async (base?: string) => {
    setBusy('start');
    setError('');
    setOffer(null);
    try {
      const answer = await api<StartAnswer>('threads/start', {
        id,
        print: plan!.print,
        ...(!view.sandbox && { unsandboxed: alone }),
        ...(plan!.marks.length && { private: mayGo }),
        ...(base && { base }),
      });
      if (answer.started) toast(`Started. ${asker} reads that your MyPi is working on it.`);
      else setOffer(answer.offer);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      await reload();
    }
  };
  const stops = !plan
    ? 'Save the plan first.'
    : changed
      ? 'Save your changes first.'
      : (plan.stops ??
        (plan.marks.length && !mayGo
          ? 'Change the words of the private note, or say that they may go.'
          : !view.sandbox && !alone
            ? 'Say yes to running it without a sandbox.'
            : ''));
  /** A tick under the text is kept at once: nothing else is being changed there. */
  const tick = (next: Patch) => (fields ? change(next) : void save(next));
  const rows = (text: string, least: number) =>
    Math.min(20, Math.max(least, text.split('\n').length + Math.floor(text.length / 90)));
  const { limits } = view;
  const again = !!view.run?.ended;
  return (
    <section className="draft plan" aria-labelledby="plan-head">
      <header className="draft-head">
        <span className="draft-only">Only you see this</span>
        <h2 id="plan-head">{plan ? 'Your MyPi wrote a plan' : 'Your plan'}</h2>
        <span className="small muted">
          {[plan && !again && 'Not started', `in ${project.name}`, plan && ago(plan.at)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </header>
      {plan?.why && <p className="plan-why">{plan.why}</p>}
      {plan?.unsure && (
        <p className="notice warn plan-unsure">
          <strong>Decide first:</strong> {plan.unsure}
        </p>
      )}
      {moved && (
        <p className="notice small" role="status">
          This is a new plan. What you changed in the one before is still in its boxes.
        </p>
      )}
      {!fields && plan && <PlanText plan={plan} asker={asker} />}
      {fields && (
        <>
          <Part
            id={`${field}-goal`}
            label="What works when it is done"
            hint="The project’s people read this, in the pull request and its report."
            below={
              <>
                {plan && !patch.goal && plan.repeatsRequest && (
                  <p className="notice warn small">
                    It says a sentence of {asker}’s request again. Use your own words if others
                    should not read it.
                  </p>
                )}
                {plan && patch.goal === undefined && <Marked marks={plan.marks} part="goal" />}
              </>
            }
          >
            <textarea
              id={`${field}-goal`}
              aria-describedby={`${field}-goal-hint`}
              rows={rows(now.goal, 2)}
              value={now.goal}
              readOnly={locked}
              onChange={(e) => change({ goal: e.target.value })}
            />
          </Part>
          <Part
            id={`${field}-title`}
            label="The pull request’s title"
            hint="And its commit’s. Leave it empty for the first sentence above."
            below={plan && patch.title === undefined && <Marked marks={plan.marks} part="title" />}
          >
            {/* One line that goes on in the next where the window is narrow. */}
            <textarea
              id={`${field}-title`}
              aria-describedby={`${field}-title-hint`}
              rows={1}
              value={now.title}
              maxLength={TITLE_MAX}
              placeholder={workTitle(now.goal)}
              readOnly={locked}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
              }}
              onChange={(e) => change({ title: e.target.value })}
            />
          </Part>
          <Part
            id={`${field}-check`}
            label="How MyPi knows that it is done"
            hint="This command fails today, and must pass 3 times in the end."
            below={
              <>
                {plan && (
                  <Trial
                    plan={plan}
                    changed={
                      !!(patch.check ?? patch.files) ||
                      patch.test !== undefined ||
                      patch.network !== undefined
                    }
                  />
                )}
                {plan && patch.check === undefined && <Marked marks={plan.marks} part="check" />}
              </>
            }
          >
            <Command
              id={`${field}-check`}
              example="npm test -- retry"
              value={now.check}
              readOnly={locked}
              onChange={(check) => change({ check })}
            />
          </Part>
          {now.test ? (
            // Open from the start: it is part of what Start says yes to.
            <details className="plan-test" open>
              <summary>
                The test it runs: <code>{now.test.name}</code>
              </summary>
              <p className="small muted">
                It only checks this work, and is not kept. The agent adds one to the project’s own
                tests.
              </p>
              <textarea
                className="mono"
                aria-label={`The test ${now.test.name}`}
                rows={rows(now.test.text, 6)}
                value={now.test.text}
                spellCheck={false}
                readOnly={locked}
                onChange={(e) => change({ test: { ...now.test!, text: e.target.value } })}
              />
              {plan && patch.test === undefined && <Marked marks={plan.marks} part="test" />}
            </details>
          ) : null}
          <div className="plan-two">
            <Part
              id={`${field}-files`}
              label="Files it may change"
              hint="One pattern a line, from the top of the project."
              below={
                <>
                  {!!plan?.keeps.length && (
                    <p className="small muted">
                      Not{' '}
                      {plan.keeps.map((path, i) => (
                        <span key={path}>
                          {i > 0 && ', '}
                          <code>{path}</code>
                        </span>
                      ))}
                      : the check runs it.
                    </p>
                  )}
                  {plan && !patch.files && <Marked marks={plan.marks} part="files" />}
                </>
              }
            >
              <textarea
                id={`${field}-files`}
                aria-describedby={`${field}-files-hint`}
                className="mono"
                rows={Math.max(3, now.files.length)}
                value={now.files.join('\n')}
                placeholder="src/retry/**"
                spellCheck={false}
                readOnly={locked}
                onChange={(e) => change({ files: e.target.value.split('\n') })}
              />
            </Part>
            <Part
              id={`${field}-tests`}
              label="The project’s own tests"
              hint="Every change must pass them too. Empty: none."
              below={
                plan && patch.tests === undefined && <Marked marks={plan.marks} part="tests" />
              }
            >
              <Command
                id={`${field}-tests`}
                example="npm test"
                value={now.tests ?? ''}
                readOnly={locked}
                onChange={(tests) => change({ tests: tests || null })}
              />
            </Part>
          </div>
        </>
      )}
      {!fields && !adds && !now.condition ? (
        can && (
          <p>
            <button className="link" disabled={locked} onClick={() => setAdds(true)}>
              Add a condition
            </button>{' '}
            <span className="small muted">Only the agent reads it.</span>
          </p>
        )
      ) : !fields && !adds && patch.condition === undefined ? (
        <div className="plan-part">
          <h3>You ask of it</h3>
          <p className="plan-read">{now.condition}</p>
          <p className="small muted">Only the agent reads this, with your standards.</p>
        </div>
      ) : (
        <Part
          id={`${field}-condition`}
          label="Add a condition"
          hint="Only the agent reads it, with your standards. Neither is in a commit, the report or the pull request."
          below={fields && <Standards lines={view.standards} />}
        >
          <textarea
            id={`${field}-condition`}
            aria-describedby={`${field}-condition-hint`}
            autoFocus={adds}
            rows={rows(now.condition, 2)}
            value={now.condition}
            placeholder={can ? 'Keep the old name working until March.' : 'None'}
            readOnly={locked}
            onChange={(e) => change({ condition: e.target.value })}
          />
        </Part>
      )}
      {!fields && <Standards lines={view.standards} />}
      <div className="plan-ticks">
        <Tick
          label="Let it use the network."
          means="Off, nothing it runs can reach out."
          checked={now.network}
          disabled={locked}
          onChange={(network) => tick({ network })}
        />
        <Tick
          label="Open the pull request when it passes."
          means="Off, you look at the result first."
          checked={now.pr}
          disabled={locked}
          onChange={(pr) => tick({ pr })}
        />
      </div>
      <dl className="plan-limits small">
        <div>
          <dt>At most</dt>
          <dd>
            {limits.attempts} attempts, {limits.minutes} minutes, {limits.attemptMinutes} for each
          </dd>
        </div>
        <div>
          <dt>Starts from</dt>
          <dd>
            {plan?.base ? (
              <>
                <code>{plan.base.branch}</code> of the remote, fetched first
              </>
            ) : (
              'the main branch of the remote, fetched first'
            )}
          </dd>
        </div>
        <div>
          <dt>Where it works</dt>
          <dd>{view.sandbox ? 'In a copy, in a sandbox' : 'In a copy, without a sandbox'}</dd>
        </div>
        <div>
          <dt>At the end</dt>
          <dd>
            {view.opinion
              ? `The check, 3 times. ${view.opinion} gives a second opinion.`
              : 'The check, 3 times. No second opinion here.'}
          </dd>
        </div>
      </dl>
      {plan && (plan.used.length > 0 || plan.read.length > 0) && (
        <details className="small plan-used">
          <summary>What your MyPi read for it</summary>
          <ul className="draft-used">
            {plan.used.map((s) => (
              <UsedNote key={`${s.kind}${s.id}`} source={s} />
            ))}
            {plan.read.map((path) => (
              <UsedRow key={path} tag="your code" quiet={false}>
                <code>{path}</code>
              </UsedRow>
            ))}
          </ul>
        </details>
      )}
      <div className="draft-send">
        {can && !changed && !!plan?.marks.length && (
          <Tick
            label="The words of the private note may go."
            means="The project’s people will read them."
            checked={mayGo}
            disabled={locked}
            onChange={setMayGo}
          />
        )}
        {!view.sandbox && (
          <div className="notice warn">
            <p>This computer cannot isolate the work. The agent’s commands run as you.</p>
            {can && (
              <Tick
                label="Run it all the same, for this request."
                means="You are asked each time."
                checked={alone}
                disabled={locked}
                onChange={setAlone}
              />
            )}
          </div>
        )}
        <Problem>{error && withCode(error)}</Problem>
        {offer && (
          <div className="notice warn plan-offer" role="status">
            <p>
              {offer.why} The last code that is here is <code>{offer.branch}</code> at{' '}
              <code>{offer.commit.slice(0, 7)}</code>, of {day(offer.at)}.
            </p>
            <button disabled={!!busy} onClick={() => void start(offer.commit)}>
              Start from that one
            </button>
          </div>
        )}
        {can ? (
          <div className="actions draft-actions">
            {changed || !plan ? (
              <>
                <button
                  className="primary"
                  disabled={!!busy || !changed}
                  onClick={() => void save()}
                >
                  {busy === 'save' ? 'Saving, and trying the check…' : 'Save'}
                </button>
                {plan && (
                  <button
                    disabled={!!busy}
                    onClick={() => {
                      setChanges(null);
                      setOpened(false);
                      setAdds(false);
                    }}
                  >
                    Undo changes
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  className="primary"
                  disabled={!!busy || !!stops}
                  onClick={() => void start()}
                >
                  {busy === 'start'
                    ? 'Starting…'
                    : busy === 'save'
                      ? 'Saving…'
                      : again
                        ? 'Start again'
                        : 'Start'}
                </button>
                <button
                  disabled={!!busy}
                  onClick={() => {
                    setOpened(!fields);
                    setAdds(false);
                  }}
                >
                  {fields ? 'Back to the text' : 'Change'}
                </button>
              </>
            )}
            {others}
            {stops && !busy && <span className="small warn-text">{stops}</span>}
            {busy === 'start' && (
              <span className="small muted" role="status">
                MyPi fetches the project and tries the check once. This can take some minutes.
              </span>
            )}
          </div>
        ) : (
          <div className="plan-there">
            <p className="small">
              Start it, change it or say “not now” at {host().computer ?? 'your computer'}:
            </p>
            <CopyLine command={`mypi team start ${id.slice(0, 11)}`} />
          </div>
        )}
      </div>
    </section>
  );
}

/** "Not now", with a word on why, if the person has one. */
function NotNow({
  asker,
  onNo,
  onClose,
}: {
  asker: string;
  onNo: (why: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useId();
  return (
    <form
      className="own-words not-now"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void onNo(why.trim()).finally(() => setBusy(false));
      }}
    >
      <label htmlFor={field}>Tell {asker} “not now”</label>
      <textarea
        id={field}
        autoFocus
        rows={2}
        value={why}
        placeholder="Why, if you like. They read it as your words."
        onChange={(e) => setWhy(e.target.value)}
      />
      <div className="own-row">
        <button className="primary" disabled={busy}>
          {busy ? 'Sending…' : 'Say not now'}
        </button>
        <button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Everything the person who was asked has of a request, under its messages. */
export function RequestPart({
  thread,
  at,
  request,
  onDone,
}: {
  thread: { id: string; name: string };
  /** The state the thread is in. */
  at: string;
  request: ReturnType<typeof useRequest>;
  /** The thread is another one now: read it again. */
  onDone: () => Promise<void>;
}) {
  const { id, name } = thread;
  const { view, error, load, setView } = request;
  const [saying, setSaying] = useState(false);
  const [problem, setProblem] = useState('');
  const [chosen, setChosen] = useState('');
  const [own, setOwn] = useState(false);
  const [typed] = useTyped(planKey(id));
  /** It waits for them, or for another try. */
  const waits = ['passed', 'declined', 'failed', 'checked'].includes(at);
  if (!view) return error ? <p className="notice warn small">{withCode(error)}</p> : null;
  const { state, plan, run, projects } = view;
  /** Work that is done may be left as it is too. What was declined already, not again. */
  const mayDecline = (at === 'passed' || at === 'checked') && host().can('threads/decline');
  const make = (project: string) =>
    api<RequestView>('threads/plan/make', { id, ...(project && { project }) }).then(
      (next) => {
        setOwn(false);
        setView(next);
      },
      (e: unknown) => setProblem(errorText(e)),
    );
  const others = waits && !saying && (
    <>
      {mayDecline && <button onClick={() => setSaying(true)}>Not now</button>}
      {host().can('threads/reply') && (
        <button onClick={() => document.getElementById('own-words')?.focus()}>
          Answer instead
        </button>
      )}
    </>
  );
  const project = projects.find((p) => p.key === chosen) ?? projects[0];
  const blank = own || (!plan && !!typed);
  // Once it was tried, or put off, the plan is there for another start and no longer in the way.
  const folded = (it: ReactNode) =>
    at === 'passed' ? (
      it
    ) : (
      <details className="plan-again" open={!!typed}>
        <summary>
          {run?.ended ? 'The plan, to start it again' : 'The plan, to start it after all'}
        </summary>
        {it}
      </details>
    );
  return (
    <>
      {run && (
        <section className="card request-run" aria-label="The work">
          <p>{run.line}</p>
          {/* What it is for once it passed: the pull request, theirs to open (T22). */}
          {run.passed && (at === 'checked' || run.pull?.url) && (
            <OpenPull
              run={run}
              asked
              onDone={() => {
                void load();
                void onDone();
              }}
            />
          )}
          <p className="actions">
            <a
              className={run.passed ? 'button' : 'button primary'}
              href={href({ page: 'run', run: run.id })}
            >
              {run.ended ? 'See the result' : 'Watch the work'}
            </a>
            {run.ended && others}
          </p>
        </section>
      )}
      {state === 'writing' && (
        <p className="draft-writing" role="status">
          <span className="draft-only">Only you see this</span> Your MyPi is writing a plan. It
          reads your code and notes, then tries the check once.
        </p>
      )}
      {state === 'starting' && (
        <p className="draft-writing" role="status">
          <span className="draft-only">Only you see this</span> Starting: MyPi fetches the project
          and tries the check once.
        </p>
      )}
      {state === 'none' && waits && !blank && (
        <section className="draft plan-none" aria-label="No plan">
          <header className="draft-head">
            <span className="draft-only">Only you see this</span>
            <h2>No plan yet</h2>
          </header>
          <p>{view.why}</p>
          {projects.length > 1 && host().can('threads/plan/make') && (
            <label className="plan-project">
              Project{' '}
              <select value={project!.key} onChange={(e) => setChosen(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="actions draft-actions">
            {project && host().can('threads/plan/make') && (
              <>
                <button onClick={() => void make(project.key)}>Make a plan</button>
                <button onClick={() => setOwn(true)}>Write one yourself</button>
              </>
            )}
            {others}
          </div>
        </section>
      )}
      {((state === 'ready' && plan && waits) || (state === 'none' && blank && project)) &&
        folded(
          <Plan
            thread={thread}
            view={view}
            plan={plan}
            project={plan?.project ?? project!}
            onView={(next) => {
              setOwn(false);
              setView(next);
            }}
            reload={async () => {
              await load();
              await onDone();
            }}
            others={
              <>
                {!run?.ended && others}
                {!plan && !typed && <button onClick={() => setOwn(false)}>Cancel</button>}
              </>
            }
          />,
        )}
      <Problem>{problem && withCode(problem)}</Problem>
      {saying && waits && (
        <NotNow
          asker={name}
          onClose={() => setSaying(false)}
          onNo={(why) =>
            api('threads/decline', { id, ...(why && { why }) }).then(
              async () => {
                setSaying(false);
                setTyped(planKey(id), null);
                await Promise.all([load(), onDone()]);
              },
              (e: unknown) => setProblem(errorText(e)),
            )
          }
        />
      )}
    </>
  );
}
