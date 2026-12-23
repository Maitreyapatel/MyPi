import { useState } from 'react';
import type { Autonomy, ResearchSnapshot, TaskView } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { refreshSnapshot, setRail, useSnapshot, useStore } from '../store.js';
import { RUN_KIND } from '../today/feed.js';
import { ago } from '../util.js';
import {
  askedForBy,
  agentCouldNotRun,
  recallLine,
  runState,
  waitsForProvider,
  WordBadge,
} from '../words.js';
import { AgentsTab } from './Agents.js';
import { AttemptsTab } from './Attempts.js';
import { QuestionCard } from './QuestionCard.js';
import { OverviewTab } from './Overview.js';
import { ReportTab } from './Report.js';
import { endingOf } from './ending.js';
import { isLive, runTiles, runVoices } from './run.js';
import { RunWatch } from './WhatNext.js';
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
  const running = isLive(task);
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
      {/* A run whose agent could not run (0.32) has one way forward, Run again in What next:
          resuming it would meet the same error. One that waits for its provider (0.32) goes on
          by itself: resumed sooner, it would only wait again. */}
      {((task.state === 'paused' && !waitsForProvider(task)) ||
        task.state === 'stopped' ||
        (task.state === 'failed' && !agentCouldNotRun(task))) && (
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
/** The run in four figures: where it started, the best it kept, what it tried, what it spent. */
function Tiles({ snap }: { snap: ResearchSnapshot }) {
  return (
    <dl className="stat-tiles">
      {runTiles(snap).map((tile) => (
        <div key={tile.label}>
          <dt>{tile.label}</dt>
          <dd>{tile.value}</dd>
          <dd className="detail">{tile.detail}</dd>
        </div>
      ))}
    </dl>
  );
}
const TABS = [
  ['overview', 'Overview'],
  ['attempts', 'Attempts'],
  ['agents', 'Agents'],
  ['report', 'Report'],
] as const;
/**
 * A run's page: what it is, its four figures, the questions that wait for the person, then its
 * four tabs. `item` is a part of the tab: an attempt, an agent, or a section to open at. `first`
 * (0.32): a first run, started from the first-run page.
 */
export function Workspace(props: {
  id: string;
  tab?: string | undefined;
  item?: string | undefined;
  first?: boolean;
}) {
  const { id, item } = props;
  const snap = useSnapshot(id);
  // The run's project by the name its page has: the list of runs knows it, the run itself not.
  const listed = useStore((s) => s.tasks.find((t) => t.id === id));
  const railOpen = useStore((s) => s.rail.open);
  if (!snap) return <p className="muted">Loading…</p>;
  const { task } = snap;
  // A tab the page does not have opens Overview.
  const tab = TABS.find(([key]) => key === props.tab)?.[0] ?? 'overview';
  const open = snap.questions.filter((q) => q.status === 'open');
  const project = listed?.projectName ?? task.repo.split('/').filter(Boolean).pop();
  // A browser that may only watch has nothing to say to a run.
  const voices = runVoices((route) => host().can(route));
  const recall = recallLine(task, 'To let it read all your notes, start a private run.');
  return (
    <section className="workspace">
      <header className="ws-head">
        <div>
          <p className="muted small">
            {task.project ? (
              <a href={href({ page: 'project-page', scope: task.project })}>{project}</a>
            ) : (
              project
            )}{' '}
            / <a href={href({ page: 'work', kind: 'runs' })}>Research runs</a> ·{' '}
            {RUN_KIND[task.kind]}
          </p>
          <h1>
            {task.name} <WordBadge word={runState(task)} />
          </h1>
          {task.goal && <p className="goal">{task.goal}</p>}
          {/* Work for a teammate (0.35): their request has the plan, and where it goes from here. */}
          {task.request && (
            <p>
              {task.requestGone ? (
                askedForBy(task)
              ) : (
                <a href={href({ page: 'thread', thread: task.request })}>{askedForBy(task)}</a>
              )}
            </p>
          )}
          <p className="muted small">
            {task.host !== 'local'
              ? `Commands run on ${task.host}`
              : task.isolation === 'bwrap'
                ? 'Sandboxed'
                : 'Git worktrees, no sandbox'}{' '}
            {task.model ? `· agents: ${modelName(task.model)} ` : ''}· branch{' '}
            <code>{task.branch ?? '—'}</code> · started {ago(task.started ?? task.created)}
          </p>
          {/* In a team's project (0.35): what it reads of your notes, and who gets its result. */}
          {recall && <p className="muted small recall">{recall}</p>}
          {/* Paused by its provider's limit (0.32): it reads running, and says until when. */}
          {waitsForProvider(task) && (
            <p className="notice small waiting">{runState(task).reason}</p>
          )}
        </div>
        <div className="row">
          {/* Ask MyPi beside the page is where a run is talked to; closed, this opens it. */}
          {!railOpen && (voices.lead || voices.agents) && (
            <button onClick={() => setRail({ open: true })}>Talk to this run</button>
          )}
          <Controls task={task} pace={snap.pace} />
        </div>
      </header>
      <Tiles snap={snap} />
      {/* Overview's "What next" offers it for a run that kept a change (0.32). */}
      {!(tab === 'overview' && endingOf(task) === 'gain') && <RunWatch task={task} />}
      {open.map((q) => (
        <QuestionCard key={q.id} question={q} />
      ))}
      <nav className="tabs" aria-label="Run pages">
        {TABS.map(([key, label]) => (
          <a
            key={key}
            aria-current={tab === key ? 'page' : undefined}
            href={href({ page: 'run', run: task.id, ...(key !== 'overview' && { tab: key }) })}
          >
            {label}
            {key === 'agents' && task.agentsBusy ? (
              <span className="count">{task.agentsBusy}</span>
            ) : null}
          </a>
        ))}
      </nav>
      {tab === 'overview' && <OverviewTab snap={snap} item={item} first={props.first === true} />}
      {tab === 'attempts' && <AttemptsTab snap={snap} item={item} />}
      {tab === 'agents' && <AgentsTab snap={snap} selected={item ?? null} />}
      {tab === 'report' && <ReportTab snap={snap} />}
    </section>
  );
}
