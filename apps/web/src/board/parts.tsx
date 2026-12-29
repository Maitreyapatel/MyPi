// What the pages of a team's board are drawn from (0.36, STEP4). Everything comes in as props: no host, no store and no
// routes, so MyPi Cloud can draw the same from its own data. What the person does goes out as an act of the protocol.
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { LinePart } from '../../../../packages/protocol/src/goal-words.js';
import { Mark, Problem, Sure, Words } from '../people/parts.js';
import { ago } from '../util.js';
import type { WorkRow } from '../work/list.js';
import {
  ANYONE,
  askAbout,
  boardLine,
  COLUMNS,
  draftOf,
  emptyDraft,
  goalFrom,
  goalHead,
  ideas,
  LIMIT,
  measured,
  MINE,
  numbersNow,
  onDay,
  target,
  when,
  type BoardView,
  type Draft,
  type GoalAct,
  type GoalCard,
  type GoalColumn,
  type GoalPage,
  type GoalRunNow,
  type HeadsUp,
  type NewGoal,
} from './model.js';

/** The parts of a line, one after the other: words, a command as code, and a day. */
export function Line({ parts }: { parts: readonly LinePart[] }) {
  return parts.map((part, i) => (
    <span key={i}>
      {i > 0 && ' '}
      {'text' in part ? part.text : 'code' in part ? <code>{part.code}</code> : onDay(part.day)}
    </span>
  ));
}
/** Why something was refused, where the person is looking. A command in it reads as one. */
export const Refused = ({ why }: { why: string | undefined }) => (
  <Problem>{why && <Words text={why} />}</Problem>
);
function Says({ goal: { line } }: { goal: Pick<GoalCard, 'line'> }) {
  return (
    <span className={`board-says is-${line.tone}`}>
      {line.tone === 'good' && '✓ '}
      <Line parts={line.parts} />
    </span>
  );
}

// ─── The board ──────────────────────────────────────────────────────────────────────────────────

const Who = ({ name }: { name: string }) => (
  <span className="board-who">
    <Mark name={name} />
    <span>{name}</span>
  </span>
);
/** A goal's card: its sentence, how far it is, whose it is, and its project or pull request. */
export function Card({ card, href, place }: { card: GoalCard; href: string; place: string }) {
  const { ownerName, beside } = card;
  return (
    <a className="card board-card" href={href}>
      <strong>{card.text}</strong>
      <Says goal={card} />
      <span className="board-foot">
        {ownerName ? <Who name={ownerName} /> : <span>{place}</span>}
        <span className="board-beside">{ownerName ? (beside ?? place) : beside}</span>
      </span>
    </a>
  );
}
/** A run at work that has no goal: one of a computer from before 0.36. */
function RunCardLoose({ run, href }: { run: WorkRow; href: string }) {
  return (
    <a className="card board-card" href={run.href ?? href}>
      <strong>{run.title}</strong>
      <span className="board-says is-work">{run.progress || 'a run works on it'}</span>
      <span className="board-foot">
        <Who name={run.by ?? 'A teammate'} />
        <span className="board-beside">{run.project?.name}</span>
      </span>
    </a>
  );
}
/** Cards of one column that show at first. */
const FIRST = 20;
function Column({
  column,
  label,
  none,
  cards,
}: {
  column: GoalColumn;
  label: string;
  none: string;
  cards: ReactElement[];
}) {
  const [all, setAll] = useState(false);
  const id = useId();
  const hidden = all ? 0 : Math.max(0, cards.length - FIRST);
  return (
    <section className={`board-column of-${column}`} aria-labelledby={id}>
      <h2 id={id}>
        {label} <span className="board-count">{cards.length}</span>
      </h2>
      {cards.length ? (
        <ul>
          {cards.slice(0, cards.length - hidden).map((card) => (
            <li key={card.key}>{card}</li>
          ))}
        </ul>
      ) : (
        <p className="small muted">{none}</p>
      )}
      {hidden > 0 && (
        <button className="link small" onClick={() => setAll(true)}>
          Show {hidden} more
        </button>
      )}
    </section>
  );
}
/** The four columns. They stand below each other on a phone, "At work" first (board.css). */
export function Columns({
  board,
  runs,
  hrefOf,
  runsHref,
}: {
  board: Pick<BoardView, 'cards' | 'places'>;
  /** Runs at work that have no goal. */
  runs: WorkRow[];
  hrefOf: (goal: string) => string;
  /** Where a run without a page of its own is listed. */
  runsHref: string;
}) {
  const names = new Map(board.places.map((place) => [place.id, place.name]));
  return (
    <div className="board-columns">
      {COLUMNS.map((column) => (
        <Column
          key={column.column}
          {...column}
          cards={[
            ...board.cards
              .filter((card) => card.column === column.column)
              .map((card) => (
                <Card
                  key={card.id}
                  card={card}
                  href={hrefOf(card.id)}
                  place={names.get(card.project) ?? ''}
                />
              )),
            ...(column.column === 'work'
              ? runs.map((run) => <RunCardLoose key={run.id} run={run} href={runsHref} />)
              : []),
          ]}
        />
      ))}
    </div>
  );
}
/** The top of the board: how much is at work and to take, and the button that opens the form. */
export function BoardHead({
  board,
  runs,
  onNew,
}: {
  board: Pick<BoardView, 'cards'>;
  runs: number;
  /** Left out where this browser may not write a goal, or while the form is open. */
  onNew?: (() => void) | undefined;
}) {
  return (
    <header className="board-head">
      <div>
        <h1>Board</h1>
        <p className="muted">
          {boardLine(board.cards, runs)}.{' '}
          <span className="board-how">A card moves when its check passes.</span>
        </p>
      </div>
      {onNew && (
        <button className="primary" onClick={onNew}>
          New goal
        </button>
      )}
    </header>
  );
}
/** What is not on the board, at its foot. */
export const BoardFoot = ({
  older,
  results,
  finished,
}: {
  older: string;
  results: string;
  /** The server's page of what the team finished (0.37), where the board is on a computer. */
  finished?: string | undefined;
}) => (
  <p className="board-links small">
    {finished && (
      <a href={finished} target="_blank" rel="noreferrer">
        What your team finished
      </a>
    )}
    <a href={older}>Set aside, and done before</a>
    <a href={results}>Results from before</a>
  </p>
);

