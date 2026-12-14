import { useEffect, useRef, useState } from 'react';
import type { Autonomy, TaskView } from '@mypi/shared';
import { api, ApiError } from '../api.js';
import { href } from '../routes.js';
import { host as host_ } from '../host.js';
import { refreshTasks } from '../store.js';

interface Repo {
  root: string;
  name: string;
  specs: string[];
}
interface SpecFile {
  name: string;
  goal: string;
  text: string;
  error: string | null;
  agents: number;
}
interface Parsed {
  ok: boolean;
  error: string | null;
  summary: {
    review: { severity: string; text: string }[];
    kind: 'optimize' | 'explore' | 'build';
    goal: string;
    metric: { command: string; direction: string; name: string };
    scope: { editable: string[]; readOnly: string[] };
    budget: { experiments: number; hours: number; agents: number };
  } | null;
}
type Kind = 'optimize' | 'build' | 'explore';
/**
 * The kinds of run, as Today's start box names them: the heading of the step that says what, and
 * the name a new spec of that kind starts with.
 */
const KINDS: [Kind, string, string, string][] = [
  ['optimize', 'Improve a number', 'What to improve', 'improve'],
  ['build', 'Build to a check', 'What to build', 'build'],
  ['explore', 'Investigate a question', 'What to find out', 'question'],
];
const named = (kind: Kind) => KINDS.find(([id]) => id === kind)![3];
const MODES: [Autonomy, string, string][] = [
  ['ask', 'Ask', 'Agents wait for you before risky steps.'],
  ['auto', 'Auto', 'Agents keep going; unanswered questions are decided after a deadline.'],
  ['full', 'Full auto', 'Never waits for you.'],
];
/** Talk it through: an agent looks at the repo with you in the rail and ends with a Start card. */
function TalkItThrough({ repo, chat }: { repo: string; chat: string | null }) {
  const [goal, setGoal] = useState('');
  const [error, setError] = useState('');
  if (chat)
    return (
      <p className="notice">
        The setup agent is talking with you in the panel on the right. When it proposes a spec,
        press Start there.
      </p>
    );
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (!goal.trim()) return;
        setError('');
        api<{ chat: { id: string } }>('chat/new', { scope: 'setup', repo })
          .then(async ({ chat: created }) => {
            await api('chat/send', { chat: created.id, text: goal });
            location.hash = href({ page: 'setup', chat: created.id });
          })
          .catch((err: Error) => setError(err.message));
      }}
    >
      <input
        type="text"
        className="grow"
        placeholder="Your goal in a sentence, e.g. “make the test suite faster”"
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
      />
      <button className="primary" disabled={!goal.trim()}>
        Talk it through
      </button>
      {error && <p className="notice error small">{error}</p>}
    </form>
  );
}
/** The form for a new run. `kind` (from Today) starts a new spec of that kind. */
export function NewResearch({ chat, kind: chosen }: { chat: string | null; kind: Kind | null }) {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [kind, setKind] = useState<Kind>(chosen ?? 'optimize');
  // One template for each kind (0.28); a computer before that has the first only.
  const [templates, setTemplates] = useState<Partial<Record<Kind, string>>>({});
  const [path, setPath] = useState('');
  const [repo, setRepo] = useState<string | null>(null);
  const [specs, setSpecs] = useState<SpecFile[]>([]);
  const [template, setTemplate] = useState('');
  const [choice, setChoice] = useState<string>('new');
  const [name, setName] = useState('improve');
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mode, setMode] = useState<Autonomy>('auto');
  const [agents, setAgents] = useState(2);
  const [lead, setLead] = useState(true);
  const [host, setHost] = useState('local');
  // Which agent does the experiments (0.23): '' is the research-model setting (Pi by default).
  const [doer, setDoer] = useState('');
  const [doers, setDoers] = useState<{ agent: string; label: string }[]>([]);
  const [hosts, setHosts] = useState<{ id: string; target: string }[]>([]);
  const [sandbox, setSandbox] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    api<{ repos: Repo[] }>('research/repos').then(
      (r) => setRepos(r.repos),
      () => {},
    );
    if (host_().can('agents/status'))
      api<{ agents: { agent: string; label: string; canRun?: boolean }[] }>('agents/status').then(
        (r) => setDoers(r.agents.filter((a) => a.canRun)),
        () => {},
      );
    api<{ hosts: { id: string; target: string }[]; sandbox?: boolean }>('research/hosts/list').then(
      (r) => {
        setHosts(r.hosts);
        setSandbox(r.sandbox !== false);
      },
      () => {},
    );
    // A setup chat's page: show its repo and keep talking in the rail.
    if (chat)
      api<{ chat: { ref: string | null } }>('chat/get', { chat }).then(
        (d) => d.chat.ref && void useRepo(d.chat.ref).then(() => setChoice('chat')),
        (e: Error) => setError(e.message),
      );
  }, []);
  const useRepo = async (root: string) => {
    setError('');
    try {
      const result = await api<{
        repo: string;
        specs: SpecFile[];
        template: string;
        templates?: Record<Kind, string>;
      }>('research/specs', { repo: root });
      setRepo(result.repo);
      setSpecs(result.specs);
      setTemplate(result.template);
      setTemplates(result.templates ?? {});
      // A kind chosen on Today starts a new spec of that kind; else the first spec there is.
      const own = chosen ? result.templates?.[chosen] : undefined;
      const first = own ? undefined : result.specs.find((s) => !s.error);
      setChoice(first ? first.name : own ? 'new' : 'chat');
      setText(first ? first.text : (own ?? result.template));
      setName(first ? first.name : chosen && own ? named(chosen) : 'improve');
      if (first) setAgents(Math.max(first.agents, 1));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (!text) return setParsed(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      api<Parsed>('research/parse-spec', { text, name }).then(setParsed, () => {});
    }, 350);
    return () => clearTimeout(timer.current);
  }, [text, name]);
  const pick = (value: string) => {
    setChoice(value);
    const spec = specs.find((s) => s.name === value);
    setText(spec ? spec.text : (templates[kind] ?? template));
    setName(spec ? spec.name : templates[kind] ? named(kind) : 'improve');
    setOverwrite(false);
  };
  /** Another kind: its template replaces the text, unless the person has written in it. */
  const chooseKind = (next: Kind) => {
    setKind(next);
    if (Object.values(templates).includes(text)) setText(templates[next] ?? text);
    if (KINDS.some((k) => k[3] === name)) setName(named(next));
  };
  const start = async () => {
    if (!repo) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<{ task: TaskView }>('research/launch', {
        repo,
        name,
        text,
        autonomy: mode,
        agents,
        lead,
        overwrite,
        host,
        ...(doer ? { model: doer } : {}),
      });
      void refreshTasks();
      location.hash = `#/research/${result.task.id}`;
    } catch (e) {
      const err = e as ApiError;
      setError(`${err.message}${err.fix ? ` ${err.fix}` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="new-research">
      <h1>New research</h1>
      <ol className="steps">
        <li>
          <h2>Repository</h2>
          <div className="row">
            {repos.map((r) => (
              <button
                key={r.root}
                aria-pressed={repo === r.root}
                onClick={() => void useRepo(r.root)}
                title={r.root}
              >
                {r.name}
                {r.specs.length ? <span className="count">{r.specs.length}</span> : null}
              </button>
            ))}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (path.trim()) void useRepo(path.trim());
            }}
          >
            <input
              type="text"
              className="grow"
              placeholder="/path/to/a/git/repo"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <button>Use this folder</button>
          </form>
          {repo && <p className="muted small">Using {repo}</p>}
        </li>
        {repo && (
          <li>
            <h2>{KINDS.find(([id]) => id === kind)![2]}</h2>
            <div className="row">
              {specs.map((s) => (
                <button
                  key={s.name}
                  aria-pressed={choice === s.name}
                  onClick={() => pick(s.name)}
                  title={s.goal || s.error || ''}
                >
                  {s.name}
                  {s.error ? ' ⚠' : ''}
                </button>
              ))}
              <button aria-pressed={choice === 'chat'} onClick={() => setChoice('chat')}>
                Talk it through
              </button>
              <button aria-pressed={choice === 'new'} onClick={() => pick('new')}>
                Write a spec
              </button>
            </div>
            {choice === 'chat' && <TalkItThrough key={repo} repo={repo} chat={chat} />}
            {choice === 'new' && templates[kind] && (
              <div className="row" role="group" aria-label="Kind of run">
                <span className="small muted">Start from</span>
                {KINDS.map(([id, label]) => (
                  <button
                    key={id}
                    className="small"
                    aria-pressed={kind === id}
                    onClick={() => chooseKind(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {choice !== 'chat' && (
              <>
                <label className="field">
                  <span className="small muted">
                    Name (the file is .mypi/research/NAME.md in the repo)
                  </span>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value.toLowerCase())}
                  />
                </label>
                <textarea
                  className="spec-editor"
                  rows={18}
                  spellCheck={false}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                {parsed && !parsed.ok && <p className="notice error small">{parsed.error}</p>}
                {parsed?.summary?.review.map((r, i) => (
                  <p key={i} className={`notice small ${r.severity === 'high' ? 'error' : ''}`}>
                    {r.text}
                  </p>
                ))}
                {parsed?.ok && parsed.summary && (
                  <p className="notice small">
                    {parsed.summary.kind === 'explore'
                      ? `An investigation: up to ${parsed.summary.budget.experiments} rounds of agents recording cited findings.`
                      : parsed.summary.kind === 'build'
                        ? `A build: agents change ${parsed.summary.scope.editable.join(', ')} until \`${parsed.summary.metric.command}\` passes.`
                        : `Measures \`${parsed.summary.metric.command}\` (${parsed.summary.metric.direction} ${parsed.summary.metric.name}). Agents may edit ${parsed.summary.scope.editable.join(', ')}.`}{' '}
                    Budget: {parsed.summary.budget.experiments} experiments,{' '}
                    {parsed.summary.budget.hours} h.
                  </p>
                )}
              </>
            )}
          </li>
        )}
        {repo && choice !== 'chat' && (
          <li>
            <h2>How it runs</h2>
            <div className="segmented" role="radiogroup" aria-label="Autonomy">
              {MODES.map(([id, label, help]) => (
                <button
                  key={id}
                  role="radio"
                  aria-checked={mode === id}
                  title={help}
                  onClick={() => setMode(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="muted small">{MODES.find(([id]) => id === mode)![2]}</p>
            <label className="field inline">
              <span>Agents at once</span>
              <input
                type="number"
                min={1}
                max={8}
                value={agents}
                onChange={(e) => setAgents(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
              />
              <span className="muted small">
                MyPi lowers this on its own if the model provider asks it to slow down.
              </span>
            </label>
            {doers.length > 0 && (
              <label className="field inline">
                <span>Agents are</span>
                <select value={doer} onChange={(e) => setDoer(e.target.value)}>
                  <option value="">your research model (Pi by default)</option>
                  {doers.map((d) => (
                    <option key={d.agent} value={d.agent}>
                      {d.label}
                    </option>
                  ))}
                </select>
                <span className="muted small">
                  {doer
                    ? 'It thinks; MyPi runs every read, edit and command in its sandbox, and measures.'
                    : ''}
                </span>
              </label>
            )}
            {hosts.length > 0 && (
              <label className="field inline">
                <span>Run commands on</span>
                <select value={host} onChange={(e) => setHost(e.target.value)}>
                  <option value="local">
                    this machine ({sandbox ? 'sandboxed' : 'no sandbox'})
                  </option>
                  {hosts.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.id} ({h.target})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="small">
              <input type="checkbox" checked={lead} onChange={(e) => setLead(e.target.checked)} />{' '}
              Use a lead agent: it plans directions, reads results and coordinates the agents (a few
              extra model calls per hour)
            </label>
            {error.includes('already exists') && (
              <label className="small">
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.target.checked)}
                />{' '}
                Replace the existing file
              </label>
            )}
            <div className="row">
              <button
                className="primary"
                disabled={busy || !parsed?.ok}
                onClick={() => void start()}
              >
                {busy ? 'Starting…' : 'Start research'}
              </button>
            </div>
            {error && <p className="notice error small">{error}</p>}
          </li>
        )}
      </ol>
    </section>
  );
}
