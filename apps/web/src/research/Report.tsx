import { useEffect, useState } from 'react';
import type { ResearchSnapshot } from '@mypi/shared';
import { api } from '../api.js';
import { Markdown } from '../markdown.js';
import { ago } from '../util.js';
import { act } from './Workspace.js';

export function ReportTab({ snap }: { snap: ResearchSnapshot }) {
  const [report, setReport] = useState<{ text: string | null; path: string | null } | null>(null);
  const { task } = snap;
  useEffect(() => {
    api<{ text: string | null; path: string | null }>('research/report', { task: task.id }).then(
      setReport,
      () => {},
    );
  }, [task.id, task.state]);
  const directions = snap.notes.filter((n) => n.author === 'owner');
  return (
    <div className="split">
      <section>
        {report?.text ? (
          <>
            <Markdown text={report.text} />
            <p className="muted small">{report.path}</p>
          </>
        ) : (
          <p className="muted">
            The report is written when the run finishes, pauses for good, or is stopped.
          </p>
        )}
      </section>
      <section>
        <h3>Your directions</h3>
        {directions.length ? (
          <ul className="plain">
            {directions.map((n) => (
              <li key={n.id} className={n.retired ? 'strike muted' : ''}>
                {n.text}{' '}
                <span className="muted small">
                  {n.target === 'task' ? 'team' : n.target} · {ago(n.created)}
                </span>{' '}
                {n.target === 'task' && !n.retired && (
                  <button
                    className="link small"
                    onClick={() => void act('research/note/retire', { id: n.id }, task.id)}
                  >
                    retire
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">You have not sent any directions yet.</p>
        )}
      </section>
    </div>
  );
}
