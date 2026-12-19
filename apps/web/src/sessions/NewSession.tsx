// Start a session on this computer, in one of its projects: Pi, or Claude Code or Codex (0.23). It
// runs there, in that folder, and keeps going when this page closes.
import { useEffect, useState } from 'react';
import type { SessionAgent, SessionAgentChoice } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { AGENT_NAME } from './agents.js';

interface Projects {
  projects: { root: string; name: string; trusted: boolean | null }[];
}
interface Models {
  models: { id: string; name: string }[];
  default: string | null;
  /** Each agent with whether it can run here (0.23; absent: a computer with Pi only). */
  agents?: SessionAgentChoice[];
}
export function NewSession() {
  const [projects, setProjects] = useState<Projects['projects']>([]);
  const [models, setModels] = useState<Models | null>(null);
  const [cwd, setCwd] = useState('');
  const [agent, setAgent] = useState<SessionAgent>('pi');
  const [model, setModel] = useState('');
  const [text, setText] = useState('');
  const [approvals, setApprovals] = useState(false);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api<Projects>('sessions/projects').then(
      (p) => {
        setProjects(p.projects);
        if (p.projects[0]) setCwd(p.projects[0].root);
      },
      (e: Error) => setError(e.message),
    );
    void api<Models>('sessions/models').then(
      (m) => setModels(m),
      () => {},
    );
  }, []);
  if (!host().can('sessions/new'))
    return (
      <section>
        <h1>New session</h1>
        <p className="muted">
          Starting sessions from here is off on this computer. Turn it on there:{' '}
          <code>mypi remote sessions on</code>
        </p>
      </section>
    );
  const project = projects.find((p) => p.root === cwd);
  const agents = models?.agents ?? [];
  const chosen = agents.find((a) => a.agent === agent);
  // A computer from before 0.23 lists Pi's models only.
  const choices = chosen?.models ?? (agent === 'pi' ? (models?.models ?? []) : []);
  const fallback = chosen ? chosen.default : (models?.default ?? null);
  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const { session } = await api<{ session: string }>('sessions/new', {
        cwd,
        text,
        ...(model ? { model } : agent !== 'pi' ? { model: agent } : {}),
        approvals,
        notify,
      });
      location.hash = `#/sessions/${encodeURIComponent(session)}`;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="new-session">
      <p className="muted small">
        <a href="#/work?kind=sessions">Sessions</a>
      </p>
      <h1>New session</h1>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <label>
          Project
          <select value={cwd} onChange={(e) => setCwd(e.target.value)}>
            {projects.map((p) => (
              <option key={p.root} value={p.root}>
                {p.name} ({p.root})
              </option>
            ))}
          </select>
        </label>
        {agents.length > 1 && (
          <fieldset className="s-agents">
            <legend>Agent</legend>
            {agents.map((a) => (
              <label key={a.agent} className={a.ready ? '' : 'muted'}>
                <input
                  type="radio"
                  name="agent"
                  value={a.agent}
                  checked={agent === a.agent}
                  disabled={!a.ready}
                  onChange={() => {
                    setAgent(a.agent);
                    setModel('');
                  }}
                />{' '}
                {AGENT_NAME[a.agent]}
                {a.version ? <span className="muted small"> {a.version}</span> : null}
                {!a.ready && a.why ? <span className="muted small"> · {a.why}</span> : null}
              </label>
            ))}
          </fieldset>
        )}
        {agent === 'pi' && project?.trusted === false && (
          <p className="muted small">
            Pi does not load this project's own extensions and settings here. Trust it once in a
            terminal with <code>/trust</code>.
          </p>
        )}
        <label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">{fallback ? `Default (${fallback})` : 'Default'}</option>
            {choices
              .filter((m) => m.id !== fallback)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.id})
                </option>
              ))}
          </select>
        </label>
        <label>
          First message
          <textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="What should it work on?"
          />
        </label>
        <label className="small">
          <input
            type="checkbox"
            checked={approvals}
            onChange={(e) => setApprovals(e.target.checked)}
          />{' '}
          Ask before commands and file changes
        </label>
        <label className="small">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />{' '}
          Notify me when it finishes or needs me
        </label>
        <p className="muted small">
          {agent === 'pi' ? (
            <>
              It works in the project folder itself, like <code>mypi</code> there, and runs commands
              as you.
            </>
          ) : (
            <>
              It runs {AGENT_NAME[agent]} in the project folder, with your own settings and sign-in,
              and runs commands as you.
            </>
          )}
        </p>
        {error && <p className="error-text">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !cwd}>
            Start
          </button>
        </div>
      </form>
    </section>
  );
}
