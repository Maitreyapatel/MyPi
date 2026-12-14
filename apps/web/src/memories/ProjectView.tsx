import { useCallback, useEffect, useState } from 'react';
import type { MemoryMap, ProjectHub, TopicView } from '@mypi/shared';
import { api } from '../api.js';
import { Inline } from '../markdown.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { toast, undoable } from '../ui/Toast.js';
import { ago, fmt } from '../util.js';
import { runState, WordBadge } from '../words.js';
import { NoteRow } from './NoteRow.js';

/** Merge, rename or keep two projects apart; the toast offers Undo. */
export const changeProject = (body: Record<string, unknown>) =>
  api<{ batch?: string; text: string }>('memory/project/change', body).then(
    (r) => undoable(r.text, r.batch),
    (e: Error) => toast(e.message),
  );
function TopicHeader({ topic, onSaved }: { topic: TopicView; onSaved: () => void }) {
  const [name, setName] = useState<string | null>(null);
  if (name !== null)
    return (
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void api('memory/topic/edit', { id: topic.id, name }).then(() => {
            setName(null);
            onSaved();
          });
        }}
      >
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary">Save</button>
        <button type="button" onClick={() => setName(null)}>
          Cancel
        </button>
      </form>
    );
  return (
    <h2 className="topic-name" id={`topic-${topic.id}`}>
      {topic.name} <span className="count">{topic.count}</span>
      <button className="link small" onClick={() => setName(topic.name)}>
        rename
      </button>
    </h2>
  );
}
function Header({ hub, map, reload }: { hub: ProjectHub; map: MemoryMap; reload: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const project = hub.scope !== 'profile';
  const organize = async () => {
    setBusy(true);
    toast('Organizing…');
    try {
      const r = await api<{ mode: string; reason?: string; topics: number }>('memory/curate', {
        scope: hub.scope,
        full: true,
      });
      toast(
        r.mode === 'skip' ? `Nothing to do: ${r.reason}.` : `Organized into ${r.topics} topics.`,
      );
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <header className="page-head">
      {name === null ? (
        <h1>{hub.name}</h1>
      ) : (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void changeProject({ action: 'rename', scope: hub.scope, name }).then(() =>
              setName(null),
            );
          }}
        >
          <input
            type="text"
            className="grow"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="primary">Rename</button>
          <button type="button" onClick={() => setName(null)}>
            Cancel
          </button>
        </form>
      )}
      <p className="note-meta">
        {hub.remote ?? hub.root ?? 'Notes about you, in every project'}
        {hub.missing && <span className="badge warn">folder not found</span>}
        <span>
          · {hub.notes} notes · {hub.topics.length} topics ·{' '}
          {hub.curatedAt ? `organized ${ago(hub.curatedAt)}` : 'not organized yet'}
        </span>
      </p>
      <div className="actions">
        <button disabled={busy} onClick={() => void organize()}>
          Organize now
        </button>
        {project && <button onClick={() => setName(hub.name)}>Rename</button>}
        {project && (
          <select
            aria-label="Merge into another project"
            value=""
            onChange={(e) =>
              e.target.value &&
              void changeProject({ action: 'merge', from: hub.scope, into: e.target.value }).then(
                () => (location.hash = href({ page: 'project', scope: e.target.value })),
              )
            }
          >
            <option value="">Merge into…</option>
            {map.projects
              .filter((p) => p.scope !== hub.scope)
              .map((p) => (
                <option key={p.scope} value={p.scope}>
                  {p.name}
                </option>
              ))}
          </select>
        )}
      </div>
    </header>
  );
}
/** One project (or notes about you): summary, research, topics with their notes, sessions. */
export function ProjectView(props: {
  scope: string;
  topic?: number | undefined;
  highlight?: number | undefined;
  map: MemoryMap;
}) {
  const { scope, topic, highlight, map } = props;
  const [hub, setHub] = useState<ProjectHub | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      api<ProjectHub>('memory/project', { scope }).then(
        (h) => {
          setHub(h);
          // An old project id (merged since) shows the project its notes moved into.
          if (h.scope !== scope)
            history.replaceState(null, '', href({ page: 'project', scope: h.scope }));
        },
        (e: Error) => setError(e.message),
      ),
    [scope],
  );
  useEffect(() => {
    void load();
    return onEvent((e) => e.type.startsWith('memory.') && void load());
  }, [load]);
  useEffect(() => {
    if (hub && highlight)
      document.getElementById(`note-${highlight}`)?.scrollIntoView({ block: 'center' });
  }, [hub, highlight]);
  if (!hub) return <p className="muted">{error || 'Loading…'}</p>;
  const groups = topic ? hub.groups.filter((g) => g.topic?.id === topic) : hub.groups;
  return (
    <section>
      <Header hub={hub} map={map} reload={() => void load()} />
      {!topic && hub.summary.length > 0 && (
        <ul className="paper summary">
          {hub.summary.map((b, i) => (
            <li key={i}>
              <Inline text={b.text} />
            </li>
          ))}
        </ul>
      )}
      {!topic && hub.research.length > 0 && (
        <div className="card">
          <h3>Research</h3>
          {hub.research.map((r) => (
            <p key={r.id}>
              <a href={href({ page: 'run', run: r.id })}>{r.name}</a>{' '}
              <WordBadge word={runState(r)} />{' '}
              {r.metricName && r.best !== null && (
                <span className="muted small">
                  {r.metricName} {fmt(r.baseline)} → {fmt(r.best)}
                </span>
              )}
            </p>
          ))}
          {hub.findings.slice(0, 6).map((f, i) => (
            <p key={i} className="small">
              {f.text}
            </p>
          ))}
        </div>
      )}
      {groups.map((g, n) => (
        <section key={g.topic?.id ?? 'unsorted'} className="topic">
          <span className="eyebrow">
            <span className="no">{n + 1}.</span>
          </span>
          {g.topic ? (
            <TopicHeader topic={g.topic} onSaved={() => void load()} />
          ) : (
            <h2 className="topic-name">
              Unsorted <span className="count">{g.notes.length}</span>
            </h2>
          )}
          {g.topic?.summary && (
            <p className="muted">
              <Inline text={g.topic.summary} />
            </p>
          )}
          {g.notes.map((item) => (
            <NoteRow
              key={`${item.id}-${item.updated}`}
              item={item}
              topics={hub.topics}
              highlight={item.id === highlight}
              onChange={() => void load()}
            />
          ))}
        </section>
      ))}
      {!topic && hub.episodes.length > 0 && (
        <section>
          <h2 className="topic-name">Recent sessions</h2>
          <ul className="plain">
            {hub.episodes.map((e) => (
              <li key={e.id}>
                <strong>{e.goal ?? 'Session'}</strong>{' '}
                <span className="muted small">{ago(e.ended ?? e.started)}</span>
                {e.nextStep && <div className="small muted">Next: {e.nextStep}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
