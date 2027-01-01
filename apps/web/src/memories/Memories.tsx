import { useCallback, useEffect, useState } from 'react';
import type { MemoryItem, MemoryMap, PageTarget, ScopeView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { pageFrame } from '../shell/local.js';
import { onEvent } from '../store.js';
import { inATeam } from '../sync.js';
import { useCloud } from '../today/cloud.js';
import { HandbookPage } from './Handbook.js';
import { History } from './History.js';
import { ImportPage } from './Import.js';
import { NoteRow } from './NoteRow.js';
import { ProjectView } from './ProjectView.js';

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
/** A link to one note opens the notes it is among, with the note highlighted. */
function NotePage({ id }: { id: number }) {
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
  return <ProjectView scope={item.project ?? 'profile'} highlight={id} />;
}
/**
 * The parts of Knowledge: the notes about you, every note, search and history, with a list of them
 * beside. Knowledge's own page (`#/knowledge`, 0.30) leads here. A project's notes are the
 * Knowledge tab of its own page (0.29); the list here leads to them. In a team, the team's
 * handbook and "Who knows about…" too (until 0.29 they were on the Team page).
 */
export function MemoriesPage({ route }: { route: PageTarget }) {
  const [map, setMap] = useState<MemoryMap | null>(null);
  const [query, setQuery] = useState(route.page === 'search' ? route.query : '');
  const { cloud } = useCloud();
  // Where the page around MyPi keeps teams (MyPi Cloud), their handbooks are there too.
  const team = !pageFrame().team && !!cloud && inATeam(cloud);
  const load = useCallback(() => void api<MemoryMap>('memory/map').then(setMap, () => {}), []);
  useEffect(() => {
    load();
    return onEvent((e) => e.type.startsWith('memory.') && load());
  }, [load]);
  if (!map) return <p className="muted">Loading…</p>;
  const about = route.page === 'project';
  const project = (p: ScopeView) => (
    <a key={p.scope} href={href({ page: 'project-page', scope: p.scope, tab: 'knowledge' })}>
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
        <nav aria-label="Knowledge">
          <a href={href({ page: 'knowledge' })}>Overview</a>
          <a
            href={href({ page: 'project', scope: 'profile' })}
            aria-current={about ? 'page' : undefined}
          >
            <span className="grow">{map.profile.name}</span>
            <span className="count">{map.profile.notes}</span>
          </a>
          {(team || route.page === 'handbook') && (
            <a
              href={href({ page: 'handbook' })}
              aria-current={route.page === 'handbook' ? 'page' : undefined}
            >
              Team handbook
            </a>
          )}
          <a href={href({ page: 'all' })} aria-current={route.page === 'all' ? 'page' : undefined}>
            All notes
          </a>
          <a
            href={href({ page: 'history' })}
            aria-current={route.page === 'history' ? 'page' : undefined}
          >
            History
          </a>
          <a
            href={href({ page: 'import' })}
            aria-current={route.page === 'import' ? 'page' : undefined}
          >
            Import
          </a>
          {map.projects.length > 0 && (
            <>
              <hr />
              <h2 className="mem-label">Notes by project</h2>
              {map.projects.map(project)}
              <a className="small" href={href({ page: 'projects' })}>
                All projects
              </a>
            </>
          )}
        </nav>
      </aside>
      <div className="mem-main">
        {about && (
          <ProjectView
            key="profile"
            scope="profile"
            topic={route.page === 'project' ? route.topic : undefined}
          />
        )}
        {route.page === 'note' && <NotePage key={route.id} id={route.id} />}
        {route.page === 'search' && <Notes key={route.query} query={route.query} />}
        {route.page === 'all' && (
          <Notes key={route.review ? 'review' : 'all'} query={null} review={!!route.review} />
        )}
        {route.page === 'history' && <History tab={route.tab} />}
        {route.page === 'handbook' && <HandbookPage />}
        {route.page === 'import' && <ImportPage />}
      </div>
    </div>
  );
}