/** Heads-ups that show at first. */
const UPS = 3;
/** "Heads-up: your agent and Ben's are both changing `src/orders.ts`.", with a button that asks Ben. */
export function HeadsUps({
  ups,
  onAsk,
}: {
  ups: HeadsUp[];
  /** Send a question about it to that person's MyPi; a refusal is thrown. Left out where nobody can be asked. */
  onAsk?: ((up: HeadsUp, question: string) => Promise<void>) | undefined;
}) {
  const [all, setAll] = useState(false);
  if (!ups.length) return null;
  const shown = all ? ups : ups.slice(0, UPS);
  return (
    <section className="board-ups" aria-label="Heads-up">
      {shown.map((up) => (
        <Up key={`${up.project} ${up.user} ${up.path}`} up={up} onAsk={onAsk} />
      ))}
      {ups.length > shown.length && (
        <button className="link small" onClick={() => setAll(true)}>
          Show {ups.length - shown.length} more
        </button>
      )}
    </section>
  );
}
function Up({ up, onAsk }: { up: HeadsUp; onAsk?: Parameters<typeof HeadsUps>[0]['onAsk'] }) {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!onAsk || busy || !text?.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onAsk(up, text.trim());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="board-up">
      <p>
        <strong>Heads-up:</strong> your agent and {up.name}&apos;s are both changing{' '}
        <code>{up.path}</code>.
      </p>
      {text === null ? (
        onAsk && <button onClick={() => setText(askAbout(up))}>Ask {up.name}</button>
      ) : (
        <form onSubmit={(e) => void send(e)}>
          <input
            autoFocus
            type="text"
            value={text}
            maxLength={1000}
            aria-label={`Your question to ${up.name}`}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="primary" disabled={busy || !text.trim()}>
            {busy ? 'Sending…' : 'Send'}
          </button>
          <button type="button" disabled={busy} onClick={() => setText(null)}>
            Cancel
          </button>
          <Refused why={error} />
        </form>
      )}
    </div>
  );
}

