import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Autonomy, SessionAgentChoice, TaskView } from '@mypi/shared';
import { api, ApiError, errorText } from '../api.js';
import { href } from '../routes.js';
import { host as host_ } from '../host.js';
import { draftsHere, formAgent, NO_PI_DRAFT } from '../start/first.js';
import { refreshTasks } from '../store.js';
import { withCode } from '../today/GetStarted.js';
import { toast } from '../ui/Toast.js';
import { WatchThis } from '../watch/Watch.js';
import { checkerChoice, checkerHint, checkerOptions } from './checker.js';
import { RepoPicker, type Repo } from './RepoPicker.js';
import {
  beginCheck,
  checkOf,
  endCheck,
  mayStart,
  type CheckReply,
  type SetupCheck,
} from './check.js';

interface SpecFile {
  name: string;
  goal: string;
  text: string;
  error: string | null;
  agents: number;
  /** Its kind (0.31), for "Watch this"; a computer before says nothing. */
  kind?: Kind;
}
interface Parsed {
  ok: boolean;
  error: string | null;
  summary: {
    review: { severity: string; text: string }[];
    kind: 'optimize' | 'explore' | 'build';
    goal: string;
    metric: { command: string; direction: string; name: string; parse?: { kind: string } };
    scope: { editable: string[]; readOnly: string[] };
    budget: { experiments: number; hours: number; agents: number };
  } | null;
}
type Kind = 'optimize' | 'build' | 'explore';
/** How the spec comes to be: talked through with an agent, one the repository has, or written here. */
type Path = 'chat' | 'pick' | 'new';
/**
 * The kinds of run, as Today's start box names them: what each does, the heading of the step that
 * says what, and the name a new spec of that kind starts with.
 */
const KINDS: { id: Kind; label: string; about: string; step: string; name: string }[] = [
  {
    id: 'optimize',
    label: 'Improve a number',
    about: 'Agents try changes and MyPi measures each one. It keeps what beats the noise.',
    step: 'What to improve',
    name: 'improve',
  },
  {
    id: 'build',
    label: 'Build to a check',
    about: 'Agents change the code until a command you choose passes.',
    step: 'What to build',
    name: 'build',
  },
  {
    id: 'explore',
    label: 'Investigate a question',
    about: 'Agents look into a question and write down what they find, with sources.',
    step: 'What to find out',
    name: 'question',
  },
];
const kindOf = (kind: Kind) => KINDS.find((k) => k.id === kind)!;
const MODES: [Autonomy, string, string][] = [
  ['ask', 'Ask', 'Agents wait for you before risky steps.'],
  ['auto', 'Auto', 'Agents keep going; unanswered questions are decided after a deadline.'],
  ['full', 'Full auto', 'Never waits for you.'],
];

/**
 * The latest setup check. It lives outside the form, since a check can take minutes: the person
 * may leave the page while it runs, and finds its result when they come back.
 */
let latest: SetupCheck | null = null;
const watchers = new Set<() => void>();
const setLatest = (next: SetupCheck | null) => {
  latest = next;
  for (const watcher of watchers) watcher();
};
const useLatestCheck = () =>
  useSyncExternalStore(
    (watcher) => (watchers.add(watcher), () => void watchers.delete(watcher)),
    () => latest,
  );
/** Check a spec in a copy of the repository, as it is typed: nothing is saved to the repository. */
function runCheck(repo: string, name: string, text: string) {
  const mine = beginCheck(repo, name, text, Date.now());
  setLatest(mine);
  const end = (next: SetupCheck) => {
    // Another check took its place meanwhile.
    if (latest !== mine) return;
    setLatest(next);
    // Nobody is at the form: say it where they are.
    if (!watchers.size)
      toast(
        next.state === 'passed'
          ? `The setup check of ${name} passed.`
          : `The setup check of ${name} found a problem.`,
        { label: 'Open', run: () => (location.hash = href({ page: 'new' })) },
      );
  };
  api<CheckReply>('research/check', { cwd: repo, name, text }).then(
    (reply) => end(endCheck(mine, reply)),
    (e: ApiError) =>
      end({ ...mine, state: 'error', error: `${e.message}${e.fix ? ` ${e.fix}` : ''}` }),
  );
}

/**
 * Talk it through: an agent looks at the repo with you in the rail and ends with a Start card. The
 * first-run page (0.32) offers it when no goal could be measured.
 */
