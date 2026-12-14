import { useCallback, useEffect, useState } from 'react';
import type { GetStarted, HomeRun, HomeView } from '@mypi/shared';
import { api } from './api.js';
import { host, remember } from './host.js';
import { onEvent } from './store.js';
import { cloudFix, cloudLine, type CloudStatus } from './sync.js';
import { CopyButton, CopyLine } from './ui/Copy.js';
import { toast } from './ui/Toast.js';
import { useSessions } from './sessions/Sessions.js';
import { ago, fmt, pct } from './util.js';
import { runState, sessionState, WordBadge } from './words.js';

const lastVisit = () => Number(remember.get<number>('lastHome')) || Date.now() - 86_400_000;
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
function RunCard({ run }: { run: HomeRun }) {
  return (
    <a className="card run-card" href={`#/research/${run.id}`}>
      <div className="row spread">
        <strong>{run.name}</strong>
        <WordBadge word={runState(run)} />
      </div>
      {run.kind === 'optimize' ? (
        <p className="metric-line">
          {run.metricName ?? 'metric'} {fmt(run.baseline)} → <strong>{fmt(run.best)}</strong>{' '}
          <span className="muted">{pct(run.baseline, run.best)}</span>
          {run.verdict && (
            <span className={`badge verdict ${run.verdict.replace(' ', '-')}`}>{run.verdict}</span>
          )}
        </p>
      ) : (
        <p className="metric-line">{run.kept} results</p>
      )}
      <Spark values={run.spark} />
      <p className="small muted">
        {run.experiments}/{run.maxExperiments ?? '?'} experiments · {run.kept} kept
        {run.openQuestions ? ` · ${run.openQuestions} waiting for you` : ''}
      </p>
      {run.focus && <p className="small clamp">{run.focus}</p>}
    </a>
  );
}
/** Text with `code` spans. */
const withCode = (text: string) =>
  text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
