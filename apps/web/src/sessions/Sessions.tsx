// The coding sessions on this computer, in Pi, Claude Code or Codex (0.23): the ones running now
// (those waiting for you first), then the recent ones. Each opens to its transcript.
import { useEffect, useState } from 'react';
import type { SessionAgent, SessionView } from '@mypi/shared';
import { AGENT_NAME, agentOf } from './agents.js';
import { api } from '../api.js';
import { host } from '../host.js';
import { onEvent } from '../store.js';
import { ago } from '../util.js';

interface List {
  live: SessionView[];
  recent: SessionView[];
  /** Remote use on the computer (0.18: from its own settings; never changed from a page). */
  remote?: { mode: string; typing: boolean } | null;
}
/** What paired browsers may do with this computer's sessions, in one line. */
function RemoteLine({ remote }: { remote: List['remote'] }) {
  if (!remote) return null;
  if (remote.mode === 'off')
    return <p className="muted small">Remote use is off: only this computer sees its sessions.</p>;
  if (remote.mode === 'view' || !remote.typing)
    return (
      <p className="muted small">
        Paired browsers can watch these sessions. To let them type into and start sessions too, run
        this at the computer: <code>mypi remote sessions on</code>
        {remote.mode === 'view' ? ' (after mypi remote on)' : ''}
      </p>
    );
  return (
    <p className="muted small">
      Paired browsers can watch, type into and start sessions here. Stop it at the computer:{' '}
      <code>mypi remote sessions off</code>
    </p>
  );
}
const STATE: Record<string, string> = {
  idle: 'idle',
  thinking: 'thinking',
  tool: 'running',
  waiting: 'needs you',
  compacting: 'summarising',
  failed: 'stopped with an error',
  starting: 'starting',
};
function Row({ s }: { s: SessionView }) {
  return (
    <li className="s-row">
      <a href={`#/sessions/${encodeURIComponent(s.id)}`}>
        <span className="s-row-title">{s.title}</span>
        <span className="muted small">
          {s.project?.name ?? s.cwd ?? ''}
          {' · '}
          {s.live ? (
            <span className={s.waiting || s.state === 'failed' ? 'warn-text' : ''}>
              {STATE[s.state] ?? s.state}
              {s.tool ? `: ${s.tool}` : ''}
            </span>
          ) : (
            ago(s.activity)
          )}
          {' · '}
          {s.via === 'dashboard'
            ? 'from a browser'
            : s.via === 'terminal'
              ? 'terminal'
              : 'elsewhere'}
        </span>
        <span className="badge via s-agent">{AGENT_NAME[agentOf(s)]}</span>
      </a>
    </li>
  );
}
/** All sessions, or one agent's: shown once there is more than one agent here. */
function AgentFilter({
  agents,
  value,
  onChange,
}: {
  agents: SessionAgent[];
  value: SessionAgent | null;
  onChange: (agent: SessionAgent | null) => void;
}) {
  if (agents.length < 2) return null;
  return (
    <div className="tabs s-filter" role="tablist" aria-label="Agent">
      {[null, ...agents].map((agent) => (
        <button
          key={agent ?? 'all'}
          role="tab"
          aria-selected={value === agent}
          onClick={() => onChange(agent)}
        >
          {agent ? AGENT_NAME[agent] : 'All'}
        </button>
      ))}
    </div>
  );
}
/** Live sessions, kept up to date (used by Home too). */
export function useSessions() {
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    // A computer from before 0.18 has no sessions to show.
    if (!host().can('sessions/list')) return;
    const load = () =>
      api<List>('sessions/list').then(
        (l) => {
          setList(l);
          setError('');
        },
        (e: Error) => setError(e.message),
      );
    void load();
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!e.type.startsWith('sessions.')) return;
      clearTimeout(soon);
      soon = setTimeout(() => void load(), 400);
    });
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      off();
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, []);
  return { list, error };
}
export function SessionsPage() {
  const { list, error } = useSessions();
  const [only, setOnly] = useState<SessionAgent | null>(null);
  if (!host().can('sessions/list'))
    return (
      <section>
        <h1>Sessions</h1>
        <p className="muted">
          Update MyPi on {host().computer ?? 'this computer'} to see its sessions here:{' '}
          <code>mypi upgrade</code>
        </p>
      </section>
    );
  return (
    <section className="sessions">
      <div className="row spread">
        <h1>Sessions</h1>
        {host().can('sessions/new') && (
          <a className="button primary" href="#/sessions/new">
            New session
          </a>
        )}
      </div>
      {error && <p className="notice error">{error}</p>}
      {!list ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <AgentFilter
            agents={(['pi', 'claude-code', 'codex'] as const).filter((a) =>
              [...list.live, ...list.recent].some((s) => agentOf(s) === a),
            )}
            value={only}
            onChange={setOnly}
          />
          <h2>Running</h2>
          {list.live.filter((s) => !only || agentOf(s) === only).length ? (
            <ul className="s-list">
              {list.live
                .filter((s) => !only || agentOf(s) === only)
                .map((s) => (
                  <Row key={s.id} s={s} />
                ))}
            </ul>
          ) : (
            <p className="muted">
              Nothing runs now. Start <code>mypi</code> in a project folder
              {host().can('sessions/new') ? ', or start a session here' : ''}.
            </p>
          )}
          <h2>Recent</h2>
          {list.recent.filter((s) => !only || agentOf(s) === only).length ? (
            <ul className="s-list">
              {list.recent
                .filter((s) => !only || agentOf(s) === only)
                .map((s) => (
                  <Row key={s.id} s={s} />
                ))}
            </ul>
          ) : (
            <p className="muted">No sessions yet.</p>
          )}
          <RemoteLine remote={list.remote} />
        </>
      )}
    </section>
  );
}