export function TalkItThrough({
  repo,
  chat,
  kind,
  private: isPrivate = false,
}: {
  repo: string;
  chat: string | null;
  /** The kind the person chose, to tell the agent; null when they chose none. */
  kind: string | null;
  /** The run is to be private (0.35): then the agent that sets it up may read all your notes too. */
  private?: boolean;
}) {
  const [goal, setGoal] = useState('');
  const [error, setError] = useState('');
  if (chat)
    return (
      <p className="notice">
        The setup agent is talking with you in the panel on the right. When it proposes a spec,
        press Start there.
      </p>
    );
  if (!host_().can('chat/new') || !host_().can('chat/send'))
    return <p className="muted small">This browser can only look: it cannot talk a run through.</p>;
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (!goal.trim()) return;
        setError('');
        api<{ chat: { id: string } }>('chat/new', {
          scope: 'setup',
          repo,
          ...(isPrivate && { private: true }),
        })
          .then(async ({ chat: created }) => {
            const text = kind ? `${goal}\n\nKind of run: ${kind}.` : goal;
            await api('chat/send', { chat: created.id, text });
            location.hash = href({ page: 'setup', chat: created.id });
          })
          .catch((err: unknown) => setError(errorText(err)));
      }}
    >
      <input
        type="text"
        className="grow"
        aria-label="Your goal"
        placeholder="Your goal in a sentence, e.g. “make the test suite faster”"
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
      />
      <button className="primary" disabled={!goal.trim()}>
        Talk it through
      </button>
      {error && <p className="notice error small">{withCode(error)}</p>}
    </form>
  );
}
/**
 * In a team's project (0.35): what a run here reads of your notes, and the one choice about it. A chat
 * that sets a run up began with that choice, so there it only says which it is.
 */
