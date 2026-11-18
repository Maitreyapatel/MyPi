import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { host } from '../host.js';
import { AtComputer } from '../ui/AtComputer.js';
import { ago } from '../util.js';

export interface Host {
  id: string;
  target: string;
  dir: string;
  gpus: string;
  probe?: { ok: boolean; text: string; at: number };
}
interface NotifySettings {
  notifyDesktop?: boolean;
  ntfyServer?: string;
  ntfyTopic?: string;
  ntfyDetails?: boolean;
  notifyKept?: boolean;
  questionMinutes?: number;
  researchMaxAgents?: number;
}
/** Machines where research commands can run over ssh. */
export function Machines() {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [form, setForm] = useState({ id: '', target: '', dir: '', gpus: '' });
  const [message, setMessage] = useState('');
  const load = () =>
    api<{ hosts: Host[] }>('research/hosts/list').then(
      (r) => setHosts(r.hosts),
      () => {},
    );
  useEffect(() => void load(), []);
  const test = async (id: string) => {
    setMessage(`Testing ${id}…`);
    const probe = await api<{ ok: boolean; text: string }>('research/hosts/test', { id }).catch(
      (e: Error) => ({
        ok: false,
        text: e.message,
      }),
    );
    setMessage(probe.ok ? `${id} is ready.` : `${id} is not ready.`);
    void load();
  };
  const add = async () => {
    try {
      await api('research/hosts/add', form);
      await test(form.id);
      setForm({ id: '', target: '', dir: '', gpus: '' });
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  return (
    <>
      <h2>Machines</h2>
      <p className="muted small">
        Runs can send their commands (setup, metric, the agents' shell) to another machine over ssh.
        The agents and their edits stay here. Remote commands run in a clean environment, not in a
        sandbox.
      </p>
      {hosts.map((h) => (
        <div key={h.id} className="setting">
          <span>
            <strong>
              {h.id} {h.probe ? (h.probe.ok ? '✓' : '✗') : ''}
            </strong>
            <span className="muted small">
              {h.target} · {h.dir}
              {h.gpus ? ` · GPUs ${h.gpus}` : ''}
              {h.probe ? ` · tested ${ago(h.probe.at)}` : ' · not tested'}
            </span>
            {h.probe && !h.probe.ok && <pre className="small">{h.probe.text}</pre>}
          </span>
          {host().can('research/hosts/remove') && (
            <span className="row">
              <button onClick={() => void test(h.id)}>Test</button>
              <button
                className="danger"
                onClick={() => void api('research/hosts/remove', { id: h.id }).then(() => load())}
              >
                Remove
              </button>
            </span>
          )}
        </div>
      ))}
      {!host().can('research/hosts/add') && (
        <p className="notice small">
          Machines are added and tested at {host().computer ?? 'the computer'}:{' '}
          <code>mypi research hosts add</code>.
        </p>
      )}
      <form
        className="row"
        hidden={!host().can('research/hosts/add')}
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          type="text"
          placeholder="name, e.g. gpu1"
          value={form.id}
          onChange={(e) => setForm({ ...form, id: e.target.value })}
        />
        <input
          type="text"
          placeholder="ssh alias or user@host"
          value={form.target}
          onChange={(e) => setForm({ ...form, target: e.target.value })}
        />
        <input
          type="text"
          placeholder="remote folder (~/.mypi-work)"
          value={form.dir}
          onChange={(e) => setForm({ ...form, dir: e.target.value })}
        />
        <input
          type="text"
          placeholder="GPUs, e.g. 0,1"
          value={form.gpus}
          onChange={(e) => setForm({ ...form, gpus: e.target.value })}
        />
        <button className="primary" disabled={!form.id || !form.target}>
          Add machine
        </button>
      </form>
      {message && <p className="notice small">{message}</p>}
    </>
  );
}
/** Research behaviour and how alerts reach you. */
export function ResearchSettings() {
  const [s, setS] = useState<NotifySettings | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    api<NotifySettings>('memory/settings', {}).then(setS, () => {});
  }, []);
  if (!s) return null;
  const save = async (patch: NotifySettings) =>
    setS(await api<NotifySettings>('memory/settings', { patch }));
  const test = async () => {
    try {
      const result = await api<{ sent: string[] }>('notify/test');
      setMessage(
        result.sent.length
          ? `Sent to: ${result.sent.join(', ')}.`
          : 'Nothing is set up to receive it.',
      );
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  return (
    <>
      <label className="setting">
        <span>
          <strong>Decide unanswered questions after (minutes)</strong>
          <span className="muted small">
            In Auto mode, the lead or the agent's default decides after this.
          </span>
        </span>
        <input
          type="number"
          min={1}
          max={1440}
          value={s.questionMinutes ?? 30}
          onChange={(e) => void save({ questionMinutes: Number(e.target.value) })}
        />
      </label>
      <label className="setting">
        <span>
          <strong>Most agents per run</strong>
          <span className="muted small">
            MyPi also lowers this on its own when the model provider asks it to slow down.
          </span>
        </span>
        <input
          type="number"
          min={1}
          max={16}
          value={s.researchMaxAgents ?? 6}
          onChange={(e) => void save({ researchMaxAgents: Number(e.target.value) })}
        />
      </label>
      <h2>Notifications</h2>
      {!host().canSet('ntfyTopic') && <AtComputer what="Where alerts go" />}
      <label className="setting">
        <input
          type="checkbox"
          checked={s.notifyDesktop ?? true}
          disabled={!host().canSet('notifyDesktop')}
          onChange={(e) => void save({ notifyDesktop: e.target.checked })}
        />
        <span>
          <strong>Desktop notifications</strong>
          <span className="muted small">
            Questions, finished and failed runs (notify-send on Linux, osascript on macOS).
          </span>
        </span>
      </label>
      <label className="setting">
        <input
          type="checkbox"
          checked={s.notifyKept ?? false}
          onChange={(e) => void save({ notifyKept: e.target.checked })}
        />
        <span>
          <strong>Also when a change is kept</strong>
          <span className="muted small">Off by default; runs can keep many changes.</span>
        </span>
      </label>
      <label className="setting">
        <span>
          <strong>Phone (ntfy topic)</strong>
          <span className="muted small">
            Install the ntfy app and subscribe to a long, private topic name. Leave empty to turn
            off.
          </span>
        </span>
        <input
          type="text"
          placeholder="topic"
          defaultValue={s.ntfyTopic ?? ''}
          disabled={!host().canSet('ntfyTopic')}
          onBlur={(e) => void save({ ntfyTopic: e.target.value.trim() })}
        />
      </label>
      <label className="setting">
        <span>
          <strong>ntfy server</strong>
          <span className="muted small">Empty uses https://ntfy.sh, a public service.</span>
        </span>
        <input
          type="text"
          placeholder="https://ntfy.sh"
          defaultValue={s.ntfyServer ?? ''}
          disabled={!host().canSet('ntfyServer')}
          onBlur={(e) => void save({ ntfyServer: e.target.value.trim() })}
        />
      </label>
      <label className="setting">
        <input
          type="checkbox"
          checked={s.ntfyDetails ?? false}
          disabled={!host().canSet('ntfyDetails')}
          onChange={(e) => void save({ ntfyDetails: e.target.checked })}
        />
        <span>
          <strong>Include question text in phone pushes</strong>
          <span className="muted small">
            Off by default, because the text passes through the ntfy server.
          </span>
        </span>
      </label>
      {host().can('notify/test') && (
        <div className="row">
          <button onClick={() => void test()}>Send a test</button>
          {message && <span className="muted small">{message}</span>}
        </div>
      )}
      <Machines />
    </>
  );
}
