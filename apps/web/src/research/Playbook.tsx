import { useState } from 'react';
import type { PlaybookSection, ResearchSnapshot } from '@mypi/shared';
import { host } from '../host.js';
import { act } from './Workspace.js';

const SECTIONS: [PlaybookSection, string][] = [
  ['avoid', 'Do not try'],
  ['worked', 'What worked'],
  ['failed', 'What did not work'],
  ['env', 'Environment'],
  ['note', 'Notes'],
];
/**
 * The shared playbook every agent reads, as a section of a run's Overview. Your entries come first
 * and agents follow them. A browser that may only watch reads it and changes nothing.
 */
export function Playbook({ snap }: { snap: ResearchSnapshot }) {
  const [section, setSection] = useState<PlaybookSection>('avoid');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const task = snap.task.id;
  const edits = host().can('research/playbook');
  /** Change the playbook; true when the computer took the change. */
  const change = (body: Record<string, unknown>) =>
    act('research/playbook', { task, ...body }, task).then(
      () => (setError(''), true),
      (e: Error) => (setError(e.message), false),
    );
  return (
    <section id="run-playbook" className="playbook" aria-labelledby="run-playbook-title">
      <h3 id="run-playbook-title">Playbook</h3>
      <p className="muted small">
        Every agent reads this before it starts. MyPi adds results automatically; the lead and you
        can add, edit or retire entries.
      </p>
      {SECTIONS.map(([key, label]) => {
        const entries = snap.playbook.filter((e) => e.section === key);
        if (!entries.length) return null;
        return (
          <div key={key}>
            <h4>{label}</h4>
            <ul className="plain">
              {entries.map((e) => (
                <li key={e.id}>
                  <span className={`badge source-${e.source}`}>
                    {e.source === 'auto' ? 'result' : e.source}
                  </span>{' '}
                  {e.text}{' '}
                  {edits && (
                    <button
                      className="link small"
                      onClick={() => void change({ op: 'retire', id: e.id })}
                    >
                      retire
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {!snap.playbook.length && (
        <p className="muted">Nothing yet. Entries appear as attempts finish.</p>
      )}
      {edits && (
        <form
          className="add-idea"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void change({ op: 'add', section, text }).then((ok) => ok && setText(''));
          }}
        >
          <select
            aria-label="Part of the playbook"
            value={section}
            onChange={(e) => setSection(e.target.value as PlaybookSection)}
          >
            {SECTIONS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <input
            type="text"
            aria-label="Playbook entry"
            placeholder="e.g. “Never change the tokenizer”"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="primary" disabled={!text.trim()}>
            Add
          </button>
        </form>
      )}
      {error && <p className="notice error small">{error}</p>}
    </section>
  );
}
