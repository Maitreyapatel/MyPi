import { useState } from 'react';
import type { Autonomy, ChatView, ResearchSnapshot, TaskView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { openChat, refreshSnapshot, useSnapshot, useStore } from '../store.js';
import { ago, fmt, pct } from '../util.js';
import { runState, WordBadge } from '../words.js';
import { AgentsTab } from './Agents.js';
import { ItemsTab } from './Items.js';
import { ExperimentsTab } from './Experiments.js';
import { QuestionCard } from './QuestionCard.js';
import { OverviewTab } from './Overview.js';
import { BoardTab } from './Board.js';
import { PlaybookTab } from './Playbook.js';
import { ReportTab } from './Report.js';
/** `claude-code/opus` → `Claude Code · opus` (0.23); a Pi model as it is. */
const modelName = (ref: string) => {
  const [who, ...rest] = ref.split('/');
  const model = rest.join('/');
  const label = who === 'claude-code' ? 'Claude Code' : who === 'codex' ? 'Codex' : null;
  return label ? `${label}${model && model !== 'default' ? ` · ${model}` : ''}` : ref;
};

const MODES: { id: Autonomy; label: string; help: string }[] = [
  { id: 'ask', label: 'Ask', help: 'Agents wait for your answers before risky steps.' },
  {
    id: 'auto',
    label: 'Auto',
    help: 'Agents ask, but keep going. Unanswered questions get decided after a deadline.',
  },
  { id: 'full', label: 'Full auto', help: 'Never waits for you. You get progress notifications.' },
];
/** The states of a run that is still at work. */
const ACTIVE = ['created', 'preparing', 'baseline', 'running', 'finishing'];
const live = (t: TaskView) => ACTIVE.includes(t.state);
const hours = (ms: number) => (ms / 3_600_000).toFixed(ms < 36_000_000 ? 1 : 0);
const tokens = (n: number) =>
  n > 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n > 1000
      ? `${Math.round(n / 1000)}k`
      : String(n);

export async function act(route: string, body: Record<string, unknown>, task: string) {
  const result = await api(route, body);
  void refreshSnapshot(task);
  return result;
}
function Controls({ task, pace }: { task: TaskView; pace: ResearchSnapshot['pace'] }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const run = (route: string, body: Record<string, unknown> = {}) =>
    act(route, { task: task.id, ...body }, task.id).catch((e: Error) => setError(e.message));
  const running = live(task);
  return (
    <div className="controls">
      <div className="segmented" role="radiogroup" aria-label="Autonomy">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={task.autonomy === m.id}
            title={m.help}
            onClick={() => void run('research/mode', { autonomy: m.id })}
          >
            {m.label}
          </button>
        ))}
      </div>
      {
        <div className="stepper" title={`Provider limit right now: ${pace.limit} agents at once`}>
          <span className="muted small">Agents</span>
          <button
            aria-label="Fewer agents"
            disabled={task.agentsTarget <= 1}
            onClick={() => void run('research/agents', { count: task.agentsTarget - 1 })}
          >
            −
          </button>
          <strong>{task.agentsTarget}</strong>
          <button
            aria-label="More agents"
            disabled={task.agentsTarget >= 16}
            onClick={() => void run('research/agents', { count: task.agentsTarget + 1 })}
          >
            +
          </button>
        </div>
      }
      <button
        aria-pressed={task.lead}
        title="A lead agent plans the ideas, reads results and coordinates the agents. It uses some extra tokens."
        onClick={() => void run('research/lead', { on: !task.lead })}
      >
        Lead {task.lead ? 'on' : 'off'}
      </button>
      {running && <button onClick={() => void run('research/pause')}>Pause</button>}
      {(task.state === 'paused' || task.state === 'stopped' || task.state === 'failed') && (
        <button className="primary" onClick={() => void run('research/resume')}>
          Resume
        </button>
      )}
      {(running || task.state === 'paused') &&
        (confirm ? (
          <span className="confirm">
            <button
              className="danger"
              onClick={() => void run('research/stop').then(() => setConfirm(false))}
            >
              Stop (2 min to finish)
            </button>
            <button
              className="danger"
              onClick={() => void run('research/stop', { now: true }).then(() => setConfirm(false))}
            >
              Stop now
            </button>
            <button onClick={() => setConfirm(false)}>Cancel</button>
          </span>
        ) : (
          <button className="danger" onClick={() => setConfirm(true)}>
            Stop
          </button>
        ))}
      {error && <span className="notice error small">{error}</span>}
    </div>
  );
}
function Meters({ task, findings }: { task: TaskView; findings: number }) {
  const items: [string, string][] = [];
  if (task.kind === 'explore') {
    items.push(['findings', String(findings)]);
    items.push(['investigations', `${task.experiments}/${task.maxExperiments ?? '?'}`]);
  } else {
    items.push([
      task.metricName ?? 'metric',
      `${fmt(task.baseline)} → ${fmt(task.best)} ${pct(task.baseline, task.best)}`,
    ]);
    items.push([
      'experiments',
      `${task.experiments}/${task.maxExperiments ?? '?'} · ${task.kept} kept`,
    ]);
  }
  items.push(['working', `${task.agentsBusy} of ${task.agentsTarget} agents`]);
  if (task.maxHours) items.push(['active time', `${hours(task.activeMs)}/${task.maxHours} h`]);
  items.push(['tokens', tokens(task.tokensIn + task.tokensOut)]);
  return (
    <dl className="meters">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function Focus({ snap }: { snap: ResearchSnapshot }) {
  const activity = useStore((s) => s.activity);
  const { task } = snap;
  const working = snap.agents
    .filter((a) => a.ended === null)
    .map((a) => ({ ...a, ...(activity[a.id] ?? {}) }))
    .filter((a) => a.ended === null);
  const idea = (id: number | null) => snap.ideas.find((i) => i.id === id)?.title;
  return (
    <section className="focus" aria-label="Where it is">
      <div className="row spread">
        <h2>
          {task.focus?.headline ??
            (live(task) ? 'Starting…' : (task.stopReason ?? runState(task).label))}
        </h2>
        {task.focus && (
          <span className="muted small">
            {task.focus.by === 'lead' ? 'lead' : 'auto'} · {ago(task.focus.at)}
          </span>
        )}
      </div>
      {task.focus?.narrative && <p>{task.focus.narrative}</p>}
      {!!task.focus?.next.length && (
        <p className="small">
          <strong>Next:</strong> {task.focus.next.join(' · ')}
        </p>
      )}
      {working.length > 0 && (
        <ul className="working">
          {working.map((a) => (
            <li key={a.id}>
              <a href={`#/research/${task.id}/agents/${a.id}`}>
                <strong>{a.role === 'lead' ? 'Lead' : `Agent ${a.lane ?? '?'}`}</strong>
              </a>{' '}
              {a.experiment ? <span className="muted">#{a.experiment}</span> : null}{' '}
              {idea(a.idea) && <span className="muted">“{idea(a.idea)}”</span>} ·{' '}
              <span>{a.activity ?? 'starting'}</span>{' '}
              <span className="muted small">({ago(a.started).replace(' ago', '')})</span>
            </li>
          ))}
        </ul>
      )}
      {task.error && <p className="notice error">{task.error}</p>}
      {snap.pace.cooldownUntil > Date.now() && (
        <p className="notice">
          The model provider asked us to slow down. New agents start after{' '}
          {new Date(snap.pace.cooldownUntil).toLocaleTimeString()}.
        </p>
      )}
    </section>
  );
}
function Steer({ task }: { task: TaskView }) {
  const [text, setText] = useState('');
  const [now, setNow] = useState(true);
  const [sent, setSent] = useState('');
  const send = async () => {
    if (!text.trim()) return;
    await act('research/note', { task: task.id, text, now }, task.id);
    setText('');
    setSent(
      now ? 'Sent. Running agents see it after their current step.' : 'Saved for the next agents.',
    );
    setTimeout(() => setSent(''), 4000);
  };
  return (
    <form
      className="steer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <textarea
        rows={2}
        placeholder="Tell the team… e.g. “Focus on memory use, not speed” or “Don't touch the tokenizer”"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
        }}
      />
      <div className="row spread">
        <label className="small">
          <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} /> Also
          tell running agents now
        </label>
        <span className="row">
          {sent && <span className="muted small">{sent}</span>}
          <button className="primary" disabled={!text.trim()}>
            Send direction
          </button>
        </span>
      </div>
    </form>
  );
}
const TABS = [
  ['overview', 'Overview'],
  ['board', 'Board'],
  ['agents', 'Agents'],
  ['experiments', 'Experiments'],
  ['items', 'Items'],
  ['playbook', 'Playbook'],
  ['report', 'Report'],
] as const;
/** Open the run's lead chat in the rail (one chat per run). */
const talkToLead = (task: string) =>
  api<{ chat: ChatView }>('chat/lead', { task }).then(({ chat }) => openChat(chat.id, true));
