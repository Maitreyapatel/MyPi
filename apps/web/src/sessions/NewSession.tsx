// Start a Pi session on this computer, in one of its projects: it runs there, in that folder, and
// keeps going when this page closes.
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { host } from '../host.js';

interface Projects {
  projects: { root: string; name: string; trusted: boolean | null }[];
}
interface Models {
  models: { id: string; name: string }[];
  default: string | null;
}
export function NewSession() {
  const [projects, setProjects] = useState<Projects['projects']>([]);
  const [models, setModels] = useState<Models | null>(null);
  const [cwd, setCwd] = useState('');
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
  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const { session } = await api<{ session: string }>('sessions/new', {
        cwd,
        text,
        ...(model ? { model } : {}),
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
        <a href="#/sessions">Sessions</a>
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
        {project?.trusted === false && (
          <p className="muted small">
            Pi does not load this project's own extensions and settings here. Trust it once in a
            terminal with <code>/trust</code>.
          </p>
        )}
        <label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">{models?.default ? `Default (${models.default})` : 'Default'}</option>
            {(models?.models ?? []).map((m) => (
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
          It works in the project folder itself, like <code>mypi</code> there, and runs commands as
          you.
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