function WhoGetsIt({
  isPrivate,
  set,
}: {
  isPrivate: boolean;
  set: ((next: boolean) => void) | null;
}) {
  return (
    <div className="who-gets-it">
      {set && (
        <label>
          <input type="checkbox" checked={isPrivate} onChange={(e) => set(e.target.checked)} />{' '}
          Private run
        </label>
      )}
      <p className="muted small">
        {isPrivate
          ? 'It may read all your notes, and your team gets nothing of it.'
          : `It reads only the notes your team has, and your team gets its result.${set ? ' A private run may read all your notes.' : ''}`}
      </p>
    </div>
  );
}
/** What the setup check found, under the form's last step. */
function CheckResult({ check }: { check: SetupCheck }) {
  return (
    <div className="check-result" role="status">
      {check.state === 'running' && (
        <p className="notice small">
          Checking since {new Date(check.started).toLocaleTimeString()}. You can leave this page:
          the result waits here.
        </p>
      )}
      {check.state === 'passed' && (
        <p className="notice passed small">
          <strong>The setup works.</strong> {check.line}
        </p>
      )}
      {check.state === 'error' && (
        <p className="notice error small">The check could not run. {check.error}</p>
      )}
      {check.state === 'failed' && (
        <>
          <p className="notice error small">
            <strong>The setup does not work yet.</strong>{' '}
            {check.problems.length ? 'Fix this, then check again.' : check.line}
          </p>
          <ul className="check-problems">
            {check.problems.map((problem, i) => (
              <li key={i}>
                <strong>{problem.message}</strong>
                {problem.fix && <span>{problem.fix}</span>}
                {problem.tail && (
                  <details>
                    <summary className="small">What it printed</summary>
                    <pre className="small">{problem.tail}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {check.notes.map((note, i) => (
        <p key={i} className={`notice small ${note.severity === 'high' ? 'error' : ''}`}>
          {note.text}
        </p>
      ))}
    </div>
  );
}
/**
 * The form for a new run: its kind, its repository, its spec, how it runs, then the setup check
 * and Start. `kind` (from Today) is the kind to begin with; `chat` is a setup chat's own page.
 * `repo` (0.32) is the repository to begin in: a finished run's "Write your own goal" names its own.
 */
export function NewResearch({
  chat,
  kind: chosen,
  repo: named = null,
}: {
  chat: string | null;
  kind: Kind | null;
  repo?: string | null;
}) {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [kind, setKind] = useState<Kind>(chosen ?? 'optimize');
  // Whether the person chose the kind (on Today, or here), or it is only the first of the three.
  const [asked, setAsked] = useState(chosen !== null);
  const [hint, setHint] = useState('');
  // One template for each kind (0.28); a computer before that has the first only.
  const [templates, setTemplates] = useState<Partial<Record<Kind, string>>>({});
  const [repo, setRepo] = useState<string | null>(null);
  // Whether a team gets the result of a run here (0.35), and whether this one is to be private.
  const [team, setTeam] = useState(false);
  const [isPrivate, setPrivate] = useState(false);
  const [specs, setSpecs] = useState<SpecFile[]>([]);
  const [template, setTemplate] = useState('');
  const [path, setPath] = useState<Path>('chat');
  const [picked, setPicked] = useState('');
  const [name, setName] = useState('improve');
  const [text, setText] = useState('');
  // What the person wrote under "Write a spec", kept while they look at another path.
  const written = useRef<{ name: string; text: string } | null>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mode, setMode] = useState<Autonomy>('auto');
  const [agents, setAgents] = useState(2);
  const [lead, setLead] = useState(true);
  const [host, setHost] = useState('local');
  // Which agent does the experiments (0.23): '' is the research-model setting (Pi by default).
  const [doer, setDoer] = useState('');
  const [doers, setDoers] = useState<{ agent: string; label: string }[]>([]);
  // Whether the person chose it: until then, a ready agent stands in for a Pi with no model (0.32).
  const chosenDoer = useRef(false);
  // Which agents can run here (0.32): null until known, or where this browser cannot ask.
  const [ready, setReady] = useState<SessionAgentChoice[] | null>(null);
  // Its second opinion (0.31): '' is off. It starts at the checker-model setting.
  const [checker, setChecker] = useState('');
  const [settings, setSettings] = useState<{
    researchCheckerModel?: string | null;
    researchModel?: string | null;
    chatModel?: string | null;
  } | null>(null);
  const [hosts, setHosts] = useState<{ id: string; target: string }[]>([]);
  const [sandbox, setSandbox] = useState(true);
  const [error, setError] = useState('');
  // Why a folder cannot be used: said beside the folder, whatever else the form shows.
  const [refused, setRefused] = useState('');
  const [busy, setBusy] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stored = useLatestCheck();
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
    if (host_().can('sessions/models'))
      api<{ agents?: SessionAgentChoice[] }>('sessions/models').then(
        (r) => r.agents && setReady(r.agents),
        () => {},
      );
    api<{
      researchCheckerModel?: string | null;
      researchModel?: string | null;
      chatModel?: string | null;
    }>('memory/settings', {}).then(
      (r) => {
        setSettings(r);
        setChecker(checkerChoice(r.researchCheckerModel));
      },
      () => setSettings({}),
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
      api<{ chat: { ref: string | null; private?: boolean } }>('chat/get', { chat }).then(
        (d) => {
          setPrivate(d.chat.private === true);
          if (d.chat.ref) void useRepo(d.chat.ref);
        },
        (e: Error) => setRefused(e.message),
      );
    // The repository the address names (0.32).
    else if (named) void useRepo(named);
    // Back at a check that was left to run: the spec it checks, as it was.
    else if (!chosen && latest) void useRepo(latest.repo, latest);
  }, []);
  // Pi has no model here (0.32): drafting, which runs on it, cannot start. A setup chat's own page
  // keeps its chat.
  const noDraft = !chat && ready !== null && settings !== null && !draftsHere(ready, settings);
  useEffect(() => {
    if (!ready || !settings || chosenDoer.current) return;
    setDoer(formAgent(ready, settings.researchModel));
  }, [ready, settings]);
  // Without drafting, the spec is written here (`choosePath` is defined below; this runs later).
  useEffect(() => {
    if (noDraft && repo && path === 'chat') choosePath('new');
  }, [noDraft, repo, path]);
  /** Choose the repository. `left` is a check the person left: its spec comes back as it was. */
  const useRepo = async (root: string, left?: SetupCheck) => {
    setError('');
    setRefused('');
    try {
      const result = await api<{
        repo: string;
        specs: SpecFile[];
        template: string;
        templates?: Record<Kind, string>;
        team?: boolean;
      }>('research/specs', { repo: root });
      setRepo(result.repo);
      setTeam(result.team === true);
      setSpecs(result.specs);
      setTemplate(result.template);
      setTemplates(result.templates ?? {});
      written.current = null;
      const saved = left
        ? result.specs.find((s) => s.name === left.name && s.text === left.text)
        : // A kind chosen on Today is a new run: talk it through. Else the first spec there is.
          chosen || chat
          ? undefined
          : result.specs.find((s) => !s.error);
      setPath(saved ? 'pick' : left ? 'new' : 'chat');
      setPicked(saved?.name ?? '');
      setText(left?.text ?? saved?.text ?? '');
      setName(left?.name ?? saved?.name ?? kindOf(kind).name);
      if (saved) setAgents(Math.max(saved.agents, 1));
    } catch (e) {
      setRefused((e as Error).message);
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
  // The cards follow the spec in the editor: a saved spec is of the kind it says.
  useEffect(() => {
    const said = parsed?.summary?.kind;
    if (said && path !== 'chat') setKind(said);
  }, [parsed]);
  /** A new spec starts from the template of its kind; a computer before 0.28 has one template. */
  const blank = (of: Kind) => ({
    text: templates[of] ?? template,
    name: templates[of] ? kindOf(of).name : 'improve',
  });
  /** The spec in the editor is a template as it came: nothing of the person's is in it. */
  const untouched = !text || text === template || Object.values(templates).includes(text);
  const edit = (spec: { name: string; text: string }) => {
    setText(spec.text);
    setName(spec.name);
    setOverwrite(false);
  };
  const pickSpec = (spec: SpecFile) => {
    setPicked(spec.name);
    edit(spec);
    setAgents(Math.max(spec.agents, 1));
  };
  const choosePath = (next: Path) => {
    if (next === path) return;
    setHint('');
    if (path === 'new' && !untouched) written.current = { name, text };
    setPath(next);
    if (next === 'new') edit(written.current ?? blank(kind));
    if (next === 'pick') {
      const spec = specs.find((s) => s.name === picked) ?? specs.find((s) => !s.error) ?? specs[0];
      if (spec) pickSpec(spec);
    }
  };
  /** Another kind: a new spec of that kind, unless the person has written one already. */
  const chooseKind = (next: Kind) => {
    setHint('');
    if (path === 'new' && !untouched)
      return setHint('The spec below stays as you wrote it. Clear it to start from another kind.');
    if (path !== 'chat' && repo && !templates[next] && next !== 'optimize')
      return setHint('This computer has no template for that kind yet. Talk it through instead.');
    setKind(next);
    setAsked(true);
    if (path === 'chat') return;
    // A saved spec is of its own kind: another kind is a new spec.
    const fresh = blank(next);
    edit({
      text: fresh.text,
      name: path === 'pick' || KINDS.some((k) => k.name === name) ? fresh.name : name,
    });
    setPath('new');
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
        ...(team && isPrivate && { private: true }),
        ...(doer ? { model: doer } : {}),
        // Only a choice other than the setting is sent: the computer applies the setting itself.
        ...(checker !== checkerChoice(settings?.researchCheckerModel)
          ? { checker: checker || 'off' }
          : {}),
      });
      void refreshTasks();
      setLatest(null);
      location.hash = href({ page: 'run', run: result.task.id });
    } catch (e) {
      const err = e as ApiError;
      setError(`${err.message}${err.fix ? ` ${err.fix}` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  // A browser that may only look can neither check nor start; an older computer has no check.
  const starts = host_().can('research/launch');
  const checks = starts && host_().can('research/check');
  const check = checkOf(stored, repo, name, text);
  const reads = parsed?.ok === true;
  const pickedSpec = specs.find((s) => s.name === picked && !s.error);
  const checkerLine = checkerHint({
    checker,
    doer,
    model: settings?.researchModel,
    exitCode:
      parsed?.summary?.kind === 'build' && parsed.summary.metric.parse?.kind === 'exit-code',
  });
  const watchable = pickedSpec?.kind === 'optimize' || pickedSpec?.kind === 'build';
  return (
    <section className="new-research">
      <h1>New run</h1>
      <div className="kind-cards" role="radiogroup" aria-label="Kind of run">
        {KINDS.map((k) => (
          <button
            key={k.id}
            role="radio"
            aria-checked={kind === k.id}
            className="kind-card"
            onClick={() => chooseKind(k.id)}
          >
            <strong>{k.label}</strong>
            <span className="small muted">{k.about}</span>
          </button>
        ))}
      </div>
      {hint && (
        <p className="muted small" role="status">
          {hint}
        </p>
      )}
      <ol className="steps">
        <li>
          <h2>Repository</h2>
          <RepoPicker
            repos={repos}
            chosen={repo}
            onPick={(root) => void useRepo(root)}
            refused={refused}
          />
        </li>
        {repo && (
          <li>
            <h2>{kindOf(kind).step}</h2>
            <div className="row" role="group" aria-label="How to write the spec">
              <button
                aria-pressed={path === 'chat'}
                disabled={noDraft}
                title={noDraft ? 'Drafting runs on Pi, which has no model here.' : undefined}
                onClick={() => choosePath('chat')}
              >
                Talk it through
              </button>
              {specs.length > 0 && (
                <button aria-pressed={path === 'pick'} onClick={() => choosePath('pick')}>
                  Pick a spec
                </button>
              )}
              <button aria-pressed={path === 'new'} onClick={() => choosePath('new')}>
                Write a spec
              </button>
            </div>
            {noDraft && (
              <p className="notice small no-draft">
                {withCode(NO_PI_DRAFT)} Or write the spec below yourself.
              </p>
            )}
            {team && (
              <WhoGetsIt isPrivate={isPrivate} set={chat && path === 'chat' ? null : setPrivate} />
            )}
            {path === 'chat' && (
              <>
                {!chat && (
                  <p className="muted small">
                    Say what you want. An agent looks at the repository with you and writes the
                    spec.
                  </p>
                )}
                <TalkItThrough
                  key={repo}
                  repo={repo}
                  chat={chat}
                  kind={asked ? kindOf(kind).label : null}
                  private={team && isPrivate}
                />
              </>
            )}
            {path === 'pick' && (
              <div className="row" role="group" aria-label="Specs in this repository">
                {specs.map((s) => (
                  <button
                    key={s.name}
                    className="small"
                    aria-pressed={picked === s.name}
                    onClick={() => pickSpec(s)}
                    title={s.goal || s.error || ''}
                  >
                    {s.name}
                    {s.error ? ' ⚠' : ''}
                  </button>
                ))}
              </div>
            )}
            {/* An Improve or Build spec can be watched as it is (0.31). */}
            {path === 'pick' && watchable && (
              <WatchThis key={`${repo}:${picked}`} repo={repo} name={picked} opens />
            )}
            {path !== 'chat' && (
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
                  aria-label="The spec"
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
        {repo && path !== 'chat' && (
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
                <select
                  aria-label="Agents are"
                  value={doer}
                  onChange={(e) => {
                    chosenDoer.current = true;
                    setDoer(e.target.value);
                  }}
                >
                  <option value="">your model for runs (Pi by default)</option>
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
            {/* An investigation makes no change for a second opinion to read. */}
            {kind !== 'explore' && (
              <label className="field inline">
                <span>Second opinion</span>
                <select
                  aria-label="Second opinion"
                  value={checker}
                  onChange={(e) => setChecker(e.target.value)}
                >
                  {checkerOptions(doers, checker).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <span className="muted small">{checkerLine}</span>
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
          </li>
        )}
        {repo && path !== 'chat' && (
          <li>
            <h2>{checks ? 'Check, then start' : 'Start'}</h2>
            {!starts && (
              <p className="muted small">This browser can only look: it cannot start a run.</p>
            )}
            {checks && (
              <p className="muted small">
                MyPi runs the setup and the metric once in a copy of the repository, as the run
                will. This can take a few minutes.
              </p>
            )}
            {checks && check && <CheckResult check={check} />}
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
            {starts && (
              <div className="row">
                {checks && (
                  <button
                    disabled={!reads || check?.state === 'running'}
                    onClick={() => repo && runCheck(repo, name, text)}
                  >
                    {check?.state === 'running'
                      ? 'Checking…'
                      : check
                        ? 'Check again'
                        : 'Check setup'}
                  </button>
                )}
                <button
                  className="primary"
                  disabled={busy || !mayStart({ reads, checks, check, anyway })}
                  onClick={() => void start()}
                >
                  {busy ? 'Starting…' : 'Start the run'}
                </button>
                {checks && check?.state !== 'passed' && (
                  <label className="small">
                    <input
                      type="checkbox"
                      checked={anyway}
                      onChange={(e) => setAnyway(e.target.checked)}
                    />{' '}
                    Start anyway
                  </label>
                )}
              </div>
            )}
            {error && <p className="notice error small">{error}</p>}
          </li>
        )}
      </ol>
    </section>
  );
}