export function Workspace(props: {
  id: string;
  tab?: string | undefined;
  item?: string | undefined;
}) {
  const { id, tab = 'overview', item } = props;
  const snap = useSnapshot(id);
  if (!snap) return <p className="muted">Loading…</p>;
  const { task } = snap;
  const open = snap.questions.filter((q) => q.status === 'open');
  const visible = TABS.filter(
    ([key]) =>
      (key !== 'board' || snap.ideas.length || task.lead) &&
      (key !== 'items' || snap.items?.length || snap.metricNotes?.length),
  );
  return (
    <section className="workspace">
      <header className="ws-head">
        <div>
          <p className="muted small">
            <a href={href({ page: 'work', kind: 'runs' })}>Runs</a> / {task.repo.split('/').pop()} ·{' '}
            {task.kind}
          </p>
          <h1>
            {task.name} <WordBadge word={runState(task)} />
          </h1>
          {task.goal && <p className="goal">{task.goal}</p>}
          <p className="muted small">
            {task.host !== 'local'
              ? `Commands run on ${task.host}`
              : task.isolation === 'bwrap'
                ? 'Sandboxed'
                : 'Git worktrees, no sandbox'}{' '}
            {task.model ? `· agents: ${modelName(task.model)} ` : ''}· branch{' '}
            <code>{task.branch ?? '—'}</code> · started {ago(task.started ?? task.created)}
          </p>
        </div>
        <div className="row">
          <button onClick={() => void talkToLead(task.id)}>Talk to the lead</button>
          <Controls task={task} pace={snap.pace} />
        </div>
      </header>
      <Meters task={task} findings={snap.findings.filter((f) => f.status === 'active').length} />
      <Focus snap={snap} />
      {open.map((q) => (
        <QuestionCard key={q.id} question={q} />
      ))}
      <Steer task={task} />
      <div className="tabs" role="tablist">
        {visible.map(([key, label]) => (
          <a key={key} role="tab" aria-selected={tab === key} href={`#/research/${task.id}/${key}`}>
            {label}
            {key === 'agents' && task.agentsBusy ? (
              <span className="count">{task.agentsBusy}</span>
            ) : null}
          </a>
        ))}
      </div>
      {tab === 'overview' && <OverviewTab snap={snap} />}
      {(tab === 'board' || tab === 'plan') && <BoardTab snap={snap} />}
      {tab === 'playbook' && <PlaybookTab snap={snap} />}
      {tab === 'agents' && <AgentsTab snap={snap} selected={item ?? null} />}
      {tab === 'experiments' && <ExperimentsTab snap={snap} item={item} />}
      {tab === 'items' && <ItemsTab snap={snap} />}
      {tab === 'report' && <ReportTab snap={snap} />}
    </section>
  );
}
