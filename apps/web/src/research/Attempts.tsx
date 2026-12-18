import { useEffect, useRef, useState } from 'react';
import type { ExperimentView, IdeaView, ResearchSnapshot } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { href, replacePage } from '../routes.js';
import { useStore } from '../store.js';
import { ago } from '../util.js';
import { attemptResult, noteWords, readableNumber, readableNumbers, WordBadge } from '../words.js';
import { AT_ITEMS, AT_NEXT, attemptFilters, ideaGroups, ideaLine, MOVES, UP_NEXT } from './run.js';
import { act } from './Workspace.js';

/** A number with its sign, as people read it: "+2", "-0.0114". */
const signed = (value: number, text = readableNumber(value)) => `${value > 0 ? '+' : ''}${text}`;
/**
 * "gain +2, needed +1.4" for an attempt the keep rule would keep, from its stored decision (0.27).
 * A dropped attempt's note already says so, and an attempt from before 0.27 has no decision. The
 * two read side by side, so a gain never reads the same as a different bar (0.32).
 */
function gained(e: ExperimentView): string | null {
  const decision = e.decision;
  if (decision?.step !== 'keep' || typeof decision.gain !== 'number') return null;
  const [gain, bar] = readableNumbers([decision.gain, decision.bar]);
  const needed = typeof decision.bar === 'number' ? `, needed ${signed(decision.bar, bar!)}` : '';
  return `gain ${signed(decision.gain, gain!)}${needed}`;
}
/**
 * What MyPi measured for an attempt, and what its agent expected: two cells, read side by side
 * (0.32), so an expectation never reads the same as a different measure.
 */
