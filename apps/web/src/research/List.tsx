import { useEffect, useState } from 'react';
import type { ChatView, TaskView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { useStore } from '../store.js';
import { ago, fmt, pct } from '../util.js';
import { runState, WordBadge } from '../words.js';

export const ACTIVE = ['created', 'preparing', 'baseline', 'running', 'finishing'];
export const live = (t: TaskView) => ACTIVE.includes(t.state);
const progress = (t: TaskView) =>
  t.maxExperiments ? Math.min(100, (t.experiments / t.maxExperiments) * 100) : 0;
function Progress({ task }: { task: TaskView }) {
  return (
    <span className="progress" aria-hidden>
      <span style={{ width: `${progress(task)}%` }} />
    </span>
  );
}
/** Setups still being talked through with an agent: continue in the rail, or archive. */
function BeingSetUp() {
  const [chats, setChats] = useState<ChatView[]>([]);
  const load = () =>
    api<{ chats: ChatView[] }>('chat/list', { scope: 'setup' }).then(
      (r) => setChats(r.chats),
      () => {},
    );
  useEffect(() => void load(), []);
  if (!chats.length) return null;
  return (
    <>
      <h2 className="sec-head">Being set up</h2>
      <ul className="plain">
        {chats.map((c) => (
          <li key={c.id} className="row spread">
            <span>
              {c.title}{' '}
              <span className="muted small">
                · {c.ref?.split('/').pop()} · {ago(c.updated)}
              </span>
            </span>
            <span className="row">
              <a className="button small" href={href({ page: 'setup', chat: c.id })}>
                Continue
              </a>
              <button
                className="small"
                onClick={() => void api('chat/archive', { chat: c.id }).then(load)}
              >
                Archive
              </button>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
/** The research landing page: setups in progress, then every run with its headline. */
export function ResearchHome() {
  const tasks = useStore((s) => s.tasks);
  const questions = useStore((s) => s.inbox.length);
  if (!tasks.length)
    return (
      <div className="empty">
        <h1>No research yet</h1>
        <p>
          Give MyPi a goal and a number to improve. A team of agents tries changes in private
          worktrees and keeps what helps.
        </p>
        <p>
          <a className="button primary" href="#/research/new">
            Start a research run
          </a>
        </p>
        <p className="muted small">
          Or, in a repo: <code>mypi research setup "make the tests faster"</code>
        </p>
        <BeingSetUp />
      </div>
    );
  return (
    <section>
      <div className="row spread">
        <h1>Research</h1>
        <span className="row">
          {questions > 0 && (
            <a className="button" href="#/research/inbox">
              {questions} waiting for you
            </a>
          )}
          <a className="button primary" href="#/research/new">
            New research
          </a>
        </span>
      </div>
      <BeingSetUp />
      <ul className="cards">
        {tasks.map((t) => (
          <li key={t.id}>
            <a className="card run-card" href={`#/research/${t.id}`}>
              <span className="row spread">
                <strong>{t.name}</strong>
                <WordBadge word={runState(t)} />
              </span>
              {t.goal && <span className="muted small clamp">{t.goal}</span>}
              {t.state === 'failed' && t.error && (
                <span className="notice error small clamp">{t.error}</span>
              )}
              {t.focus && live(t) && <span className="small">{t.focus.headline}</span>}
              {t.kind !== 'explore' ? (
                <>
                  <Progress task={t} />
                  <span className="small muted">
                    {t.experiments}/{t.maxExperiments} experiments · {t.kept} kept
                    {t.agentsBusy ? ` · ${t.agentsBusy} agents working` : ''} · {t.metricName}{' '}
                    {fmt(t.baseline)} → {fmt(t.best)} {pct(t.baseline, t.best)}
                    {t.openQuestions ? ` · ${t.openQuestions} waiting for you` : ''}
                  </span>
                </>
              ) : (
                <span className="small muted">
                  Investigation · {t.experiments}
                  {t.maxExperiments ? ` of ${t.maxExperiments}` : ''} done
                  {t.agentsBusy ? ` · ${t.agentsBusy} agents working` : ''} · {ago(t.created)}
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
