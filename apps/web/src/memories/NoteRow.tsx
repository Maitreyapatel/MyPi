import { useState, useSyncExternalStore } from 'react';
import type { MemoryItem, TopicView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { keepActions, keptLabel, type NotePlace } from '../sync.js';
import { toast, undoable } from '../ui/Toast.js';
import { ago, viaAgent } from '../util.js';
import { AppliesTo, PathsField } from './paths.js';
import { noteLabel, parsePaths, pathsChanged, pathsText, takesPaths } from './where.js';
import { noteRecord, ruleUseText } from './record.js';

// Which projects sync and which are a team's: read once for every note, again when sync changes.
let place: NotePlace = { synced: new Set(), teams: new Set(), signedIn: false };
let watching = false;
let again: ReturnType<typeof setTimeout> | undefined;
const placeListeners = new Set<() => void>();
function readPlace() {
  void api<{ server: string | null; projects?: { project: string; personal: boolean }[] }>(
    'team/status',
  ).then(
    (s) => {
      const projects = s.projects ?? [];
      place = {
        synced: new Set(projects.map((p) => p.project)),
        teams: new Set(projects.filter((p) => !p.personal).map((p) => p.project)),
        signedIn: !!s.server,
      };
      for (const listener of placeListeners) listener();
    },
    () => {},
  );
}
function usePlace(): NotePlace {
  return useSyncExternalStore(
    (listener) => {
      placeListeners.add(listener);
      if (!watching) {
        watching = true;
        readPlace();
        onEvent((e) => {
          if (e.type !== 'team.changed') return;
          clearTimeout(again);
          again = setTimeout(readPlace, 500);
        });
      }
      return () => void placeListeners.delete(listener);
    },
    () => place,
  );
}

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
  const [paths, setPaths] = useState(pathsText(item.paths));
  const where = usePlace();
  const run = async (route: string, body: object, message: string) => {
    try {
      const result = await api<{
        batch?: string;
        privateTo?: string | null;
        team?: { name: string };
      } | null>(route, body);
      // Without your own project on the server, "kept to your computers" stays on this one.
      const said =
        route === 'memory/private' && result?.privateTo !== 'me'
          ? 'Kept on this computer.'
          : route === 'memory/team-wide' && result?.team
            ? `Moved to the ${result.team.name} handbook.`
            : message;
      undoable(said, result?.batch);
      onChange();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  const id = { id: item.id };
  const live = item.status === 'active' || item.status === 'pinned';
  const pinned = item.status === 'pinned';
  const inTeam = !!item.project && where.teams.has(item.project);
  const kept = keptLabel(item, inTeam);
  // [label, route, body, what to say, shown?]
  const actions: [string, string, object, string, boolean][] = [
    ['OK it', 'memory/ok', id, 'Recalled for everyone now.', !!item.held],
    // Where it goes: the team, your own computers, or this computer only (0.20).
    ...keepActions(item, where).map((a): [string, string, object, string, boolean] => [
      a.label,
      a.route,
      id,
      a.said,
      true,
    ]),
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
  const record = noteRecord(item);
  const use = ruleUseText(item);
  return (
    <article id={`note-${item.id}`} className={`note ${item.status}${highlight ? ' kept' : ''}`}>
      <div className="note-meta">
        <span className={`badge ${item.type}`}>{noteLabel(item, inTeam)}</span>
        {item.measured && <span className="badge good">measured</span>}
        {showProject && (
          <a href={href({ page: 'project', scope })}>
            {item.kind === 'profile' ? 'about you' : (item.projectName ?? 'project')}
          </a>
        )}
        <span>
          {showProject && '· '}
          {ago(item.updated)}
        </span>
        {item.status !== 'active' && <span className={`badge ${item.status}`}>{item.status}</span>}
        {item.author && <span className="badge team">from {item.authorName ?? 'a teammate'}</span>}
        {viaAgent(item.source) && <span className="badge via">via {viaAgent(item.source)}</span>}
        {item.held && <span className="badge warn">waiting for a teammate's OK</span>}
        {item.share === 'pending' && (
          <span className="badge team">{inTeam ? 'sharing soon' : 'syncing soon'}</span>
        )}
        {kept && <span className="badge">{kept}</span>}
        {item.share === 'blocked' && <span className="badge warn">not shared: has a secret</span>}
        {item.review && (
          <span className="badge warn">
            {item.review.reason === 'conflict'
              ? `may conflict with #${item.review.with}`
              : item.review.reason === 'missing'
                ? `names files that are gone: ${(item.review.paths ?? []).join(', ')}`
                : item.review.reason === 'unused'
                  ? 'recalled often, never used'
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
            // Where it applies goes along only when it changed (0.34); an empty field clears it.
            const moved = takesPaths(item) && pathsChanged(item.paths, paths);
            const said =
              moved && text.trim() === item.text ? 'Saved where it applies.' : 'Corrected.';
            void run(
              'memory/edit',
              { ...id, text, ...(moved ? { paths: parsePaths(paths) } : {}) },
              said,
            ).then(() => setEditing(false));
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={600}
            aria-label="Corrected note"
          />
          {takesPaths(item) && <PathsField value={paths} onChange={setPaths} />}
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
      {!editing && <AppliesTo paths={item.paths} />}
      {use && !editing && <p className="note-use">{use}</p>}
      {item.quote && !editing && <p className="quote">“{item.quote}”</p>}
      {record && !editing && <p className="note-record">{record}</p>}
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
          <button
            onClick={() => {
              setText(item.text);
              setPaths(pathsText(item.paths));
              setEditing(true);
            }}
          >
            Correct
          </button>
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
