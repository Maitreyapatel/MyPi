import { useCallback, useEffect, useState } from 'react';
import type { MemoryItem, MemoryMap, PageTarget, ScopeView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { History } from './History.js';
import { NoteRow } from './NoteRow.js';
import { changeProject, ProjectView } from './ProjectView.js';

/** Notes in a list, grouped by project when they come from several. */
function NoteList({ items, reload }: { items: MemoryItem[]; reload: () => void }) {
  if (!items.length) return <p className="empty">No notes here.</p>;
  return (
    <>
      {items.map((item) => (
        <NoteRow key={`${item.id}-${item.updated}`} item={item} showProject onChange={reload} />
      ))}
    </>
  );
}
/**
 * Search everything (ranked, also by meaning), or list all notes with retired ones on request.
 * `review` starts with only the notes flagged for a look (Today's link).
 */
function Notes({ query, review: flagged = false }: { query: string | null; review?: boolean }) {
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [retired, setRetired] = useState(false);
  const [review, setReview] = useState(flagged);
  const load = useCallback(() => {
    const request =
      query === null
        ? api<MemoryItem[]>('memory/list', {
            all: retired && !review,
            review,
            everywhere: true,
            limit: 1000,
          })
        : api<{ items: MemoryItem[] }>('memory/search', { query, limit: 60 }).then((r) => r.items);
    void request.then(setItems, () => setItems([]));
  }, [query, retired, review]);
  useEffect(() => {
    load();
    return onEvent((e) => e.type.startsWith('memory.') && load());
  }, [load]);
  return (
    <section>
      <h1>{query === null ? 'All notes' : `Notes about “${query}”`}</h1>
      {query === null && (
        <p className="row small">
          <label>
            <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />{' '}
            Needs review
          </label>
          <label>
            <input
              type="checkbox"
              checked={retired}
              onChange={(e) => setRetired(e.target.checked)}
            />{' '}
            Show retired
          </label>
        </p>
      )}
      {review && (
        <p className="muted small">
          Once a day MyPi flags notes that may conflict with a newer note, facts or decisions nobody
          used for two months, and notes naming files that are gone. Until you choose, they are
          recalled lower.
        </p>
      )}
      {items ? <NoteList items={items} reload={load} /> : <p className="muted">Loading…</p>}
    </section>
  );
}
/** A link to one note opens its project with the note highlighted. */
function NotePage({ id, map }: { id: number; map: MemoryMap }) {
  const [item, setItem] = useState<MemoryItem | null | undefined>(undefined);
  useEffect(
    () => void api<MemoryItem>('memory/get', { id }).then(setItem, () => setItem(null)),
    [id],
  );
  if (item === undefined) return <p className="muted">Loading…</p>;
  if (item === null)
    return (
      <p className="notice warn">
        Note {id} was forgotten. Undo it from <a href={href({ page: 'history' })}>History</a>.
      </p>
    );
  if (item.status !== 'active' && item.status !== 'pinned')
    return <NoteList items={[item]} reload={() => setItem(undefined)} />;
  return <ProjectView scope={item.project ?? 'profile'} highlight={id} map={map} />;
}
function Suggestions({ map }: { map: MemoryMap }) {
  const name = (scope: string) => map.projects.find((p) => p.scope === scope)?.name ?? scope;
  // Merging two projects that sync can't be undone (0.25): the first click asks.
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mergeSynced = (from: string, into: string) =>
    api<{ text: string }>('team/merge', { from, into }).then(
      () => setAsking(null),
      (e: Error) => setProblem(e.message),
    );
  return (
    <>
      {map.suggestions.map((s) => {
        const key = `${s.from}|${s.into}`;
        return (
          <div key={key} className="notice warn row spread">
            <span>
              <strong>{name(s.from)}</strong> and <strong>{name(s.into)}</strong> look like one
              project: {s.why.toLowerCase()}
              {s.blocked ? ` ${s.blocked}` : ''}
              {asking === key
                ? ' Both sync, so they merge on your server too. That can’t be undone.'
                : ''}
              {asking === key && problem ? ` ${problem}` : ''}
            </span>
            <span className="row">
              {asking === key ? (
                <>
                  <button
                    className="primary small"
                    onClick={() => void mergeSynced(s.from, s.into)}
                  >
                    Merge them
                  </button>
                  <button className="small" onClick={() => setAsking(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="primary small"
                    disabled={!!s.blocked}
                    title={s.blocked}
                    onClick={() =>
                      s.synced
                        ? (setProblem(null), setAsking(key))
                        : void changeProject({ action: 'merge', from: s.from, into: s.into })
                    }
                  >
                    Merge into {name(s.into)}
                  </button>
                  <button
                    className="small"
                    onClick={() =>
                      void changeProject({ action: 'separate', from: s.from, into: s.into })
                    }
                  >
                    Keep separate
                  </button>
                </>
              )}
            </span>
          </div>
        );
      })}
    </>
  );
}
/** Memories: everything MyPi knows, by project. */
export function MemoriesPage({ route }: { route: PageTarget }) {
  const [map, setMap] = useState<MemoryMap | null>(null);
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState(route.page === 'search' ? route.query : '');
  const load = useCallback(() => void api<MemoryMap>('memory/map').then(setMap, () => {}), []);
  useEffect(() => {
    load();
    return onEvent((e) => e.type.startsWith('memory.') && load());
  }, [load]);
  if (!map) return <p className="muted">Loading…</p>;
  const scope =
    route.page === 'project'
      ? route.scope
      : route.page === 'memories'
        ? (map.projects[0]?.scope ?? 'profile')
        : null;
  const link = (p: ScopeView) => (
    <a
      key={p.scope}
      href={href({ page: 'project', scope: p.scope })}
      aria-current={scope === p.scope ? 'page' : undefined}
    >
      <span className="grow">{p.name}</span>
      <span className="count">{p.notes}</span>
    </a>
  );
  return (
    <div className="memories">
      <aside className="mem-list">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) location.hash = href({ page: 'search', query: query.trim() });
          }}
        >
          <input
            type="search"
            placeholder="Search all notes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search all notes"
          />
        </form>
        <nav aria-label="Projects">
          {link(map.profile)}
          {map.projects.map(link)}
          {map.hidden.length > 0 && (
            <button className="link small" onClick={() => setHidden(!hidden)}>
              {hidden ? 'Hide' : 'Show'} {map.hidden.length} hidden (temporary, or runs only)
            </button>
          )}
          {hidden && map.hidden.map(link)}
          <hr />
          <a href={href({ page: 'all' })} aria-current={route.page === 'all' ? 'page' : undefined}>
            All notes
          </a>
          <a
            href={href({ page: 'history' })}
            aria-current={route.page === 'history' ? 'page' : undefined}
          >
            History
          </a>
        </nav>
      </aside>
      <div className="mem-main">
        {(route.page === 'memories' || route.page === 'project') && <Suggestions map={map} />}
        {scope && (
          <ProjectView
            key={scope}
            scope={scope}
            topic={route.page === 'project' ? route.topic : undefined}
            map={map}
          />
        )}
        {route.page === 'note' && <NotePage key={route.id} id={route.id} map={map} />}
        {route.page === 'search' && <Notes key={route.query} query={route.query} />}
        {route.page === 'all' && (
          <Notes key={route.review ? 'review' : 'all'} query={null} review={!!route.review} />
        )}
        {route.page === 'history' && <History tab={route.tab} />}
      </div>
    </div>
  );
}
