import { useState } from 'react';
import type { ResearchSnapshot } from '@mypi/shared';
import { api } from '../api.js';
import { ago, fmt } from '../util.js';

const ICON: Record<string, string> = {
  kept: '✅',
  discarded: '↩️',
  crashed: '💥',
  timeout: '⏱️',
  rejected: '🚫',
  cancelled: '⏸️',
  withdrawn: '🏳️',
  running: '⏳',
};
const FILTERS = ['all', 'kept', 'failed', 'running'] as const;
export function ExperimentsTab({
  snap,
  item,
}: {
  snap: ResearchSnapshot;
  item?: string | undefined;
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [diff, setDiff] = useState<{ n: number; text: string } | null>(null);
  const { task } = snap;
  const rows = snap.experiments
    .filter((e) =>
      filter === 'all'
        ? true
        : filter === 'kept'
          ? e.status === 'kept'
          : filter === 'running'
            ? e.status === 'running'
            : !['kept', 'running'].includes(e.status),
    )
    .slice()
    .reverse();
  const idea = (id: number | null) => snap.ideas.find((i) => i.id === id)?.title;
  const show = async (n: number) =>
    setDiff({
      n,
      text:
        (await api<{ diff: string }>('research/diff', { task: task.id, n })).diff || '(no changes)',
    });
  return (
    <div>
      <div className="row filters">
        {FILTERS.map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
        <span className="muted small">{snap.experiments.length} total</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Agent</th>
              <th>Result</th>
              <th>{task.metricName ?? 'metric'}</th>
              <th>Change</th>
              <th>Hypothesis</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr
                key={e.n}
                className={String(e.n) === item ? `${e.status} kept` : e.status}
                ref={(el) => void (String(e.n) === item && el?.scrollIntoView({ block: 'center' }))}
              >
                <td>{e.n}</td>
                <td>
                  <a href={`#/research/${task.id}/agents/${e.agent ?? ''}`}>{e.lane}</a>
                </td>
                <td>
                  {ICON[e.status]} {e.status}
                </td>
                <td>{fmt(e.metric)}</td>
                <td>{e.delta === null ? '' : `${e.delta > 0 ? '+' : ''}${fmt(e.delta)}`}</td>
                <td title={e.summary ?? ''}>
                  {idea(e.idea) && <span className="badge">{idea(e.idea)}</span>}{' '}
                  {e.hypothesis ?? ''}
                  {e.note && <div className="muted small">{e.note}</div>}
                </td>
                <td className="muted small">{ago(e.started)}</td>
                <td>
                  {(e.commit || e.patchPath) && (
                    <button onClick={() => void show(e.n)}>Diff</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="muted">No experiments here yet.</p>}
      </div>
      {diff && (
        <div className="diff">
          <div className="row spread">
            <strong>Experiment {diff.n}</strong>
            <button onClick={() => setDiff(null)}>Close</button>
          </div>
          <pre>
            {diff.text.split('\n').map((l, i) => (
              <span
                key={i}
                className={
                  l.startsWith('+')
                    ? 'add'
                    : l.startsWith('-')
                      ? 'del'
                      : l.startsWith('@@')
                        ? 'hunk'
                        : ''
                }
              >
                {l}
                {'\n'}
              </span>
            ))}
          </pre>
        </div>
      )}
    </div>
  );
}
