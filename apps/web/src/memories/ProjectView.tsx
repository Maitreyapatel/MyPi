import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { MemoryItem, ProjectHub, TopicView } from '@mypi/shared';
import { api } from '../api.js';
import { Inline } from '../markdown.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { inATeam } from '../sync.js';
import { toast, undoable } from '../ui/Toast.js';
import { useCloud } from '../useCloud.js';
import { ago } from '../util.js';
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
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** How many notes and topics there are, when they were last put in order, and "Organize now". */
function Organize({
  hub,
  reload,
  lead,
}: {
  hub: ProjectHub;
  reload: () => void;
  lead?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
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
    <p className="note-meta notes-line">
      <span>
        {lead}
        {lead ? ' · ' : ''}
        {plural(hub.notes, 'note')} · {plural(hub.topics.length, 'topic')} ·{' '}
        {hub.curatedAt ? `organized ${ago(hub.curatedAt)}` : 'not organized yet'}
      </span>
      <button className="small" disabled={busy} onClick={() => void organize()}>
        Organize now
      </button>
    </p>
  );
}
/**
 * The notes of one project, or the notes about you: the summary, then each topic with its notes.
 * A project's page shows them as its Knowledge tab; Knowledge shows the ones about you.
 */
export function ProjectNotes(props: {
  hub: ProjectHub;
  topic?: number | undefined;
  highlight?: number | undefined;
  reload: () => void;
  /** Said before the counts: whose notes these are, where the page does not say it. */
  lead?: ReactNode;
  /** Only the notes this keeps (a project's Knowledge filters, 0.30); then no summary. */
  keep?: ((item: MemoryItem) => boolean) | undefined;
  /** Said when `keep` leaves no note. */
  none?: ReactNode;
}) {
  const { hub, topic, highlight, reload, lead, keep, none } = props;
  useEffect(() => {
    if (highlight)
      document.getElementById(`note-${highlight}`)?.scrollIntoView({ block: 'center' });
  }, [hub, highlight]);
  const groups = (topic ? hub.groups.filter((g) => g.topic?.id === topic) : hub.groups)
    .map((g) => (keep ? { ...g, notes: g.notes.filter(keep) } : g))
    .filter((g) => !keep || g.notes.length > 0);
  return (
    <div className="project-notes">
      <Organize hub={hub} reload={reload} lead={lead} />
      {!topic && !keep && hub.summary.length > 0 && (
        <ul className="paper summary">
          {hub.summary.map((b, i) => (
            <li key={i}>
              <Inline text={b.text} />
            </li>
          ))}
        </ul>
      )}
      {hub.notes === 0 ? (
        <p className="empty">
          No notes yet. MyPi keeps what it learns from your sessions and runs here.
        </p>
      ) : (
        keep && groups.length === 0 && none
      )}
      {groups.map((g, n) => (
        <section key={g.topic?.id ?? 'unsorted'} className="topic">
          <span className="eyebrow">
            <span className="no">{n + 1}.</span>
          </span>
          {g.topic ? (
            <TopicHeader
              topic={keep ? { ...g.topic, count: g.notes.length } : g.topic}
              onSaved={reload}
            />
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
              onChange={reload}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
/**
 * A project (or the notes about you) as `memory/project` has it, read again when notes change;
 * with `runs`, also when a run changes its state (a project's page lists its runs).
 */
export function useHub(scope: string, runs = false) {
  const [hub, setHub] = useState<ProjectHub | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      api<ProjectHub>('memory/project', { scope }).then(
        (h) => {
          setHub(h);
          setError('');
        },
        (e: Error) => setError(e.message),
      ),
    [scope],
  );
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!e.type.startsWith('memory.') && !(runs && e.type === 'research.state')) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 150);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load, runs]);
  return { hub, error, reload: () => void load() };
}
/**
 * The notes about you, or a project's notes around one of them (a link to a note opens here with
 * the note marked). A project's own page has its notes as the Knowledge tab.
 */
export function ProjectView(props: {
  scope: string;
  topic?: number | undefined;
  highlight?: number | undefined;
}) {
  const { scope, topic, highlight } = props;
  const { hub, error, reload } = useHub(scope);
  const { cloud } = useCloud();
  if (!hub) return <p className="muted">{error || 'Loading…'}</p>;
  const project = hub.scope !== 'profile';
  return (
    <section>
      <h1>{hub.name}</h1>
      {/* 0.35: these notes stay yours. What teammates' answers may use is a page of its own. */}
      {!project && !!cloud?.server && inATeam(cloud) && (
        <p className="notice small">
          Your team does not see these notes. What your MyPi may tell teammates is on{' '}
          <a href={href({ page: 'your-mypi' })}>Your MyPi</a>.
        </p>
      )}
      <ProjectNotes
        hub={hub}
        topic={topic}
        highlight={highlight}
        reload={reload}
        lead={
          project ? (
            <a href={href({ page: 'project-page', scope: hub.scope })}>Open this project</a>
          ) : (
            'Notes about you, in every project'
          )
        }
      />
    </section>
  );
}
