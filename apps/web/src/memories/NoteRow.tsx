import { useState } from 'react';
import type { MemoryItem, TopicView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { toast, undoable } from '../ui/Toast.js';
import { ago, viaAgent } from '../util.js';

/** One note: what it says, where it came from, and everything you can do with it. */
export function NoteRow({
  item,
  topics,
  showProject = false,
  highlight = false,
  onChange,
}: {
  item: MemoryItem;
  /** The project's topics, to move the note between them. */
  topics?: TopicView[];
  showProject?: boolean;
  highlight?: boolean;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const run = async (route: string, body: object, message: string) => {
    try {
      const result = await api<{ batch?: string } | null>(route, body);
      undoable(message, result?.batch);
      onChange();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  const id = { id: item.id };
  const live = item.status === 'active' || item.status === 'pinned';
  const pinned = item.status === 'pinned';
  const shared = (item.share === 'pending' || item.share === 'shared') && !item.author;
  // [label, route, body, what to say, shown?]
  const actions: [string, string, object, string, boolean][] = [
    ['OK it', 'memory/ok', id, 'Recalled for everyone now.', !!item.held],
    ['Keep private', 'memory/private', id, 'Kept on this computer.', shared],
    [
      'Share',
      'memory/share',
      id,
      'Shared with your team.',
      item.share === 'private' && !!item.project,
    ],
    [
      'Useful',
      'memory/feedback',
      { ...id, helpful: true },
      'Your team sees the vote.',
      !!item.author,
    ],
    [
      pinned ? 'Unpin' : 'Pin',
      'memory/pin',
      { ...id, pinned: !pinned },
      pinned ? 'Unpinned.' : 'Pinned: always recalled.',
      true,
    ],
    ['Not useful', 'memory/feedback', { ...id, helpful: false }, 'It will be recalled less.', true],
    ['Forget', 'memory/forget', id, 'Forgotten.', true],
  ];
  const scope = item.project ?? 'profile';
  return (
    <article id={`note-${item.id}`} className={`note ${item.status}${highlight ? ' kept' : ''}`}>
      <div className="note-meta">
        <span className={`badge ${item.type}`}>{item.type}</span>
        {showProject && (
          <a href={href({ page: 'project', scope })}>
            {item.kind === 'profile' ? 'about you' : (item.projectName ?? 'project')}
          </a>
        )}
        <span>used {item.useCount}×</span>
        <span>· {ago(item.updated)}</span>
        {item.status !== 'active' && <span className={`badge ${item.status}`}>{item.status}</span>}
        {item.author && <span className="badge team">from {item.authorName ?? 'a teammate'}</span>}
        {viaAgent(item.source) && <span className="badge via">via {viaAgent(item.source)}</span>}
        {item.held && <span className="badge warn">waiting for a teammate's OK</span>}
        {item.share === 'pending' && <span className="badge team">sharing soon</span>}
        {item.share === 'private' && <span className="badge">kept private</span>}
        {item.share === 'blocked' && <span className="badge warn">not shared: has a secret</span>}
        {item.review && (
          <span className="badge warn">
            {item.review.reason === 'conflict'
              ? `may conflict with #${item.review.with}`
              : 'unused for two months'}
          </span>
        )}
        <a className="id" href={href({ page: 'note', id: item.id })}>
          #{item.id}
        </a>
      </div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run('memory/edit', { ...id, text }, 'Corrected.').then(() => setEditing(false));
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={600}
            aria-label="Corrected note"
          />
          <div className="actions">
            <button className="primary">Save correction</button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <p className="note-text">{item.text}</p>
      )}
      {item.quote && !editing && <p className="quote">“{item.quote}”</p>}
      {!editing && live && item.review && (
        <div className="actions">
          <span className="muted small">Needs a look:</span>
          <button onClick={() => void run('memory/review', { ...id, action: 'keep' }, 'Kept.')}>
            Still true
          </button>
          {item.review.with !== undefined && (
            <>
              <a href={href({ page: 'note', id: item.review.with })}>see #{item.review.with}</a>
              <button
                onClick={() =>
                  void run(
                    'memory/review',
                    { ...id, action: 'replace', by: item.review!.with },
                    `Replaced by #${item.review!.with}.`,
                  )
                }
              >
                Replace with #{item.review.with}
              </button>
            </>
          )}
          <button
            onClick={() => void run('memory/review', { ...id, action: 'retire' }, 'Retired.')}
          >
            Retire
          </button>
        </div>
      )}
      {!editing && live && (
        <div className="actions">
          <button onClick={() => setEditing(true)}>Correct</button>
          {actions
            .filter((a) => a[4])
            .map(([label, route, body, message]) => (
              <button
                key={label}
                className={label === 'Forget' ? 'danger' : undefined}
                onClick={() => void run(route, body, message)}
              >
                {label}
              </button>
            ))}
          {topics && topics.length > 0 && (
            <select
              aria-label="Move to topic"
              value={item.topic ?? ''}
              onChange={(e) =>
                void run(
                  'memory/move',
                  { ...id, topic: e.target.value ? Number(e.target.value) : null },
                  'Moved.',
                )
              }
            >
              <option value="">Unsorted</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {!live && (
        <div className="actions">
          <button onClick={() => void run('memory/restore', id, 'Restored.')}>Restore</button>
        </div>
      )}
    </article>
  );
}
