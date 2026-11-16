import { useState } from 'react';
import type { PlaybookSection, ResearchSnapshot } from '@mypi/shared';
import { act } from './Workspace.js';

const SECTIONS: [PlaybookSection, string][] = [
  ['avoid', 'Do not try'],
  ['worked', 'What worked'],
  ['failed', 'What did not work'],
  ['env', 'Environment'],
  ['note', 'Notes'],
];
/** The shared playbook every agent reads. Your entries come first and agents follow them. */
export function PlaybookTab({ snap }: { snap: ResearchSnapshot }) {
  const [section, setSection] = useState<PlaybookSection>('avoid');
  const [text, setText] = useState('');
  const task = snap.task.id;
  return (
    <div>
      <p className="muted small">
        Every agent reads this before it starts. MyPi adds results automatically; the lead and you
        can add, edit or retire entries.
      </p>
      {SECTIONS.map(([key, label]) => {
        const entries = snap.playbook.filter((e) => e.section === key);
        if (!entries.length) return null;
        return (
          <section key={key}>
            <h3>{label}</h3>
            <ul className="plain">
              {entries.map((e) => (
                <li key={e.id}>
                  <span className={`badge source-${e.source}`}>
                    {e.source === 'auto' ? 'result' : e.source}
                  </span>{' '}
                  {e.text}{' '}
                  <button
                    className="link small"
                    onClick={() =>
                      void act('research/playbook', { task, op: 'retire', id: e.id }, task)
                    }
                  >
                    retire
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {!snap.playbook.length && (
        <p className="muted">Nothing yet. Entries appear as experiments finish.</p>
      )}
      <form
        className="add-idea"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          void act('research/playbook', { task, op: 'add', section, text }, task).then(() =>
            setText(''),
          );
        }}
      >
        <select value={section} onChange={(e) => setSection(e.target.value as PlaybookSection)}>
          {SECTIONS.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <input
          type="text"
          placeholder="e.g. “Never change the tokenizer”"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="primary" disabled={!text.trim()}>
          Add
        </button>
      </form>
    </div>
  );
}
