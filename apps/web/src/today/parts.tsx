// Today's three sections, drawn from a TodayFeed: what needs you, what is running, and what
// happened since you left. They take everything as props (no host, no store, no routes), so MyPi
// Cloud can draw them around its own merged list.
import { useState, type ReactNode } from 'react';
import type { HomeRun, TodayAction, TodayItem, TodayRunning, TodaySince } from '@mypi/shared';
import { Inline } from '../markdown.js';
import { CopyLine } from '../ui/Copy.js';
import { ago, pct } from '../util.js';
import {
  providerWaitLine,
  readableNumbers,
  runState,
  sessionState,
  waitsForProvider,
  WordBadge,
} from '../words.js';
import {
  actionsFor,
  atComputerLine,
  itemLabel,
  orderNeeds,
  RUN_KIND,
  runProgress,
  sessionProgress,
  sinceTitle,
} from './feed.js';

/** Do an item's action. Resolves once done; the page says how it went. */
export type Act = (item: TodayItem, action: TodayAction) => Promise<void>;
/** One thing that needs you: what it is, where, and its actions (asked first where they say so). */
function Need({
  item,
  can,
  act,
  inProject,
}: {
  item: TodayItem;
  can: (route: string) => boolean;
  act: Act;
  inProject: boolean;
}) {
  const [asking, setAsking] = useState<TodayAction | null>(null);
  const [busy, setBusy] = useState(false);
  // 0.36: a goal that an agent proposes goes with the words as its person left them.
  const [words, setWords] = useState(item.words ?? '');
  const editable = (action: TodayAction) => item.words !== undefined && 'text' in action.body;
  const elsewhere = atComputerLine(item, can);
  const run = async (action: TodayAction) => {
    setBusy(true);
    const text = words.trim();
    try {
      await act(
        item,
        editable(action) && text ? { ...action, body: { ...action.body, text } } : action,
      );
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  return (
    <li className="need" aria-label={`${itemLabel(item)}: ${item.title}`}>
      <p className="need-top">
        <span className="tag">{itemLabel(item)}</span>
        {item.project && !inProject && <span>{item.project.name}</span>}
        <span>{ago(item.at)}</span>
      </p>
      <p className="need-title">{item.title}</p>
      {item.detail && <p className="need-detail">{item.detail}</p>}
      {/* 0.33: a command to run at the computer, and where the actions are taken when not here. */}
      {item.command && <CopyLine command={item.command.line} where={item.command.where} />}
      {elsewhere && (
        <p className="need-detail need-elsewhere">
          <Inline text={elsewhere} />
        </p>
      )}
      {asking ? (
        <div className="actions need-ask">
          {editable(asking) && (
            <input
              autoFocus
              type="text"
              className="need-words"
              aria-label="Its words"
              maxLength={200}
              value={words}
              onChange={(e) => setWords(e.target.value)}
            />
          )}
          <span>{asking.confirm}</span>
          <button className="primary" disabled={busy} onClick={() => void run(asking)}>
            {asking.label}
          </button>
          <button disabled={busy} onClick={() => setAsking(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="actions">
          {actionsFor(item, can).map((action) => (
            <button
              key={action.label}
              disabled={busy}
              onClick={() => (action.confirm ? setAsking(action) : void run(action))}
            >
              {action.label}
            </button>
          ))}
          <a className="button" href={item.href}>
            Open
          </a>
        </div>
      )}
    </li>
  );
}
/** Needs you: agents waiting first, then the newest. */
export function NeedsYou({
  items,
  can,
  act,
  inProject = false,
  children,
}: {
  items: TodayItem[];
  /** Whether the host allows a route: an action it does not is left out. */
  can: (route: string) => boolean;
  act: Act;
  /** On a project's own page: every item is in it, so none names it. */
  inProject?: boolean;
  /** Anything else that waits for an answer, before the items (the local page: link questions). */
  children?: ReactNode;
}) {
  const ordered = orderNeeds(items);
  return (
    <section className="today-part" aria-labelledby="today-needs">
      <h2 id="today-needs">
        Needs you
        {ordered.length > 0 && <span className="count warn">{ordered.length}</span>}
      </h2>
      {children}
      {ordered.length ? (
        <ul className="needs">
          {ordered.map((item) => (
            <Need key={item.id} item={item} can={can} act={act} inProject={inProject} />
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing needs you right now.</p>
      )}
    </section>
  );
}
/** How far a run got, in a few words; a session's tool, or what it waits for. */
const progress = (r: TodayRunning) => (r.run ? runProgress(r.run) : sessionProgress(r));
const share = (run: HomeRun) =>
  run.maxExperiments ? Math.min(100, Math.round((run.experiments / run.maxExperiments) * 100)) : 0;
/** Running now: runs at work and live sessions, each in the words of words.ts. */
export function RunningNow({
  running,
  empty = 'Nothing is running. Start something above.',
  inProject = false,
}: {
  running: TodayRunning[];
  /** What to say when nothing runs: a page with no start box above says it its own way. */
  empty?: string;
  /** On a project's own page: everything runs in it, so no row names it. */
  inProject?: boolean;
}) {
  return (
    <section className="today-part" aria-labelledby="today-running">
      <h2 id="today-running">Running now</h2>
      {running.length ? (
        <ul className="running">
          {running.map((r) => (
            <li key={r.id}>
              <a className="running-row" href={r.href}>
                <span className="tag">{r.run ? RUN_KIND[r.run.kind] : 'Session'}</span>
                <span className="running-main">
                  <strong>{r.title}</strong>
                  <span className="small muted">
                    {[!inProject && r.project?.name, progress(r)].filter(Boolean).join(' · ')}
                  </span>
                  {/* Paused by its provider's limit (0.32): it reads running, and says until when. */}
                  {r.run && waitsForProvider(r.run) && (
                    <span className="small muted wait">{providerWaitLine(r.run.resumeAt!)}</span>
                  )}
                </span>
                <WordBadge word={r.run ? runState(r.run) : sessionState(r)} />
                {r.run?.maxExperiments ? (
                  <span className="progress" aria-hidden>
                    <span style={{ width: `${share(r.run)}%` }} />
                  </span>
                ) : (
                  <span />
                )}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{empty}</p>
      )}
    </section>
  );
}
/** Best value after each experiment: a small line, lower or higher is better per the run. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const w = 140;
  const h = 34;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const y = (v: number) => h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6);
  const points = values.map((v, i) => `${(i / (values.length - 1)) * w},${y(v)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
      <polyline points={points} />
    </svg>
  );
}
/** A run that ended: its state, its result and how it got there. */
export function RunCard({ run }: { run: HomeRun }) {
  // Its start and its best read side by side (0.32): a best never reads as a different start.
  const [start, best] = readableNumbers([run.baseline, run.best]).map((text) => text ?? '—');
  return (
    <a className="card run-card" href={`#/research/${encodeURIComponent(run.id)}`}>
      <div className="row spread">
        <strong>{run.name}</strong>
        <WordBadge word={runState(run)} />
      </div>
      {run.kind === 'optimize' ? (
        <p className="metric-line">
          {run.metricName ?? 'metric'} {start} → <strong>{best}</strong>{' '}
          <span className="muted">{pct(run.baseline, run.best)}</span>
          {run.verdict && (
            <span className={`badge verdict ${run.verdict.replace(' ', '-')}`}>{run.verdict}</span>
          )}
        </p>
      ) : (
        <p className="metric-line">
          {run.kept} {run.kind === 'build' ? 'kept' : 'results'}
        </p>
      )}
      <Spark values={run.spark} />
      <p className="small muted">
        {run.experiments}
        {run.maxExperiments ? ` of ${run.maxExperiments}` : ''} experiments · {run.kept} kept
      </p>
    </a>
  );
}
/**
 * What happened since you left: the morning summary, the attempts and notes counted, the runs that
 * ended and new findings. `onWrite` writes the summary now (left out where the host may not).
 */
export function SinceYesterday({
  since,
  onWrite,
  summary = true,
  children,
}: {
  since: TodaySince;
  onWrite?: () => void;
  /** False where none can come (0.35.5): a team's own server that asks no computer. */
  summary?: boolean;
  /** After the rest (the local page: the team's digest, and what syncs). */
  children?: ReactNode;
}) {
  const m = since.memory;
  const tiles: [number, string][] = [
    ...(since.attempts
      ? ([
          [since.attempts.kept, 'kept'],
          [since.attempts.deadEnds, since.attempts.deadEnds === 1 ? 'dead end' : 'dead ends'],
        ] as [number, string][])
      : []),
    [m.added, m.added === 1 ? 'new note' : 'new notes'],
    ...(since.findings.length
      ? ([[since.findings.length, 'new findings']] as [number, string][])
      : []),
  ];
  const also = [m.changed && `${m.changed} changed`, m.forgot && `${m.forgot} forgotten`].filter(
    Boolean,
  );
  return (
    <section className="today-part" aria-labelledby="today-since">
      <h2 id="today-since">{sinceTitle(since.at)}</h2>
      {(summary || since.summary) && (
        <div className="card today-summary">
          {since.summary ? (
            <>
              <p>{since.summary.text}</p>
              <p className="muted small">Morning summary · {ago(since.summary.at)}</p>
            </>
          ) : (
            <p className="muted">The morning summary appears here each day.</p>
          )}
          {onWrite && (
            <button className="link small" onClick={onWrite}>
              Write it now
            </button>
          )}
        </div>
      )}
      <ul className="today-tiles">
        {tiles.map(([n, label]) => (
          <li key={label}>
            <strong>{n}</strong>
            <span>{label}</span>
          </li>
        ))}
      </ul>
      {(also.length > 0 || m.topics > 0) && (
        <p className="small muted">
          {also.length > 0 && `Notes: ${also.join(', ')}. `}
          {m.topics > 0 && `Topics refreshed in ${m.topics} project${m.topics === 1 ? '' : 's'}.`}
        </p>
      )}
      {since.runs.length > 0 && (
        <div className="run-cards">
          {since.runs.map((run) => (
            <RunCard key={run.id} run={run} />
          ))}
        </div>
      )}
      {since.findings.length > 0 && (
        <ul className="plain today-findings">
          {since.findings.map((f, i) => (
            <li key={i}>
              <a href={`#/research/${encodeURIComponent(f.task)}`}>{f.name}</a>: {f.text}
            </li>
          ))}
        </ul>
      )}
      {children}
    </section>
  );
}