/** A goal that an agent proposed on this computer, before anybody else knows of it. Its words can be changed. */
export function Proposal({
  text,
  why,
  done,
  agent,
  place,
  hers,
  busy,
  error,
  onPut,
  onDrop,
}: {
  text: string;
  why?: string | undefined;
  /** When it is done, in words. */
  done: ReactNode;
  agent: string;
  /** The project it is for. Null: no team has it any more. */
  place: string | null;
  /** It says what a private note says: whoever puts it on the board says yes to that, or changes the words. */
  hers?: boolean | undefined;
  busy: boolean;
  error?: string | undefined;
  onPut: (text: string, may: boolean) => void;
  onDrop: () => void;
}) {
  const [words, setWords] = useState(text);
  const [may, setMay] = useState(false);
  const id = useId();
  return (
    <form
      className="card board-proposal"
      onSubmit={(e) => {
        e.preventDefault();
        if (words.trim() && place && !busy) onPut(words.trim(), may);
      }}
    >
      <label htmlFor={id}>
        <strong>{agent} proposes a goal</strong>
        {place && <span className="muted"> for {place}. Only you see it.</span>}
      </label>
      <textarea
        id={id}
        rows={2}
        value={words}
        maxLength={LIMIT.text}
        onChange={(e) => setWords(e.target.value)}
      />
      <p className="small muted">
        Done when {done}.{why && ` ${why}`}
      </p>
      {!place && (
        <p className="small warn-text">Its project is not a team&apos;s now, so it has no board.</p>
      )}
      {hers && place && (
        <>
          <p className="small warn-text">
            It says what one of your private notes says. Change the words, or let it go as it is.
          </p>
          <label className="board-tick">
            <input
              type="checkbox"
              checked={may}
              disabled={busy}
              onChange={(e) => setMay(e.target.checked)}
            />
            Everyone in {place} may read it
          </label>
        </>
      )}
      <Refused why={error} />
      <div className="board-buttons">
        {place && (
          <button className="primary" disabled={busy || !words.trim()}>
            Put it on the board
          </button>
        )}
        <button type="button" disabled={busy} onClick={onDrop}>
          No
        </button>
      </div>
    </form>
  );
}

// ─── The form of a goal ─────────────────────────────────────────────────────────────────────────

type Place = BoardView['places'][number];
const KINDS: readonly [Draft['kind'], string][] = [
  ['look', 'Someone looks at it'],
  ['command', 'A command passes'],
  ['number', 'A number is reached'],
];
/**
 * Write a goal, or change one (`goal`): one sentence is enough, and whoever wrote it looks at it. What does not
 * fit is said when it is sent.
 */
