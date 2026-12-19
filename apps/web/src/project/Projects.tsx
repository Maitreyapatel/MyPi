// All projects (0.29, `#/p`): every project MyPi knows on this computer as a plain list, each
// with its counts and a dot for its state. The rail's "All projects" leads here.
import { useCallback, useEffect, useState } from 'react';
import type { MemoryMap, ScopeView } from '@mypi/shared';
import { toneOf } from '../../../../packages/shared/src/words.js';
import { api } from '../api.js';
import { href } from '../routes.js';
import { projectStates } from '../shell/local.js';
import { onEvent, useStore } from '../store.js';
import { ago } from '../util.js';
import { Suggestions } from './Suggestions.js';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** The memory map, read again a moment after notes or runs change. */
export function useMap() {
  const [map, setMap] = useState<MemoryMap | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      void api<MemoryMap>('memory/map').then(
        (m) => {
          setMap(m);
          setError('');
        },
        (e: Error) => setError(e.message),
      ),
    [],
  );
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!e.type.startsWith('memory.') && e.type !== 'research.state') return;
      clearTimeout(timer);
      timer = setTimeout(load, 300);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load]);
  return { map, error };
}
export function ProjectsPage() {
  const { map, error } = useMap();
  const tasks = useStore((s) => s.tasks);
  const today = useStore((s) => s.today);
  const [hidden, setHidden] = useState(false);
  if (!map)
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  const stateOf = projectStates({ tasks, today });
  const row = (p: ScopeView) => {
    const state = stateOf(p);
    return (
      <li key={p.scope}>
        <a className="project-row" href={href({ page: 'project-page', scope: p.scope })}>
          <span
            className={`shell-dot${state ? ` ${toneOf(state)}` : ''}${state === 'needs you' ? ' needs' : ''}`}
            title={state}
            aria-hidden="true"
          />
          <span className="project-row-main">
            <strong>{p.name}</strong>
            {state && <span className="sr-only">{state}</span>}
            <span className="small muted">
              {p.root ?? p.remote ?? 'No folder'}
              {p.missing ? ' · folder not found' : ''}
            </span>
          </span>
          <span className="project-row-counts small muted">
            {plural(p.notes, 'note')} · {plural(p.runs, 'run')}
          </span>
          <span className="project-row-seen small muted">
            {p.lastSeen ? `active ${ago(p.lastSeen)}` : ''}
          </span>
        </a>
      </li>
    );
  };
  return (
    <section className="projects">
      <h1>Projects</h1>
      <Suggestions map={map} />
      {map.projects.length > 0 ? (
        <ul className="project-rows">{map.projects.map(row)}</ul>
      ) : (
        <div className="empty">
          <p>No projects yet.</p>
          <p>MyPi adds a project when you work with an agent in a folder, or start a run there.</p>
        </div>
      )}
      {map.hidden.length > 0 && (
        <>
          <p>
            <button className="link small" onClick={() => setHidden(!hidden)}>
              {hidden ? 'Hide' : 'Show'} {map.hidden.length} hidden (temporary, or runs only)
            </button>
          </p>
          {hidden && <ul className="project-rows">{map.hidden.map(row)}</ul>}
        </>
      )}
    </section>
  );
}
