import { useEffect, useRef, useState } from 'react';
import type { AgentView, ResearchSnapshot, TranscriptEntry } from '@mypi/shared';
import { api } from '../api.js';
import { useStore } from '../store.js';
import { ago } from '../util.js';
import { attemptResult, runState, WordBadge, type Word } from '../words.js';
import { act } from './Workspace.js';

const label = (a: AgentView) =>
  a.role === 'lead'
    ? 'Lead'
    : a.role === 'experiment'
      ? `Agent ${a.lane ?? '?'}`
      : // The critic and the second opinion (0.31): one model call each, no lane.
        a.role === 'critic'
        ? 'Reviewer'
        : `${a.role} ${a.lane ?? ''}`;
function Transcript({ task, agent, ended }: { task: string; agent: AgentView; ended: Word }) {
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [text, setText] = useState('');
  const [sent, setSent] = useState('');
  const offset = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const liveRow = useStore((s) => s.activity[agent.id]);
  const isLive = (liveRow ?? agent).ended === null;
  useEffect(() => {
    offset.current = 0;
    setEntries([]);
    let stop = false;
    const load = async () => {
      try {
        const result = await api<{ entries: TranscriptEntry[]; offset: number; live: boolean }>(
          'research/transcript',
          { agent: agent.id, offset: offset.current },
        );
        if (stop) return;
        offset.current = result.offset;
        if (result.entries.length) setEntries((old) => [...old, ...result.entries].slice(-400));
      } catch {
        /* ignore */
      }
    };
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [agent.id]);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [entries.length]);
  const send = async () => {
    if (!text.trim()) return;
    await act('research/note', { task, target: `agent:${agent.id}`, text }, task);
    setText('');
    setSent('Sent. The agent sees it after its current step.');
    setTimeout(() => setSent(''), 4000);
  };
  return (
    <aside className="drawer" aria-label={`${label(agent)} transcript`}>
      <div className="row spread">
        <h3>
          {label(agent)} {agent.experiment ? `· experiment #${agent.experiment}` : ''}
        </h3>
        <a href={`#/research/${task}/agents`}>Close</a>
      </div>
      <p className="muted small">
        {isLive ? (liveRow?.activity ?? agent.activity ?? 'working') : `finished: ${ended.label}`}
      </p>
      <div className="transcript">
        {entries.length === 0 && (
          <p className="muted small">The transcript appears after the agent's first reply.</p>
        )}
        {entries.map((e, i) => (
          <div key={i} className={`entry ${e.role}`}>
            <span className="who">
              {e.role === 'tool' ? e.tool : e.role === 'user' ? 'prompt' : e.role}
            </span>
            <pre>{e.text}</pre>
          </div>
        ))}
        <div ref={end} />
      </div>
      {isLive && (
        <form
          className="steer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            rows={2}
            placeholder="Tell this agent…"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row spread">
            <span className="muted small">{sent}</span>
            <span className="row">
              <button
                type="button"
                className="danger"
                onClick={() => void act('research/agent-stop', { agent: agent.id }, task)}
              >
                Stop agent
              </button>
              <button className="primary" disabled={!text.trim()}>
                Send
              </button>
            </span>
          </div>
        </form>
      )}
    </aside>
  );
}
export function AgentsTab({ snap, selected }: { snap: ResearchSnapshot; selected: string | null }) {
  const activity = useStore((s) => s.activity);
  const agents = snap.agents.map((a) => ({ ...a, ...(activity[a.id] ?? {}), id: a.id }));
  const working = agents.filter((a) => a.ended === null);
  const finished = agents.filter((a) => a.ended !== null).slice(0, 30);
  const chosen = agents.find((a) => a.id === selected);
  const idea = (id: number | null) => snap.ideas.find((i) => i.id === id)?.title;
  const experiment = (n: number | null) => snap.experiments.find((e) => e.n === n);
  // How an agent ended: its attempt's result, or (a lead, with no attempt) done or stopped.
  const ended = (a: AgentView) => {
    if (a.experiment === null) return runState(a);
    const e = experiment(a.experiment);
    // The agent's own last state until the page has the finished attempt.
    return attemptResult(
      e && e.status !== 'running' ? e : { status: a.state },
      snap.task.direction,
    );
  };
  return (
    <div className={chosen ? 'with-drawer' : ''}>
      <div>
        {working.length === 0 && <p className="muted">No agent is working right now.</p>}
        <ul className="agent-grid">
          {working.map((a) => (
            <li key={a.id}>
              <a
                className={`card agent-card ${a.id === selected ? 'selected' : ''}`}
                href={`#/research/${snap.task.id}/agents/${a.id}`}
              >
                <span className="row spread">
                  <strong>{label(a)}</strong>
                  <span className={`badge ${a.state}`}>{a.state}</span>
                </span>
                <span className="small muted">
                  {a.experiment ? `experiment #${a.experiment}` : ''}{' '}
                  {idea(a.idea) ? `· “${idea(a.idea)}”` : ''}
                </span>
                <span className="activity">{a.activity ?? 'starting'}</span>
                <span className="small muted">
                  started {ago(a.started)}
                  {a.tokensIn + a.tokensOut
                    ? ` · ${Math.round((a.tokensIn + a.tokensOut) / 1000)}k tokens`
                    : ''}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {finished.length > 0 && (
          <>
            <h3>Recent agents</h3>
            <ul className="plain finished">
              {finished.map((a) => {
                const e = experiment(a.experiment);
                return (
                  <li key={a.id}>
                    <a href={`#/research/${snap.task.id}/agents/${a.id}`}>{label(a)}</a>{' '}
                    {a.experiment ? `#${a.experiment}` : ''} <WordBadge word={ended(a)} />{' '}
                    <span className="muted">{e?.hypothesis ?? e?.note ?? ''}</span>{' '}
                    <span className="muted small">{ago(a.ended)}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
      {chosen && <Transcript task={snap.task.id} agent={chosen} ended={ended(chosen)} />}
    </div>
  );
}
