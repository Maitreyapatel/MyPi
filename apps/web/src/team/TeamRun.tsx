import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Markdown } from '../markdown.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { ago } from '../util.js';
import { runState, startToBest } from '../words.js';

interface Run {
  uid: string;
  by: string;
  mine: boolean;
  name: string;
  goal: string;
  state: string;
  metric: string | null;
  baseline: number | null;
  best: number | null;
  verdict: string | null;
  branch: string | null;
  kept?: string[];
  playbook?: { section: string; text: string }[];
  findings?: string[];
  report?: string;
  finished?: number;
}
interface Comment {
  uid: string;
  by: string;
  mine: boolean;
  at: number;
  text: string;
}
/** One run's result a teammate (or you) shared, with comments. The board leads to it. */
export function TeamRun({ uid }: { uid: string }) {
  const [data, setData] = useState<{ run: Run; comments: Comment[] } | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const load = useCallback(
    () =>
      void api<{ run: Run; comments: Comment[] }>('team/run', { uid }).then(setData, (e: Error) =>
        setNote(e.message),
      ),
    [uid],
  );
  useEffect(() => {
    load();
    return onEvent((e) => e.type === 'team.changed' && load());
  }, [load]);
  if (!data)
    return note ? (
      <p className="notice warn">
        {note} <a href={href({ page: 'board', show: 'results' })}>Team runs</a>
      </p>
    ) : (
      <p className="muted">Loading…</p>
    );
  const { run, comments } = data;
  const send = async () => {
    await api('team/comment', { on: `run:${run.uid}`, text });
    setText('');
    load();
  };
  const section = (name: string, title: string) => {
    const items = (run.playbook ?? []).filter((p) => p.section === name);
    return items.length ? (
      <>
        <h3>{title}</h3>
        <ul>
          {items.map((p, i) => (
            <li key={i}>{p.text}</li>
          ))}
        </ul>
      </>
    ) : null;
  };
  return (
    <section className="team team-run">
      <p className="muted small">
        <a href={href({ page: 'board', show: 'results' })}>Team runs</a> · shared result
      </p>
      <h1>{run.name}</h1>
      <p className="muted small">
        {run.by === 'You' || run.mine ? 'Your run' : `${run.by}'s run`} · {runState(run).label}
        {run.finished ? ` · ${ago(run.finished)}` : ''}
        {run.branch ? ` · branch ${run.branch}` : ''}
      </p>
      <p>{run.goal}</p>
      {run.metric && (
        <p className="card">
          <strong>
            {run.metric}: {startToBest(run.baseline, run.best)}
          </strong>
          {run.verdict ? ` · ${run.verdict}` : ''}
        </p>
      )}
      {run.kept?.length ? (
        <>
          <h3>Kept changes</h3>
          <ul>
            {run.kept.map((k, i) => (
              <li key={i}>{k}</li>
            ))}
          </ul>
        </>
      ) : null}
      {section('worked', 'What worked')}
      {section('failed', "What didn't work")}
      {section('avoid', 'Avoid')}
      {run.findings?.length ? (
        <>
          <h3>Findings</h3>
          <ul>
            {run.findings.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </>
      ) : null}
      <h2>Comments</h2>
      <ul className="cards">
        {comments.map((c) => (
          <li key={c.uid} className="card">
            <span className="small muted">
              {c.by} · {ago(c.at)}
            </span>
            <p>{c.text}</p>
            {run.mine && !c.mine && (
              <div className="row actions">
                <button
                  onClick={() =>
                    void api('team/direction', { uid: c.uid }).then(
                      () => setNote('Sent to the run as a direction.'),
                      (e: Error) => setNote(e.message),
                    )
                  }
                >
                  Use as direction
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="row">
        <textarea
          className="grow"
          rows={2}
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask or suggest something about this run"
          aria-label="Comment"
        />
        <button className="primary" disabled={!text.trim()} onClick={() => void send()}>
          Comment
        </button>
      </div>
      {note && <p className="muted small">{note}</p>}
      {run.report ? (
        <details>
          <summary>Report</summary>
          <Markdown text={run.report} />
        </details>
      ) : null}
    </section>
  );
}