function Measures({ e }: { e: ExperimentView }) {
  const [measured, expected] = readableNumbers([e.metric, e.expected]);
  return (
    <>
      <td>{measured ?? '—'}</td>
      <td className="muted">{expected ?? ''}</td>
    </>
  );
}
/** An idea that is not an attempt yet (or was one): what it is, and where to move it. */
function IdeaRow({ idea, task, working }: { idea: IdeaView; task: string; working: number }) {
  const [error, setError] = useState('');
  return (
    <tr className={`idea-row ${idea.status}`}>
      <td colSpan={9}>
        {/* One cell across the table: an idea reads whole at any width, with its menu beside it. */}
        <div className="idea">
          <div className="idea-text">
            <strong>{idea.title}</strong>
            {idea.brief && <div className="small muted clamp">{idea.brief}</div>}
            {/* Why it waits: a dead end of an earlier run (0.30), or an agent withdrew from it. */}
            {idea.status === 'paused' && idea.summary && (
              <div className="small muted">{idea.summary}</div>
            )}
            <div className="small muted">{ideaLine(idea, working)}</div>
            {error && <div className="notice error small">{error}</div>}
          </div>
          <span className="muted small">{ago(idea.created)}</span>
          {host().can('research/plan') && (
            <select
              aria-label="Move idea"
              className="small"
              value=""
              onChange={(e) => {
                const move = MOVES.find(([key]) => key === e.target.value);
                if (!move) return;
                setError('');
                act('research/plan', { task, op: 'set', id: idea.id, ...move[2] }, task).catch(
                  (x: Error) => setError(x.message),
                );
              }}
            >
              <option value="">Move…</option>
              {MOVES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </div>
      </td>
    </tr>
  );
}
/** A new idea for the plan: what to try, and why or how. */
function AddIdea({ task }: { task: string }) {
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [error, setError] = useState('');
  const add = async () => {
    try {
      await act('research/plan', { task, op: 'add', title, brief }, task);
      setTitle('');
      setBrief('');
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <form
      className="add-idea"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) void add();
      }}
    >
      <input
        type="text"
        aria-label="New idea"
        placeholder="New idea, e.g. “Cache the tokenizer output”"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <input
        type="text"
        aria-label="Why or how"
        placeholder="Why or how (optional)"
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
      />
      <button className="primary" disabled={!title.trim()}>
        Add idea
      </button>
      {error && <span className="notice error small">{error}</span>}
    </form>
  );
}
/** Per-item results the metric reports: what moved, what never changes, and the metric's notes. */
function PerItem({ snap }: { snap: ResearchSnapshot }) {
  const [all, setAll] = useState(false);
  const items = snap.items ?? [];
  const constant = items.filter((i) => i.constant && i.runs > 1);
  const shown = all ? items : items.filter((i) => !i.constant || i.runs < 2);
  return (
    <section id="run-items" className="per-item" aria-label="Per item">
      {snap.metricNotes?.length ? (
        <>
          <h3>Notes from the metric</h3>
          <ul className="plain">
            {[...snap.metricNotes].reverse().map((n, i) => (
              <li key={i}>
                <span className="muted small">
                  {n.experiment !== null ? `#${n.experiment} · ` : ''}
                  {ago(n.at)}
                </span>{' '}
                {n.text}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {items.length > 0 && (
        <>
          <h3>Per item</h3>
          {constant.length > 0 && (
            <p className="muted small">
              {constant.length} of {items.length} items gave the same result in every run, so they
              can't show a change.{' '}
              <button className="link" onClick={() => setAll(!all)}>
                {all ? 'Hide them' : 'Show them'}
              </button>
            </p>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Baseline</th>
                  <th>Best</th>
                  <th>Range</th>
                  <th>Runs</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((i) => {
                  // An item's numbers read side by side (0.32): none reads as another it is not.
                  const [baseline, best, min, max] = readableNumbers([
                    i.baseline,
                    i.best,
                    i.min,
                    i.max,
                  ]);
                  return (
                    <tr key={i.name}>
                      <td>
                        <code>{i.name}</code>
                      </td>
                      <td>{baseline ?? '—'}</td>
                      <td>{best ?? '—'}</td>
                      <td>
                        {min}–{max}
                      </td>
                      <td>{i.runs}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
function Diff({ n, text, onClose }: { n: number; text: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // It opens under a table that may be long: bring it into view, once for each attempt.
  useEffect(() => box.current?.scrollIntoView({ block: 'nearest' }), [n]);
  return (
    <div className="diff" ref={box}>
      <div className="row spread">
        <strong>Attempt {n}</strong>
        <button onClick={onClose}>Close</button>
      </div>
      <pre>
        {text.split('\n').map((l, i) => (
          <span
            key={i}
            className={
              l.startsWith('+')
                ? 'add'
                : l.startsWith('-')
                  ? 'del'
                  : l.startsWith('@@')
                    ? 'hunk'
                    : ''
            }
          >
            {l}
            {'\n'}
          </span>
        ))}
      </pre>
    </div>
  );
}
/**
 * What the run tried and what it will try: one table. The measured attempts, newest first, then
 * the ideas still to try ("Up next"), each with where to move it. Per-item results follow when the
 * metric reports them. `item` is an attempt's number, `next` or `items`: the part to open at.
 */
export function AttemptsTab({ snap, item }: { snap: ResearchSnapshot; item?: string | undefined }) {
  const activity = useStore((s) => s.activity);
  const [filter, setFilter] = useState(item === AT_NEXT ? UP_NEXT : 'all');
  const [finished, setFinished] = useState(false);
  const [diff, setDiff] = useState<{ n: number; text: string } | null>(null);
  const [error, setError] = useState('');
  const { task } = snap;
  // The address says which part is open: `attempts/next` is what is still to try.
  useEffect(() => {
    setFilter((f) => (item === AT_NEXT ? UP_NEXT : f === UP_NEXT ? 'all' : f));
    const id = item === AT_ITEMS ? 'run-items' : item && item !== AT_NEXT ? `attempt-${item}` : '';
    if (id)
      document
        .getElementById(id)
        ?.scrollIntoView({ block: id === 'run-items' ? 'start' : 'center' });
  }, [item]);
  const choose = (next: string) => {
    setFilter(next);
    // "Up next" has an address of its own; the other filters stay on the tab's.
    if ((next === UP_NEXT) !== (item === AT_NEXT))
      replacePage({
        page: 'run',
        run: task.id,
        tab: 'attempts',
        ...(next === UP_NEXT && { item: AT_NEXT }),
      });
  };
  const all = snap.experiments.map((e) => ({ e, word: attemptResult(e, task.direction) }));
  const plans = snap.ideas.length > 0 || task.lead;
  const filters = attemptFilters(
    all.map((row) => row.word),
    filter,
    plans,
  );
  const rows =
    filter === UP_NEXT
      ? []
      : all.filter((row) => filter === 'all' || row.word.label === filter).reverse();
  const working = (id: number) =>
    snap.agents.filter((a) => a.idea === id && (activity[a.id] ?? a).ended === null).length;
  const groups = ideaGroups(snap.ideas, working);
  const done = groups.filter((g) => g.finished).reduce((n, g) => n + g.ideas.length, 0);
  // The plan is part of the whole table, and all of it under "up next".
  const planned = filter === UP_NEXT || (filter === 'all' && plans);
  const idea = (id: number | null) => snap.ideas.find((i) => i.id === id)?.title;
  const show = (n: number) =>
    api<{ diff: string }>('research/diff', { task: task.id, n }).then(
      (r) => {
        setError('');
        setDiff({ n, text: r.diff || '(no changes)' });
      },
      (e: Error) => setError(e.message),
    );
  return (
    <div className="attempts">
      <div className="row filters">
        {filters.map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => choose(f)}>
            {f}
          </button>
        ))}
        <span className="muted small">{snap.experiments.length} total</span>
      </div>
      <div className="table-wrap">
        <table>
          {/* The columns are the measured attempts': an idea has none of them yet. */}
          {filter !== UP_NEXT && (
            <thead>
              <tr>
                <th>#</th>
                <th>Agent</th>
                <th>Result</th>
                <th>{task.metricName ?? 'metric'}</th>
                <th title="What the agent expected before MyPi measured">Expected</th>
                <th>Change</th>
                <th>Hypothesis</th>
                <th>When</th>
                <th />
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map(({ e, word }) => (
              <tr
                key={e.n}
                id={`attempt-${e.n}`}
                className={String(e.n) === item ? `${e.status} at` : e.status}
              >
                <td>{e.n}</td>
                <td>
                  <a
                    href={href({
                      page: 'run',
                      run: task.id,
                      tab: 'agents',
                      ...(e.agent && { item: e.agent }),
                    })}
                  >
                    {e.lane}
                  </a>
                </td>
                <td>
                  <WordBadge word={word} />
                </td>
                <Measures e={e} />
                <td>{e.delta === null ? '' : signed(e.delta)}</td>
                <td className="hypothesis" title={e.summary ?? ''}>
                  {idea(e.idea) && <span className="badge">{idea(e.idea)}</span>}{' '}
                  {e.hypothesis ?? ''}
                  {e.cause && <div className="muted small">Cause: {e.cause}</div>}
                  {(gained(e) || e.note) && (
                    <div className="muted small">
                      {[gained(e), e.note && noteWords(e.note)].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </td>
                <td className="muted small">{ago(e.started)}</td>
                <td>
                  {(e.commit || e.patchPath) && (
                    <button className="small" onClick={() => void show(e.n)}>
                      Diff
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {planned &&
            groups
              .filter((group) => finished || !group.finished)
              .map((group) => (
                <tbody key={group.title} className="ideas">
                  <tr className="group">
                    <th colSpan={9} scope="rowgroup">
                      {group.title} <span className="count">{group.ideas.length}</span>
                    </th>
                  </tr>
                  {group.ideas.map((i) => (
                    <IdeaRow key={i.id} idea={i} task={task.id} working={working(i.id)} />
                  ))}
                  {!group.ideas.length && (
                    <tr className="idea-row">
                      <td colSpan={9} className="muted small">
                        No idea waits to be tried.
                      </td>
                    </tr>
                  )}
                </tbody>
              ))}
        </table>
        {!rows.length && filter !== UP_NEXT && <p className="muted">No attempts here yet.</p>}
      </div>
      {error && <p className="notice error small">{error}</p>}
      {diff && <Diff n={diff.n} text={diff.text} onClose={() => setDiff(null)} />}
      {planned && done > 0 && (
        <p className="muted small tried">
          {done} {done === 1 ? 'idea was' : 'ideas were'} tried or dropped.{' '}
          <button className="link" onClick={() => setFinished(!finished)}>
            {finished ? 'Hide them' : 'Show them'}
          </button>
        </p>
      )}
      {planned && host().can('research/plan') && <AddIdea task={task.id} />}
      {filter !== UP_NEXT && (snap.items?.length || snap.metricNotes?.length) ? (
        <PerItem snap={snap} />
      ) : null}
    </div>
  );
}
