// A watch's page (0.31, `#/watch/<id>`): the spec it measures, its state, branch and schedule, its
// values over time with the band where it stays quiet, the commits since its good one, and what can
// be done with it. "Watch this" is here too: on a spec of the new-run form, and on a finished run.
import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import type { WatchesView, WatchView } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { onEvent, refreshTasks, useStore } from '../store.js';
import { RUN_KIND } from '../today/feed.js';
import { Chart } from '../ui/Chart.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';
import { readableNumber, runState, watchState, WordBadge } from '../words.js';
import {
  buildCommits,
  errorLines,
  nextWords,
  scheduleChoice,
  scheduleWords,
  shortSha,
  valueText,
  watchChart,
  watchHeadline,
  watchMargin,
  type ScheduleChoice,
} from './model.js';

/** Said under every chooser that starts a watch. */
const ABOUT =
  'It measures on this computer, with no model. The first time takes a few runs, to learn the noise.';
/** A choice of the menu as the route takes it. */
const asBody = (choice: ScheduleChoice) =>
  'at' in choice ? { at: choice.at } : { every: choice.every };
const TIME = /^\d{2}:\d{2}$/;

/**
 * How often a watch measures: every hour, every 6 hours, or every day at a time. A schedule set in
 * a terminal that the menu has no choice for shows as it is, until another is chosen.
 */
export function ScheduleSelect({
  value,
  other,
  onChange,
  disabled = false,
}: {
  value: ScheduleChoice | null;
  /** The schedule in words, when `value` is null. */
  other?: string;
  onChange: (next: ScheduleChoice) => void;
  disabled?: boolean;
}) {
  const at = value && 'at' in value ? value.at : null;
  const [time, setTime] = useState(at ?? '02:00');
  useEffect(() => {
    if (at) setTime(at);
  }, [at]);
  const kind = value === null ? 'other' : 'at' in value ? 'at' : value.every;
  return (
    <span className="schedule">
      <select
        aria-label="How often"
        value={kind}
        disabled={disabled}
        onChange={(e) => {
          const next = e.target.value;
          if (next === '1h' || next === '6h') onChange({ every: next });
          else if (next === 'at') onChange({ at: time });
        }}
      >
        {kind === 'other' && (
          <option value="other" disabled>
            {other}
          </option>
        )}
        <option value="1h">every hour</option>
        <option value="6h">every 6 hours</option>
        <option value="at">every day at</option>
      </select>
      {kind === 'at' && (
        <input
          type="time"
          aria-label="Time of day"
          value={time}
          disabled={disabled}
          onChange={(e) => {
            setTime(e.target.value);
            if (TIME.test(e.target.value)) onChange({ at: e.target.value });
          }}
        />
      )}
    </span>
  );
}

/**
 * "Watch this" for one spec of a repository: a small chooser of how often, then Watch. A spec
 * already watched there reads "Watched" and opens its watch. `opens`: show the new watch's page.
 */
