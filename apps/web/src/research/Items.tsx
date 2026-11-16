import { useState } from 'react';
import type { ResearchSnapshot } from '@mypi/shared';
import { ago, fmt } from '../util.js';

/** Per-item results the metric reports: what moved, what never changes, and the metric's notes. */
export function ItemsTab({ snap }: { snap: ResearchSnapshot }) {
  const [all, setAll] = useState(false);
  const items = snap.items ?? [];
  const constant = items.filter((i) => i.constant && i.runs > 1);
  const shown = all ? items : items.filter((i) => !i.constant || i.runs < 2);
  return (
    <div>
      {snap.metricNotes?.length ? (
        <section>
          <h3>Notes from the metric</h3>
          <ul className="plain">
            {[...snap.metricNotes].reverse().map((n, i) => (
              <li key={i}>
                <span className="muted small">
                  {n.experiment !== null ? `#${n.experiment} · ` : ''}
                  {ago(n.at)}
                </span>{' '}
                {n.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {items.length > 0 && (
        <section>
          <h3>Per item</h3>
          {constant.length > 0 && (
            <p className="muted small">
              {constant.length} of {items.length} items gave the same result in every run, so they
              can't show a change.{' '}
              <button className="link" onClick={() => setAll(!all)}>
                {all ? 'Hide them' : 'Show them'}
              </button>
            </p>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Baseline</th>
                  <th>Best</th>
                  <th>Range</th>
                  <th>Runs</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.name}>
                    <td>
                      <code>{i.name}</code>
                    </td>
                    <td>{fmt(i.baseline)}</td>
                    <td>{fmt(i.best)}</td>
                    <td>
                      {fmt(i.min)}–{fmt(i.max)}
                    </td>
                    <td>{i.runs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {!items.length && !snap.metricNotes?.length && (
        <p className="muted small">The metric has not reported items or notes yet.</p>
      )}
    </div>
  );
}