/** Get started: the six first steps with commands to copy, ticked off as MyPi sees them done. */
function Checklist({ start, onHide }: { start: GetStarted; onHide: () => void }) {
  const done = start.steps.filter((s) => s.done).length;
  const more = (start.more ?? []).filter((m) => !m.done);
  return (
    <section className="card get-started" aria-label="Get started">
      <div className="row spread">
        <h2>Get started</h2>
        <span className="small muted">
          {done} of {start.steps.length} done ·{' '}
          <button className="link small" onClick={onHide}>
            Hide
          </button>
        </span>
      </div>
      <ol>
        {start.steps.map((s, n) => (
          <li key={s.id} className={s.done ? 'done' : ''}>
            <span className="step-mark" aria-hidden="true">
              {s.done ? '✓' : n + 1}
            </span>
            <div className="step-body">
              <strong>{s.label}</strong>
              {s.done && <span className="sr-only"> (done)</span>}
              {!s.done &&
                (s.commands ? (
                  <>
                    <p className="small muted">
                      {withCode(s.how)} {s.href && <a href={s.href}>Open</a>}
                    </p>
                    {s.commands.map((c) => (
                      <CopyLine key={c.command} command={c.command} where={c.where} />
                    ))}
                  </>
                ) : (
                  // A daemon from before 0.17.4 says how in words only.
                  <span className="small">
                    {' '}
                    · {withCode(s.how)} {s.href && <a href={s.href}>Open</a>}
                  </span>
                ))}
            </div>
          </li>
        ))}
      </ol>
      {more.length > 0 && (
        <p className="small muted get-more">
          Later:{' '}
          {more.map((m, k) => (
            <span key={m.id}>
              {k > 0 && ' · '}
              {m.label}
              {m.command && (
                <>
                  {' '}
                  <code>{m.command}</code> <CopyButton text={m.command} />
                </>
              )}
              {m.href && (
                <>
                  {' '}
                  <a href={m.href}>Open</a>
                </>
              )}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
/** The Pi sessions running now (those waiting for you first), when there are any. */
function SessionsNow() {
  const { list } = useSessions();
  if (!list?.live.length) return null;
  return (
    <section>
      <h2>
        Sessions{' '}
        <a className="small" href="#/sessions">
          all
        </a>
      </h2>
      <ul className="plain">
        {list.live.slice(0, 5).map((s) => {
          const state = sessionState(s);
          return (
            <li key={s.id}>
              <a href={`#/sessions/${encodeURIComponent(s.id)}`}>{s.title}</a>{' '}
              <span className={state.label === 'needs you' ? 'warn-text small' : 'muted small'}>
                {s.project?.name ? `${s.project.name} · ` : ''}
                {state.label}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
/** Home: what changed since you were last here, and a quick way to ask. */
/** The weekly team digest, and a pointer to the starter pack for new members. */
function TeamDigest() {
  const [digest, setDigest] = useState<{ text: string | null; newMember: boolean } | null>(null);
  useEffect(() => void api<typeof digest>('team/digest').then(setDigest, () => {}), []);
  if (!digest?.text) return null;
  return (
    <div className="summary card">
      <p>{digest.text}</p>
      <p className="muted small">
        {digest.newMember ? 'New here? Open Team → Start here for what your team agreed on. ' : ''}
        <a href="#/team">Team</a>
      </p>
    </div>
  );
}
/** What syncs (0.20), read again when the sync changes something. */
function useCloud() {
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const load = useCallback(
    () => void api<CloudStatus>('cloud/status').then(setCloud, () => {}),
    [],
  );
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'team.changed') return;
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load]);
  return { cloud, setCloud, load };
}
/** The one-time "MyPi now syncs…" card, and one card per folder that asks before it links. */
function CloudCards({
  cloud,
  onDismiss,
  onAnswered,
}: {
  cloud: CloudStatus;
  onDismiss: () => void;
  onAnswered: () => void;
}) {
  const answer = async (folder: string, yes: boolean) => {
    try {
      const r = await api<{ name: string; linked: boolean }>(
        'cloud/link',
        yes ? { cwd: folder } : { cwd: folder, answer: 'no' },
      );
      toast(r.linked ? `Linked: this folder is ${r.name} now.` : `Kept apart from ${r.name}.`);
    } catch (error) {
      toast((error as Error).message);
    }
    onAnswered();
  };
  return (
    <>
      {cloud.notice && (
        <section className="card cloud-card" aria-label="What syncs now">
          <p>{cloud.notice}</p>
          <div className="actions">
            <button onClick={onDismiss}>Dismiss</button>
            <a className="small" href="#/settings">
              Choose what syncs
            </a>
          </div>
        </section>
      )}
      {(cloud.links ?? []).map((q) => (
        <section key={q.folder} className="card cloud-card" aria-label={`Link ${q.folder}`}>
          <p>
            Is <code>{q.folder}</code> the same as <strong>{q.name}</strong> from your other
            computer?
          </p>
          <p className="small muted">
            Yes brings its notes here. No keeps them apart, and MyPi does not ask again.
          </p>
          {host().can('cloud/link') ? (
            <div className="actions">
              <button className="primary" onClick={() => void answer(q.folder, true)}>
                Yes, the same
              </button>
              <button onClick={() => void answer(q.folder, false)}>No, keep apart</button>
            </div>
          ) : (
            <p className="small">
              Answer at the computer: <code>mypi cloud link</code> in that folder.
            </p>
          )}
        </section>
      ))}
    </>
  );
}
/** The cloud line, the command that fixes it, and the projects that do not sync. */
function CloudLine({ cloud }: { cloud: CloudStatus }) {
  const fix = cloudFix(cloud);
  const cant = cloud.cantSync ?? [];
  const list = (
    <ul className="plain small">
      {cant.map((p) => (
        <li key={p.id}>
          <strong>{p.name}</strong>: {p.why}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="cloud-line">
      <p>
        {cloudLine(cloud)} <a href="#/settings">Choose what syncs</a>
      </p>
      {fix && <CopyLine command={fix} />}
      {cant.length > 0 &&
        (cant.length > 4 ? (
          <details>
            <summary className="small">Not syncing: {cant.length} projects</summary>
            {list}
          </details>
        ) : (
          <>
            <p className="small muted">Not syncing:</p>
            {list}
          </>
        ))}
    </div>
  );
}
export function HomePage() {
  const [view, setView] = useState<HomeView | null>(null);
  const { cloud, setCloud, load: loadCloud } = useCloud();
  const [since] = useState(lastVisit);
  const [ask, setAsk] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const load = () =>
      api<HomeView>('home', { since }).then(setView, (e: Error) => setError(e.message));
    void load();
    const off = onEvent((e) => {
      if (e.type === 'research.done' || e.type === 'research.kept' || e.type === 'mypi.summary')
        void load();
    });
    return () => {
      off();
      try {
        remember.set('lastHome', Date.now());
      } catch {
        /* private window */
      }
    };
  }, [since]);
  if (!view)
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  const m = view.memory;
  // Inside MyPi Cloud the bar above has Ask MyPi, and the cloud's Home has the team's news.
  const embedded = !!host().embedded;
  return (
    <section className="home">
      {view.start && !view.start.dismissed && view.start.steps.some((s) => !s.done) && (
        <Checklist
          start={view.start}
          onHide={() =>
            void api('memory/settings', { patch: { getStarted: false } }).then(() =>
              setView({ ...view, start: { ...view.start!, dismissed: true } }),
            )
          }
        />
      )}
      {cloud && (
        <CloudCards
          cloud={cloud}
          onAnswered={loadCloud}
          // Marked shown once dismissed here: the next session start then says nothing.
          onDismiss={() =>
            void api<CloudStatus>('cloud/status', { mark: true }).then(
              (s) => setCloud({ ...s, notice: null }),
              (e: Error) => toast(e.message),
            )
          }
        />
      )}
      {view.questions.length > 0 && (
        <section>
          <h2>
            Waiting for you{' '}
            <a className="small" href="#/research/inbox">
              open the inbox
            </a>
          </h2>
          <ul className="plain">
            {view.questions.map((q) => (
              <li key={q.id}>
                <strong>{q.name}:</strong> {q.text}
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* In MyPi Cloud the team's news is on the cloud's own Home. */}
      {!embedded && <TeamDigest />}
      <h1>Since you were away</h1>
      <p className="muted small">
        Changes after{' '}
        {new Date(view.since).toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}
      </p>
      <div className="summary card">
        {view.summary ? (
          <>
            <p>{view.summary.text}</p>
            <p className="muted small">Morning summary · {ago(view.summary.at)}</p>
          </>
        ) : (
          <p className="muted">The morning summary appears here each day.</p>
        )}
        <button
          className="link small"
          onClick={() =>
            void api<HomeView['summary']>('home/summary').then((s) =>
              setView({ ...view, summary: s }),
            )
          }
        >
          Write it now
        </button>
      </div>
      {!embedded && (
        <form
          className="quick-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ask.trim()) return;
            dispatchEvent(new CustomEvent('mypi:ask', { detail: ask.trim() }));
            setAsk('');
          }}
        >
          <input
            type="text"
            value={ask}
            placeholder="Ask MyPi about your notes or research…"
            onChange={(e) => setAsk(e.target.value)}
          />
          <button className="primary" disabled={!ask.trim()}>
            Ask
          </button>
        </form>
      )}
      <SessionsNow />
      <h2>Research</h2>
      {view.runs.length ? (
        <div className="run-cards">
          {view.runs.map((r) => (
            <RunCard key={r.id} run={r} />
          ))}
        </div>
      ) : (
        <p className="muted">
          No recent runs. <a href="#/research/new">Start one</a>.
        </p>
      )}
      {view.findings.length > 0 && (
        <section>
          <h2>New findings</h2>
          <ul className="plain">
            {view.findings.map((f, i) => (
              <li key={i}>
                <a href={`#/research/${f.task}`}>{f.name}</a>: {f.text}
              </li>
            ))}
          </ul>
        </section>
      )}
      <h2>Memory</h2>
      <p>
        {m.added || m.changed || m.forgot
          ? `${m.added} new notes, ${m.changed} changed, ${m.forgot} forgotten.`
          : 'No changes to your notes.'}
        {m.topics ? ` Topics refreshed in ${m.topics} project${m.topics === 1 ? '' : 's'}.` : ''}{' '}
        <a href="#/memories">Open your memories</a>
      </p>
      {cloud && <CloudLine cloud={cloud} />}
    </section>
  );
}