export function WatchThis({
  repo,
  name,
  opens = false,
  beside,
}: {
  repo: string;
  name: string;
  opens?: boolean;
  /**
   * Given (null for none), "What next" (0.32): Watch this and this action are one row of equal
   * buttons, with Watch's line under the row and the chooser under that.
   */
  beside?: ReactNode;
}) {
  const [watched, setWatched] = useState<WatchView[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState<ScheduleChoice>({ at: '02:00' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A browser that may only look, or a computer before 0.31, has no watches to start.
  const can = host().can('research/watch') && host().can('research/watches');
  useEffect(() => {
    if (!can) return;
    setWatched(null);
    setChoosing(false);
    setError('');
    api<WatchesView>('research/watches', { repo }).then(
      (r) => setWatched(r.watches.filter((w) => w.name === name)),
      () => setWatched([]),
    );
  }, [repo, name, can]);
  const paired = beside !== undefined;
  if (!can || !watched) return paired && beside ? <div className="next-pair">{beside}</div> : null;
  const first = watched[0];
  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const { watch } = await api<{ watch: WatchView }>('research/watch', {
        repo,
        name,
        ...asBody(choice),
      });
      toast(`Watching ${watch.name} on ${watch.branch}, ${scheduleWords(watch)}.`);
      if (opens) location.hash = href({ page: 'watch', watch: watch.id });
      else setWatched([watch]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const chooser = (
    <div
      className={paired ? 'watch-chooser' : 'watch-this watch-chooser'}
      role="group"
      aria-label="Watch this"
    >
      <div className="row">
        <ScheduleSelect value={choice} onChange={setChoice} disabled={busy} />
        <button className="primary small" disabled={busy} onClick={() => void start()}>
          {busy ? 'Starting…' : 'Watch'}
        </button>
        <button className="small" disabled={busy} onClick={() => setChoosing(false)}>
          Cancel
        </button>
      </div>
      <p className="muted small">{ABOUT}</p>
      {error && <p className="notice error small">{error}</p>}
    </div>
  );
  const line = first
    ? `on ${first.branch} · ${scheduleWords(first)}`
    : 'Measure it again on a schedule, and hear when it slips.';
  if (paired)
    return (
      <div className="watch-this">
        <div className="next-pair">
          {first ? (
            <a className="button" href={href({ page: 'watch', watch: first.id })}>
              Watched
            </a>
          ) : (
            <button aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
              Watch this
            </button>
          )}
          {beside}
        </div>
        {choosing && !first ? chooser : <p className="muted small">{line}</p>}
      </div>
    );
  if (first)
    return (
      <p className="watch-this">
        <a className="button small" href={href({ page: 'watch', watch: first.id })}>
          Watched
        </a>{' '}
        <span className="muted small">{line}</span>
      </p>
    );
  if (!choosing)
    return (
      <p className="watch-this">
        <button className="small" onClick={() => setChoosing(true)}>
          Watch this
        </button>{' '}
        <span className="muted small">{line}</span>
      </p>
    );
  return chooser;
}

/** An action of the page: its route and body, what to ask first, and what to say when done. */
interface Action {
  label: string;
  route: string;
  body: Record<string, unknown>;
  confirm?: string;
  done: string;
  danger?: boolean;
  disabled?: boolean;
}
/** Buttons for actions; one that asks first shows its question with a yes and Cancel. */
function Actions({ actions, onDone }: { actions: Action[]; onDone: (action: Action) => void }) {
  const [asking, setAsking] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const can = actions.filter((a) => host().can(a.route));
  if (!can.length) return null;
  const run = async (action: Action) => {
    setBusy(true);
    try {
      await api(action.route, action.body);
      toast(action.done);
      onDone(action);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  if (asking)
    return (
      <div className="actions watch-ask">
        <span>{asking.confirm}</span>
        <button
          className={asking.danger ? 'danger' : 'primary'}
          disabled={busy}
          onClick={() => void run(asking)}
        >
          {asking.label}
        </button>
        <button disabled={busy} onClick={() => setAsking(null)}>
          Cancel
        </button>
      </div>
    );
  return (
    <div className="actions">
      {can.map((action) => (
        <button
          key={action.label}
          className={action.danger ? 'danger' : undefined}
          disabled={busy || action.disabled}
          onClick={() => (action.confirm ? setAsking(action) : void run(action))}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
/** What can be done with the watch at any time: measure, pause or resume, its schedule, stop. */
function Controls({ w, reload }: { w: WatchView; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const which = { repo: w.repo, name: w.name, branch: w.branch };
  const change = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await api('research/watch', { ...which, ...body });
      toast(done);
      reload();
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const paused = w.state === 'paused';
  const actions: Action[] = [
    ...(paused
      ? []
      : [
          {
            label: w.measuring ? 'Measuring…' : 'Measure now',
            route: 'research/watch/now',
            body: { id: w.id },
            done: 'It measures in a moment.',
            disabled: w.measuring,
          },
        ]),
    {
      label: paused ? 'Resume' : 'Pause',
      route: 'research/watch',
      body: { ...which, state: paused ? 'watching' : 'paused' },
      done: paused
        ? 'Resumed. It measures at its next time.'
        : 'Paused. It measures nothing until you resume it.',
    },
    {
      label: 'Stop watching',
      route: 'research/watch/remove',
      body: { id: w.id },
      confirm: 'Stop watching and forget its measurements?',
      done: `Stopped watching ${w.name} on ${w.branch}.`,
      danger: true,
    },
  ];
  return (
    <div className="controls watch-controls">
      {host().can('research/watch') && (
        <ScheduleSelect
          value={scheduleChoice(w)}
          other={scheduleWords(w)}
          disabled={busy}
          onChange={(choice) =>
            void change(asBody(choice), `It measures ${scheduleWords(scheduleOf(choice))} now.`)
          }
        />
      )}
      <Actions
        actions={actions}
        onDone={(action) =>
          action.route === 'research/watch/remove'
            ? void (location.hash = href({ page: 'work' }))
            : reload()
        }
      />
    </div>
  );
}
/** A menu choice as a schedule, to say it in words. */
const scheduleOf = (choice: ScheduleChoice): Pick<WatchView, 'everyMs' | 'atMinute'> =>
  'at' in choice
    ? {
        everyMs: null,
        atMinute: Number(choice.at.slice(0, 2)) * 60 + Number(choice.at.slice(3)),
      }
    : { everyMs: choice.every === '1h' ? 3_600_000 : 21_600_000, atMinute: null };

/** The watch in a few figures: its good value, its last one, the margin, how much it measured. */
function Tiles({ w, data }: { w: WatchView; data: WatchesView }) {
  const history = data.history ?? [];
  const margin = watchMargin(w);
  const commits = new Set(history.map((m) => m.commit)).size;
  const tiles = [
    {
      label: 'Good',
      // Good and last read side by side (0.32): a last value never reads as a different good one.
      value: valueText(w, w.goodValue, w.lastValue),
      detail: w.goodCommit ? `at ${shortSha(w.goodCommit)}` : 'not measured yet',
    },
    {
      label: 'Last',
      value: valueText(w, w.lastValue, w.goodValue),
      detail: w.lastAt
        ? `${w.lastCommit ? `at ${shortSha(w.lastCommit)} · ` : ''}${ago(w.lastAt)}`
        : 'not measured yet',
    },
    ...(w.kind === 'optimize' && w.goodValue !== null
      ? [
          {
            label: 'Quiet within',
            value: `±${valueText(w, margin)}`,
            detail:
              (w.threshold ?? 0) > 0
                ? 'your minimum change'
                : `twice the noise (±${readableNumber(w.noiseSd ?? 0)})`,
          },
        ]
      : []),
    {
      label: 'Measured',
      value: String(history.length),
      detail: `${commits} commit${commits === 1 ? '' : 's'}`,
    },
  ];
  return (
    <dl className="stat-tiles">
      {tiles.map((tile) => (
        <div key={tile.label}>
          <dt>{tile.label}</dt>
          <dd>{tile.value}</dd>
          <dd className="detail">{tile.detail}</dd>
        </div>
      ))}
    </dl>
  );
}
/** The Investigate run that looks into it, with its state. */
function Investigation({ id }: { id: string }) {
  const run = useStore((s) => s.tasks.find((t) => t.id === id));
  return (
    <p className="watch-investigation">
      Investigating in{' '}
      <a href={href({ page: 'run', run: id })}>{run ? run.name : 'its Investigate run'}</a>{' '}
      {run && <WordBadge word={runState(run)} />}
    </p>
  );
}
/** A watch that got worse or could not measure: what happened, and what to do about it. */
function Alert({ w, reload }: { w: WatchView; reload: () => void }) {
  const tripped = w.state === 'tripped';
  const at = (tripped ? w.trippedAt : w.lastAt) ?? w.created;
  const body = { id: w.id };
  const actions: Action[] = tripped
    ? [
        ...(w.investigation
          ? []
          : [
              {
                label: 'Investigate it',
                route: 'research/watch/investigate',
                body,
                confirm:
                  'Start a run that finds which commit made it worse? It uses your research model.',
                done: 'Started. It shows under Work.',
              },
            ]),
        {
          label: "It's fine",
          route: 'research/watch/accept',
          body,
          confirm: `Make ${shortSha(w.trippedCommit)} the good commit? The watch compares with it from now on.`,
          done: 'Done. It watches from there.',
        },
      ]
    : [];
  return (
    <section className={`watch-alert ${tripped ? 'bad' : 'warn'}`} aria-label="What happened">
      <h2>{watchHeadline(w)}</h2>
      <p className="muted small">Measured {ago(at)}</p>
      {!tripped && w.lastError && <pre className="watch-error">{errorLines(w.lastError)}</pre>}
      {w.investigation && <Investigation id={w.investigation} />}
      <Actions
        actions={actions}
        onDone={(action) => {
          if (action.route === 'research/watch/investigate') void refreshTasks();
          reload();
        }}
      />
    </section>
  );
}
/** A Build watch has no chart: each commit it measured, whether acceptance passed, and when. */
function BuildList({ w, data }: { w: WatchView; data: WatchesView }) {
  const rows = buildCommits(w, data.history ?? []);
  return (
    <section aria-labelledby="watch-measured">
      <h2 id="watch-measured">Measured commits</h2>
      {rows.length ? (
        <ul className="watch-commits">
          {rows.map((row) => (
            <li key={row.commit ?? ''}>
              <code>{shortSha(row.commit) || '—'}</code>
              <WordBadge word={row.word} />
              <span className="muted small">{ago(row.at)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Nothing was measured yet.</p>
      )}
    </section>
  );
}
/** The commits since the good one, newest first, then the good one; it and the worse one marked. */
function Commits({ w, data }: { w: WatchView; data: WatchesView }) {
  const commits = data.commits ?? [];
  const worse = w.state === 'tripped' ? w.trippedCommit : null;
  return (
    <section aria-labelledby="watch-since">
      <h2 id="watch-since">Commits since the good one</h2>
      {commits.length ? (
        <ul className="watch-commits">
          {commits.map((c) => (
            <li key={c.sha} className={c.sha === worse ? 'worse' : undefined}>
              <code>{shortSha(c.sha)}</code>
              <span className="watch-subject">{c.subject}</span>
              {c.sha === w.goodCommit && <WordBadge word={{ label: 'good', tone: 'good' }} />}
              {c.sha === worse && (
                <WordBadge
                  word={{ label: w.kind === 'build' ? 'fails' : 'got worse', tone: 'bad' }}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">
          {w.goodCommit
            ? 'The repository could not be read for its commits.'
            : 'The first measurement makes the branch head the good commit.'}
        </p>
      )}
      {commits.length === 1 && commits[0]!.sha === w.goodCommit && (
        <p className="muted small">No new commits on {w.branch} since the good one.</p>
      )}
    </section>
  );
}
/**
 * A watch's page: the spec it measures with its state, branch, project, schedule and next time,
 * then its figures, what happened, its values (a chart, or a Build's commits), and recent commits.
 * A watch that is not here (stopped, or on another computer) says so.
 */
export function WatchPage({ id }: { id: string }) {
  const [data, setData] = useState<WatchesView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      void api<WatchesView>('research/watches', { id }).then(
        (d) => {
          setData(d);
          setError('');
        },
        (e: Error) => setError(e.message),
      ),
    [id],
  );
  const w = data?.watches.find((x) => x.id === id);
  const measuring = !!w?.measuring;
  useEffect(() => {
    load();
    const off = onEvent((e) => (e.type === 'research.watch' || e.type === 'reset') && load());
    // A tick ends with no event unless it got worse: read again, often while it measures.
    const timer = setInterval(load, measuring ? 5_000 : 30_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load, measuring]);
  if (!data)
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  if (!w)
    return (
      <section className="watch-page">
        <p className="notice warn">
          This watch is not here: it was stopped, or it is on another computer.{' '}
          <a href={href({ page: 'work' })}>Work</a>
        </p>
      </section>
    );
  const name = w.projectName ?? w.repo.split('/').filter(Boolean).pop();
  const project =
    name && w.project ? (
      <a href={href({ page: 'project-page', scope: w.project })}>{name}</a>
    ) : (
      name
    );
  const line: ReactNode[] = [<code>{w.branch}</code>, project, scheduleWords(w), nextWords(w)];
  const chart = w.kind === 'optimize' ? watchChart(w, data.history ?? []) : null;
  const alert = w.state === 'tripped' || w.state === 'failing';
  return (
    <section className="watch-page">
      <header className="ws-head">
        <div>
          <p className="muted small">
            <a href={href({ page: 'work', kind: 'watches' })}>Watches</a> · {RUN_KIND[w.kind]}
          </p>
          <h1>{w.name}</h1>
          <p className="watch-line">
            <WordBadge word={watchState(w)} />
            <span>
              {line.filter(Boolean).map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && ' · '}
                  {part}
                </Fragment>
              ))}
            </span>
          </p>
        </div>
        <Controls w={w} reload={load} />
      </header>
      <Tiles w={w} data={data} />
      {alert && <Alert w={w} reload={load} />}
      {!alert && w.investigation && <Investigation id={w.investigation} />}
      {w.kind === 'optimize' ? (
        chart ? (
          <Chart spec={chart} />
        ) : (
          <p className="muted small chart-empty">The chart appears after the first measurement.</p>
        )
      ) : (
        <BuildList w={w} data={data} />
      )}
      <Commits w={w} data={data} />
    </section>
  );
}