export function GoalForm({
  places,
  me,
  goal,
  busy,
  error,
  onSend,
  onCancel,
}: {
  places: readonly Place[];
  me: string;
  goal?: GoalPage;
  busy: boolean;
  error?: string | undefined;
  onSend: (place: string, goal: NewGoal) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => (goal ? draftOf(goal) : emptyDraft()));
  const [chosen, setChosen] = useState(goal?.project ?? places[0]?.id ?? '');
  const [problem, setProblem] = useState('');
  const id = useId();
  const place = places.find((one) => one.id === chosen) ?? places[0];
  const others = (place?.people ?? []).filter((one) => one.id !== me);
  const set = (patch: Partial<Draft>) => {
    setProblem('');
    setDraft((was) => ({ ...was, ...patch }));
  };
  const field = (name: 'command' | 'name' | 'unit' | 'target' | 'now', max: number) => ({
    type: 'text',
    value: draft[name],
    maxLength: max,
    onChange: (e: { target: { value: string } }) => set({ [name]: e.target.value }),
  });
  return (
    <form
      className="card board-form"
      aria-label={goal ? 'Change the goal' : 'New goal'}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !place) return;
        const made = goalFrom(draft, me);
        if ('problem' in made) setProblem(made.problem);
        else onSend(place.id, made.goal);
      }}
    >
      <div className="board-field">
        <label htmlFor={`${id}text`}>What is wanted, in one sentence</label>
        <textarea
          autoFocus
          id={`${id}text`}
          rows={2}
          value={draft.text}
          maxLength={LIMIT.text}
          placeholder="For example: say why an import failed"
          onChange={(e) => set({ text: e.target.value })}
          onKeyDown={(e) => {
            // One sentence has one line: Enter sends it, as in a field.
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }}
        />
      </div>
      <fieldset>
        <legend>Done when</legend>
        <div className="board-kinds">
          {KINDS.filter(([kind]) => kind !== 'number' || goal?.check.kind === kind).map(
            ([kind, label]) => (
              <label key={kind}>
                <input
                  type="radio"
                  name={`${id}kind`}
                  checked={draft.kind === kind}
                  onChange={() => set({ kind })}
                />
                {label}
              </label>
            ),
          )}
        </div>
        {goal?.check.kind !== 'number' && (
          <p className="small muted">
            A number to reach? MyPi finds and measures those: <code>mypi try</code> in the project,
            then <strong>Put it on the board</strong>.
          </p>
        )}
        {draft.kind === 'look' && (
          <div className="board-row">
            <label className="board-field">
              Who looks
              <select value={draft.who || me} onChange={(e) => set({ who: e.target.value })}>
                <option value={goal ? goal.author : me}>
                  {goal && goal.author !== me ? goal.authorName : 'You'}
                </option>
                {others
                  .filter((one) => one.id !== goal?.author)
                  .map((one) => (
                    <option key={one.id} value={one.id}>
                      {one.name}
                    </option>
                  ))}
              </select>
            </label>
          </div>
        )}
        {draft.kind === 'command' && (
          <div className="board-row">
            <label className="board-field wide">
              The command
              <input {...field('command', LIMIT.command)} placeholder="pnpm test imports" />
            </label>
          </div>
        )}
        {draft.kind === 'number' && (
          <div className="board-row">
            <label className="board-field wide">
              What is measured
              <input {...field('name', LIMIT.name)} placeholder="Time of the tests" />
            </label>
            <label className="board-field">
              It should be
              <select
                value={draft.direction}
                onChange={(e) => set({ direction: e.target.value as Draft['direction'] })}
              >
                <option value="lower">under</option>
                <option value="higher">over</option>
              </select>
            </label>
            <label className="board-field few">
              Number
              <input {...field('target', 20)} inputMode="decimal" placeholder="30" />
            </label>
            <label className="board-field few">
              Unit
              <input {...field('unit', LIMIT.unit)} placeholder="s" />
            </label>
            <label className="board-field few">
              Now
              <input {...field('now', 20)} inputMode="decimal" placeholder="41" />
            </label>
          </div>
        )}
      </fieldset>
      <div className="board-row">
        {!goal && places.length > 1 && (
          <label className="board-field">
            Project
            <select
              value={place?.id}
              onChange={(e) => {
                setChosen(e.target.value);
                // Other people are in it: nobody who was chosen may be.
                set({ who: '', whose: draft.whose === MINE ? MINE : ANYONE });
              }}
            >
              {places.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!goal && (
          <label className="board-field">
            Who does it
            <select value={draft.whose} onChange={(e) => set({ whose: e.target.value })}>
              <option value={ANYONE}>Anyone can take it</option>
              <option value={MINE}>I do</option>
              {others.map((one) => (
                <option key={one.id} value={one.id}>
                  Offer it to {one.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="board-field wide">
          Why (optional)
          <input
            type="text"
            value={draft.why}
            maxLength={LIMIT.why}
            onChange={(e) => set({ why: e.target.value })}
          />
        </label>
      </div>
      <Refused why={problem || error} />
      <div className="board-buttons">
        <button className="primary" disabled={busy}>
          {goal ? 'Save' : 'Put it on the board'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ─── A goal's page ──────────────────────────────────────────────────────────────────────────────

/** The line of four steps, as far as the goal is. One that was set aside is at none of them. */
export function Steps({ column }: { column: GoalColumn | null }) {
  const at = COLUMNS.findIndex((one) => one.column === column);
  return (
    <ol className="board-steps">
      {COLUMNS.map(({ column: one, label }, i) => (
        <li
          key={one}
          className={i < at ? 'was' : i === at ? 'now' : undefined}
          aria-current={i === at ? 'step' : undefined}
        >
          {label}
        </li>
      ))}
    </ol>
  );
}
/** The top of a goal's page. `children`: the button that follows it. */
export function GoalHead({
  goal,
  board,
  children,
}: {
  goal: GoalPage;
  /** Where the board is. */
  board: string;
  children?: ReactNode;
}) {
  return (
    <>
      <p className="crumb small muted">
        <a href={board}>Board</a> › {goal.place.name}
      </p>
      <header className="board-head goal-head">
        <div>
          <h1 className={goal.text.length > 60 ? 'long' : undefined}>{goal.text}</h1>
          <p className="muted">
            {goalHead(goal, ago)} · #{goal.n}
          </p>
        </div>
        {children}
      </header>
    </>
  );
}
/** "Tell me when it is done", or that you hear of it. Nothing for a goal that is over. */
export function Follow({
  goal,
  busy,
  onFollow,
}: {
  goal: GoalPage;
  busy: boolean;
  onFollow: (on: boolean) => void;
}) {
  if (goal.done || goal.aside || goal.owner === goal.me) return null;
  return (
    <button aria-pressed={goal.follows} disabled={busy} onClick={() => onFollow(!goal.follows)}>
      {goal.follows ? 'You hear when it is done' : 'Tell me when it is done'}
    </button>
  );
}
/** How it is known that the check passed: a fresh copy is worth more than a session. */
function howPassed({ passed, ownerName, line }: GoalPage): string {
  if (!passed || line.tone !== 'good') return '';
  if (passed.how === 'fresh') return 'MyPi checked it in a fresh copy.';
  if (passed.how === 'session') return `MyPi saw it pass in a session on ${ownerName}'s computer.`;
  return '';
}
/** When the goal is done, how far it is, and why it is worth doing. Who is to look says here what they saw. */
export function DoneWhen({
  goal,
  busy,
  onAct,
}: {
  goal: GoalPage;
  busy: boolean;
  onAct: (act: GoalAct, more?: { saw?: string }) => void;
}) {
  const { check, column, why, pull, can } = goal;
  const looks = can.includes('good');
  // What the card says is here only when it says more than when the goal is done.
  const more = running(goal) || goal.failed || pull || goal.offered || column !== 'work';
  const says = more && !(check.kind === 'number' && column === 'work' && !running(goal));
  const how = howPassed(goal);
  return (
    <section className="card board-part">
      <h2>Done when</h2>
      {column === 'take' ? (
        <dl className="board-facts">
          <dt>{check.kind === 'number' ? 'The number' : 'The check'}</dt>
          <dd>
            {check.kind === 'number' ? (
              `${check.name}, ${target(check)}`
            ) : (
              <Line parts={goal.doneWhen} />
            )}
          </dd>
          {check.kind === 'number' && check.now !== null && (
            <>
              <dt>Now</dt>
              <dd>{measured(check.now, check.unit, check.noise)}</dd>
            </>
          )}
          {why && (
            <>
              <dt>Why</dt>
              <dd>{why}</dd>
            </>
          )}
        </dl>
      ) : (
        <>
          <p>
            <Line parts={goal.doneWhen} />.{' '}
            {numbersNow(goal) && <span className="muted">{numbersNow(goal)}.</span>}
          </p>
          {says && (
            <p>
              <Says goal={goal} />
            </p>
          )}
          {how && (
            <p className="small muted">
              {how}
              {goal.passed?.commit && (
                <>
                  {' '}
                  The commit is <code>{goal.passed.commit.slice(0, 7)}</code>.
                </>
              )}
            </p>
          )}
          {why && <p className="muted">{why}</p>}
        </>
      )}
      {looks && (
        <>
          <p className="small muted">You are the one who looks at it.</p>
          <div className="board-buttons">
            <button
              className="primary"
              disabled={busy}
              onClick={() => onAct('good', pull?.state === 'open' ? { saw: pull.head } : {})}
            >
              Looks good
            </button>
            {can.includes('not-good') && (
              <button disabled={busy} onClick={() => onAct('not-good')}>
                Not yet
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
/** Somebody offers it to the reader: it is theirs once they take it. */
export function Offered({
  goal,
  busy,
  onAct,
}: {
  goal: GoalPage;
  busy: boolean;
  onAct: (act: GoalAct) => void;
}) {
  if (goal.offered && goal.offered !== goal.me)
    return (
      <p className="notice">
        Offered to {goal.offeredName}. It changes hands when {goal.offeredName} takes it.
      </p>
    );
  if (!goal.can.includes('refuse')) return null;
  return (
    <div className="board-up">
      <p>
        <strong>{goal.ownerName ?? goal.authorName} offers you this goal.</strong> It is yours once
        you take it.
      </p>
      <button disabled={busy} onClick={() => onAct('refuse')}>
        Not me
      </button>
    </div>
  );
}
/** Whether a run can work on it (`canTry` in the protocol): a command, or a number that MyPi measures by itself. */
export const runnable = ({ check }: Pick<GoalPage, 'check'>) =>
  check.kind === 'command' || (check.kind === 'number' && !!check.key);
/** Whether a run works on it now. */
export const running = ({ run }: Pick<GoalPage, 'run'>) => !!run && !run.ended;
/**
 * The two ways to take it (take.png). `children` is what starts a run: a button at the computer, or the
 * line to copy. A goal that is yours already offers the first one alone.
 */
export function Ways({
  goal,
  busy,
  onTake,
  children,
}: {
  goal: GoalPage;
  busy: boolean;
  onTake: () => void;
  children?: ReactNode;
}) {
  const take = goal.can.includes('take');
  const run = runnable(goal) && children;
  if (!take && !run) return null;
  const { check } = goal;
  return (
    <>
      <div className="board-ways">
        {run && (
          <section className="card board-part">
            <h2>Let your MyPi try it</h2>
            <p className="muted">
              Up to 10 ideas, each {check.kind === 'number' ? 'measured' : 'checked'} on your
              computer in a copy of its own. You see the result before anything is merged.
            </p>
            {children}
          </section>
        )}
        {take && (
          <section className="card board-part">
            <h2>Do it with your agent</h2>
            <p className="muted">
              {check.kind === 'look'
                ? 'The goal is yours. It is done when the one who looks at it says that it looks good.'
                : 'The goal is yours. MyPi notices when the check passes in one of your sessions, and moves the card.'}
            </p>
            <div className="board-buttons">
              <button className={run ? undefined : 'primary'} disabled={busy} onClick={onTake}>
                Take it
              </button>
            </div>
          </section>
        )}
      </div>
      {take && check.kind !== 'look' && (
        <p className="small muted">
          When you take it, your computer tells the board whether this check passed, when, and on
          which branch and commit. It tells nothing else that runs there.
        </p>
      )}
    </>
  );
}
/**
 * The switches of the heads-up, at the foot of the board: one for each project of a team that is on this computer. `from`:
 * the day from which the server takes names, when it does not yet.
 */
export function HeadsUpSwitches({
  projects,
  from,
  busy,
  onChange,
}: {
  projects: { id: string; name: string; yes: boolean; others: number | null }[];
  from: string | null;
  busy: boolean;
  onChange: (project: string, on: boolean) => void;
}) {
  return (
    <section className="board-switches">
      <h2>Heads-up</h2>
      <p className="small muted">
        Your agent hears when a teammate&apos;s agent changed the same file. For that, names of
        files that your agents are about to change go to teammates who said yes too. Never what is
        in them.
      </p>
      {from && <p className="small">It starts on {from}.</p>}
      {!from &&
        projects.map(({ id, name, yes, others }) => (
          <label key={id} className="board-tick">
            <input
              type="checkbox"
              checked={yes}
              disabled={busy}
              onChange={(e) => onChange(id, e.target.checked)}
            />
            {name}
            {yes && (
              <span className="muted">
                {others
                  ? ` with ${others} teammate${others === 1 ? '' : 's'}`
                  : ' (nobody else yet)'}
              </span>
            )}
          </label>
        ))}
    </section>
  );
}
/** Before a run of a command that a teammate wrote, on a computer that cannot isolate it: a yes to that, each time. */
export function Bare({
  computer,
  on,
  busy,
  onChange,
}: {
  computer: string;
  on: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="notice warn">
      <p>A teammate wrote this command, and {computer} cannot isolate it. It runs as you.</p>
      <label className="board-tick">
        <input
          type="checkbox"
          checked={on}
          disabled={busy}
          onChange={(e) => onChange(e.target.checked)}
        />
        Run it all the same
      </label>
    </div>
  );
}
/** What `goals/check` said last. */
export interface Checked {
  passed: boolean;
  commit: string;
  left: boolean;
  printed: string;
}
/** For a goal of yours that a command decides: check it now, and what came of that. */
export function CheckNow({
  busy,
  last,
  bare,
  onCheck,
}: {
  busy: boolean;
  last: Checked | null;
  /** The yes to a teammate's command where nothing isolates it. */
  bare?: { computer: string } | undefined;
  onCheck: (bare: boolean) => void;
}) {
  const [yes, setYes] = useState(false);
  return (
    <section className="card board-part">
      <h2>Check it now</h2>
      <p className="muted">
        MyPi notices when your agent runs the check alone on its line. Or run it here: once, in a
        fresh copy of your last commit.
      </p>
      {bare && <Bare computer={bare.computer} on={yes} busy={busy} onChange={setYes} />}
      <div className="board-buttons">
        <button disabled={busy || (!!bare && !yes)} onClick={() => onCheck(yes)}>
          {busy ? 'Checking…' : 'Check it'}
        </button>
      </div>
      {last && (
        <div role="status">
          <p className={last.passed ? 'good' : 'warn-text'}>
            {last.passed ? 'It passes' : 'It fails'} at <code>{last.commit.slice(0, 7)}</code>.
            {last.left && ' Changes that you have not committed were not in it.'}
          </p>
          {last.printed && (
            <details>
              <summary className="small">What it printed. Only you see it</summary>
              <pre className="small">{last.printed}</pre>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
/** What `goals/start` gets: the command that was on screen, since another one must not run. */
export const startBody = ({ id, check }: Pick<GoalPage, 'id' | 'check'>, bare: boolean) => ({
  id,
  ...(check.kind === 'command' && { saw: check.command }),
  ...(bare && { unsandboxed: true }),
});
/** The last ideas of the run that works on it, the newest first. `href`: the run's own page, at its owner's computer. */
export function Tried({
  run,
  goal,
  href,
}: {
  run: GoalRunNow;
  goal: Pick<GoalPage, 'check'>;
  href?: string | undefined;
}) {
  const list = ideas(run, goal.check);
  return (
    <section className="card board-part">
      <h2>What was tried</h2>
      {list.length ? (
        <ul className="board-ideas">
          {list.map((idea) => (
            <li key={idea.n}>
              <span>
                <Words text={idea.text} />
              </span>
              <span className="muted">
                {idea.tone === 'good' ? (
                  <span className="good">{idea.word}</span>
                ) : idea.value ? (
                  `${idea.value}, ${idea.word}`
                ) : (
                  idea.word
                )}
                {idea.tone === 'good' && idea.value && `, ${idea.value}`}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing yet. The first idea shows here in a moment.</p>
      )}
      {href && (
        <p className="small">
          <a href={href}>Open the run</a>
        </p>
      )}
    </section>
  );
}
const usedLine = (run: GoalRunNow) => {
  const used = run.card.used?.length ?? 0;
  return used ? `${used} teammate suggestion${used === 1 ? '' : 's'} used as directions` : '';
};
/**
 * Say something to a teammate's run: as a direction where its owner allows it, else its owner reads it and passes it
 * on. `form`: only the box, for a row in a list.
 */
export function TellRun({
  run,
  onTell,
  form = false,
}: {
  run: GoalRunNow;
  /** Resolves to whether it was sent: then the box is empty again. */
  onTell: (text: string, direction: boolean) => Promise<boolean>;
  form?: boolean;
}) {
  const [text, setText] = useState('');
  const [direction, setDirection] = useState(false);
  const [busy, setBusy] = useState(false);
  const { by, card } = run;
  const used = usedLine(run);
  const box = (
    <form
      className="board-say"
      aria-label={`Suggest something to ${by}'s run`}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !text.trim()) return;
        setBusy(true);
        void onTell(text.trim(), direction && !!card.steer).then((sent) => {
          if (sent) setText('');
          setBusy(false);
        });
      }}
    >
      <input
        type="text"
        value={text}
        maxLength={2000}
        placeholder="Suggest something to try"
        aria-label="Comment"
        onChange={(e) => setText(e.target.value)}
      />
      {card.steer && (
        <label>
          <input
            type="checkbox"
            checked={direction}
            onChange={(e) => setDirection(e.target.checked)}
          />
          as a direction
        </label>
      )}
      <button className={form ? 'small' : 'primary'} disabled={busy || !text.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </button>
      {used && <span className="small muted">{used}</span>}
    </form>
  );
  if (form) return box;
  return (
    <section className="card board-part">
      <h2>Tell it something</h2>
      <p className="small muted">
        {card.steer
          ? `${by} lets teammates speak to this run. A direction reaches its agents at once.`
          : `${by} reads it, and can pass it on to the run's agents.`}
      </p>
      {box}
    </section>
  );
}
/** The owner's tick that lets teammates' suggestions reach the run's agents. */
export function Steer({
  run,
  onSteer,
  form = false,
}: {
  run: GoalRunNow;
  onSteer: (on: boolean) => Promise<boolean>;
  form?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const used = usedLine(run);
  const tick = (
    <>
      <label className="board-tick">
        <input
          type="checkbox"
          checked={!!run.card.steer}
          disabled={busy}
          onChange={(e) => {
            setBusy(true);
            void onSteer(e.target.checked).then(() => setBusy(false));
          }}
        />
        Let teammates suggest directions (they reach the run&apos;s agents)
      </label>
      {used && <span className="small muted">{used}</span>}
    </>
  );
  if (form) return tick;
  return (
    <section className="card board-part">
      <h2>What teammates may say</h2>
      {tick}
    </section>
  );
}
/** What happened to it, the newest last, as it went. */
export function Happened({ goal }: { goal: GoalPage }) {
  const [all, setAll] = useState(false);
  const shown = all ? goal.events : goal.events.slice(-12);
  return (
    <section className="card board-part">
      <h2>What happened</h2>
      {shown.length < goal.events.length && (
        <button className="link small" onClick={() => setAll(true)}>
          Show all {goal.events.length}
        </button>
      )}
      <ol className="board-events small">
        {shown.map((event, i) => (
          <li key={i}>
            <time dateTime={new Date(event.at).toISOString()}>{when(event.at)}</time>
            <span>
              <Line parts={event.parts} />
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
/** The branch it is on and its pull request, once the owner's computer or GitHub said so. */
export function Change({ goal, pullHref }: { goal: GoalPage; pullHref?: string | undefined }) {
  const { branch, pull } = goal;
  if (!branch && !pull) return null;
  const name = pull && `#${pull.number}`;
  return (
    <section className="card board-part">
      <h2>{pull ? 'Pull request' : 'Branch'}</h2>
      {pull && (
        <p>
          {pullHref ? (
            <a href={pullHref} target="_blank" rel="noopener noreferrer">
              {name}
            </a>
          ) : (
            name
          )}{' '}
          is {pull.state}.
        </p>
      )}
      {branch && (
        <p className="small muted">
          On <code>{branch}</code>
        </p>
      )}
    </section>
  );
}

/** Hand it over: to whom. It stays yours until they take it. */
function HandOver({
  goal,
  busy,
  onOffer,
}: {
  goal: GoalPage;
  busy: boolean;
  onOffer: (to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const others = goal.people.filter((one) => one.id !== goal.owner && one.id !== goal.me);
  const [to, setTo] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!open && back.current) button.current?.focus();
    back.current = false;
  }, [open]);
  if (!others.length) return null;
  if (!open)
    return (
      <button ref={button} disabled={busy} onClick={() => setOpen(true)}>
        Hand it over
      </button>
    );
  const chosen = others.find((one) => one.id === to) ?? others[0]!;
  return (
    <form
      className="board-over"
      aria-label="Hand it over"
      onSubmit={(e) => {
        e.preventDefault();
        setOpen(false);
        onOffer(chosen.id);
      }}
    >
      <label className="board-field">
        To whom
        <select autoFocus value={chosen.id} onChange={(e) => setTo(e.target.value)}>
          {others.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <p className="small muted">
        {goal.owner ? 'It stays yours until they take it.' : 'It is theirs once they take it.'}
      </p>
      <div className="board-buttons">
        <button className="primary" disabled={busy}>
          Offer it
        </button>
        <button
          type="button"
          onClick={() => {
            back.current = true;
            setOpen(false);
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
/** Everything else the reader may do to the goal now, as the server says it (`can`). */
export function Acts({
  goal,
  busy,
  onAct,
  onEdit,
  onDelete,
}: {
  goal: GoalPage;
  busy: boolean;
  onAct: (act: GoalAct, more?: { to?: string }) => unknown;
  onEdit: () => void;
  onDelete: () => unknown;
}) {
  const can = (act: GoalPage['can'][number]) => goal.can.includes(act);
  const any = (['done', 'offer', 'free', 'edit', 'aside', 'back', 'again', 'delete'] as const).some(
    can,
  );
  if (!any) return null;
  const checked = goal.column === 'checked';
  return (
    <section className="card board-part">
      <h2>{goal.owner === goal.me && !goal.done ? 'It is yours' : 'What you can do'}</h2>
      <div className="board-buttons">
        {can('back') && (
          <button className="primary" disabled={busy} onClick={() => onAct('back')}>
            Bring it back
          </button>
        )}
        {can('again') && (
          <button disabled={busy} onClick={() => onAct('again')}>
            Open it again
          </button>
        )}
        {can('done') && (
          <Sure
            label="Done"
            question={
              checked ? 'Say that it is done?' : 'Say that it is done? Its check has not passed.'
            }
            yes="It is done"
            disabled={busy}
            onYes={() => void onAct('done')}
          />
        )}
        {can('edit') && (
          <button disabled={busy} onClick={onEdit}>
            Change it
          </button>
        )}
        {can('offer') && (
          <HandOver goal={goal} busy={busy} onOffer={(to) => onAct('offer', { to })} />
        )}
        {can('free') && (
          <Sure
            label="Give it back"
            question="Give it back? Anyone can take it then."
            disabled={busy}
            onYes={() => void onAct('free')}
          />
        )}
        {can('aside') && (
          <Sure
            label="Set aside"
            question="Set it aside? It leaves the board, and can come back."
            disabled={busy}
            onYes={() => void onAct('aside')}
          />
        )}
        {can('delete') && (
          <Sure
            label="Delete"
            question="Delete it for everyone? This cannot be undone."
            look="danger"
            loses
            disabled={busy}
            onYes={() => void onDelete()}
          />
        )}
      </div>
    </section>
  );
}
/** Goals that are not on the board: set aside, or done more than two weeks ago. */
export function Older({
  board,
  hrefOf,
}: {
  board: Pick<BoardView, 'cards' | 'places'>;
  hrefOf: (goal: string) => string;
}) {
  const names = new Map(board.places.map((place) => [place.id, place.name]));
  const parts: [string, GoalCard[], string][] = [
    ['Set aside', board.cards.filter((card) => card.aside), 'Nothing is set aside.'],
    ['Done', board.cards.filter((card) => card.done && !card.aside), 'Nothing is done yet.'],
  ];
  return parts.map(([title, cards, none]) => (
    <section key={title} className="board-older" aria-label={title}>
      <h2>{title}</h2>
      {cards.length ? (
        <ul>
          {cards.map((card) => (
            <li key={card.id}>
              <Card card={card} href={hrefOf(card.id)} place={names.get(card.project) ?? ''} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{none}</p>
      )}
    </section>
  ));
}
/** Its run ended, or cannot be seen now: where what it came to stands. */
export function RunLeft({ href, own = false }: { href: string; own?: boolean }) {
  return (
    <section className="card board-part">
      <h2>What was tried</h2>
      <p className="muted">
        {own
          ? 'Your run has a page with all it tried.'
          : 'The run ended. Its result stands in the project.'}{' '}
        <a href={href}>{own ? 'Open the run' : 'See the result'}</a>
      </p>
    </section>
  );
}
