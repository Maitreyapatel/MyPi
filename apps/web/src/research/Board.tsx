import { useState } from 'react';
import type { IdeaView, ResearchSnapshot } from '@mypi/shared';
import { useStore } from '../store.js';
import { act } from './Workspace.js';

const COLUMNS: { title: string; has: (i: IdeaView, working: number) => boolean }[] = [
  {
    title: 'Up next',
    has: (i, w) => !w && ['proposed', 'queued', 'paused', 'blocked'].includes(i.status),
  },
  { title: 'Working', has: (i, w) => w > 0 || i.status === 'running' },
  { title: 'Worked', has: (i, w) => !w && i.status === 'positive' },
  { title: 'Did not work', has: (i, w) => !w && ['negative', 'abandoned'].includes(i.status) },
];
const MOVES: [string, string, Record<string, unknown>][] = [
  ['queue', 'Queue it', { status: 'queued' }],
  ['first', 'Do it first', { priority: 1, status: 'queued' }],
  ['later', 'Lower priority', { priority: 3 }],
  ['pause', 'Pause', { status: 'paused' }],
  ['drop', 'Drop', { status: 'abandoned' }],
];
function Card({
  idea,
  snap,
  working,
}: {
  idea: IdeaView;
  snap: ResearchSnapshot;
  working: number;
}) {
  const task = snap.task.id;
  return (
    <li className={`card idea-card ${idea.status}`}>
      <strong>{idea.title}</strong>
      {idea.brief && <span className="small muted clamp">{idea.brief}</span>}
      <span className="small muted">
        p{idea.priority} · {idea.experiments} tried · {idea.kept} kept
        {working ? ` · ${working} on it` : ''} · {idea.createdBy.replace(/^agent:.*/, 'agent')}
      </span>
      <select
        aria-label="Move idea"
        className="small"
        value=""
        onChange={(e) => {
          const move = MOVES.find(([key]) => key === e.target.value);
          if (move) void act('research/plan', { task, op: 'set', id: idea.id, ...move[2] }, task);
        }}
      >
        <option value="">Move…</option>
        {MOVES.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </li>
  );
}
/** The plan as a board: what is next, what agents are on, what worked and what did not. */
export function BoardTab({ snap }: { snap: ResearchSnapshot }) {
  const activity = useStore((s) => s.activity);
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [error, setError] = useState('');
  const working = (id: number) =>
    snap.agents.filter((a) => a.idea === id && (activity[a.id] ?? a).ended === null).length;
  const add = async () => {
    try {
      await act('research/plan', { task: snap.task.id, op: 'add', title, brief }, snap.task.id);
      setTitle('');
      setBrief('');
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div>
      <div className="board">
        {COLUMNS.map((column) => {
          const ideas = snap.ideas.filter((i) => column.has(i, working(i.id)));
          return (
            <section key={column.title} className="column">
              <h3>
                {column.title} <span className="muted small">{ideas.length}</span>
              </h3>
              <ul>
                {ideas.map((i) => (
                  <Card key={i.id} idea={i} snap={snap} working={working(i.id)} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <form
        className="add-idea"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) void add();
        }}
      >
        <input
          type="text"
          placeholder="New idea, e.g. “Cache the tokenizer output”"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          type="text"
          placeholder="Why or how (optional)"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
        />
        <button className="primary" disabled={!title.trim()}>
          Add idea
        </button>
        {error && <span className="notice error small">{error}</span>}
      </form>
    </div>
  );
}
