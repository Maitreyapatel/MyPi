import { useState } from 'react';
import type { ExperimentView, ResearchSnapshot } from '@mypi/shared';
import { api } from '../api.js';
import { ago, fmt } from '../util.js';
import { attemptResult, RESULT_WORDS, STATE_WORDS, WordBadge } from '../words.js';

const signed = (value: number) => `${value > 0 ? '+' : ''}${fmt(value)}`;
/**
 * "gain +2, needed +1.4" for an attempt the keep rule would keep, from its stored decision (0.27).
 * A dropped attempt's note already says so, and an attempt from before 0.27 has no decision.
 */
function gained(e: ExperimentView): string | null {
  const decision = e.decision;
  if (decision?.step !== 'keep' || typeof decision.gain !== 'number') return null;
  const needed = typeof decision.bar === 'number' ? `, needed ${signed(decision.bar)}` : '';
  return `gain ${signed(decision.gain)}${needed}`;
}
export function ExperimentsTab({
  snap,
  item,
}: {
  snap: ResearchSnapshot;
  item?: string | undefined;
}) {
  const [filter, setFilter] = useState('all');
  const [diff, setDiff] = useState<{ n: number; text: string } | null>(null);
  const { task } = snap;
  const all = snap.experiments.map((e) => ({ e, word: attemptResult(e, task.direction) }));
  // Every result, then the states an attempt is in now (running, needs you, stopped).
  const filters = [
    'all',
    ...RESULT_WORDS,
    ...STATE_WORDS.filter((w) => w === filter || all.some((row) => row.word.label === w)),
  ];
  const rows = all.filter((row) => filter === 'all' || row.word.label === filter).reverse();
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
        {filters.map((f) => (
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
              <th title="What the agent expected before MyPi measured">Expected</th>
              <th>Change</th>
              <th>Hypothesis</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ e, word }) => (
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
                  <WordBadge word={word} />
                </td>
                <td>{fmt(e.metric)}</td>
                <td className="muted">{typeof e.expected === 'number' ? fmt(e.expected) : ''}</td>
                <td>{e.delta === null ? '' : signed(e.delta)}</td>
                <td title={e.summary ?? ''}>
                  {idea(e.idea) && <span className="badge">{idea(e.idea)}</span>}{' '}
                  {e.hypothesis ?? ''}
                  {e.cause && <div className="muted small">Cause: {e.cause}</div>}
                  {(gained(e) || e.note) && (
                    <div className="muted small">
                      {[gained(e), e.note].filter(Boolean).join(' · ')}
                    </div>
                  )}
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
