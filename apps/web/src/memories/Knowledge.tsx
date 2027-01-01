// Knowledge (0.30, `#/knowledge`): the notes about you in a few lines, every project with its notes
// and a dot for its state, a search of every note, and what was learned this week. The rail's
// Knowledge opens here; the notes themselves are on the pages it leads to.
import { useCallback, useEffect, useState } from 'react';
import type { MemoryItem, MemoryMap, TriedFinding } from '@mypi/shared';
import { toneOf } from '../../../../packages/shared/src/words.js';
import { api } from '../api.js';
import { Inline } from '../markdown.js';
import { useMap } from '../project/Projects.js';
import { href } from '../routes.js';
import { pageFrame, projectStates } from '../shell/local.js';
import { onEvent, useStore } from '../store.js';
import { inATeam } from '../sync.js';
import { useCloud } from '../today/cloud.js';
import { ago } from '../util.js';

const DAY = 86_400_000;
/** "Learned this week" lists this many; History has every change. */
const MOST = 12;
/** The notes about you shown here; the rest are a click away. */
const FEW = 3;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A note added or changed this week, or a finding with an attempt this week. */
interface Learned {
  key: string;
  at: number;
  href: string;
  /** Its kind, as a badge: the note's type, or "dead end" or "kept". */
  tag: string;
  tone: string;
  text: string;
  /** The project it is in, or "about you". */
  where: string;
  said: string;
}
/** Read again a moment after something changes, never more often. */
function useAgain(load: () => void, starts: (type: string) => boolean, wait: number) {
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!starts(e.type)) return;
      clearTimeout(timer);
      timer = setTimeout(load, wait);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load, starts, wait]);
}
const noteEvent = (type: string) => type.startsWith('memory.');
const runEvent = (type: string) => type.startsWith('research.') || type === 'team.changed';
/**
 * What was learned in the last seven days, newest first: the notes added or changed, and the
 * findings of every project with an attempt measured then.
 */
function useLearned(map: MemoryMap | null): Learned[] | null {
  const [notes, setNotes] = useState<MemoryItem[] | null>(null);
  const [found, setFound] = useState<{ scope: string; f: TriedFinding }[] | null>(null);
  const [since] = useState(() => Date.now() - 7 * DAY);
  const loadNotes = useCallback(
    () =>
      void api<MemoryItem[]>('memory/list', { everywhere: true, limit: 300 }).then(
        // A note a run built from its numbers is listed as that run's finding, so it is left out.
        (items) => setNotes(items.filter((item) => item.updated >= since && !item.measured)),
        () => setNotes([]),
      ),
    [since],
  );
  useAgain(loadNotes, noteEvent, 300);
  // Every project, the hidden ones too: a project with runs and no notes yet is one of them.
  const projects = map ? [...map.projects, ...map.hidden] : [];
  // The list of projects, not each change of the map, decides what to ask.
  const scopes = map ? projects.map((p) => p.scope).join('\n') : null;
  const loadFound = useCallback(() => {
    if (scopes === null) return;
    void Promise.all(
      (scopes ? scopes.split('\n') : []).map((scope) =>
        api<{ findings: TriedFinding[] }>('research/tried', { project: scope }).then(
          (r) => r.findings.filter((f) => f.at >= since).map((f) => ({ scope, f })),
          // A computer without the record of what was tried: its notes still show.
          () => [],
        ),
      ),
    ).then((all) => setFound(all.flat()));
  }, [scopes, since]);
  useAgain(loadFound, runEvent, 1500);
  if (!notes || !found) return null;
  const names = new Map(projects.map((p) => [p.scope, p.name]));
  return [
    ...notes.map(
      (item): Learned => ({
        key: `note:${item.id}`,
        at: item.updated,
        href: href({ page: 'note', id: item.id }),
        tag: item.type,
        tone: item.type,
        text: item.text,
        where:
          item.kind === 'profile'
            ? 'about you'
            : (item.projectName ?? names.get(item.project ?? '') ?? 'a project'),
        said: item.created >= since ? `added ${ago(item.created)}` : `changed ${ago(item.updated)}`,
      }),
    ),
    ...found.map(
      ({ scope, f }): Learned => ({
        key: `tried:${scope}:${f.cause}`,
        at: f.at,
        href: href({ page: 'project-page', scope, tab: 'knowledge', show: 'tried' }),
        tag: f.deadEnd ? 'dead end' : f.kept ? 'kept' : 'tried',
        tone: f.kept && !f.deadEnd ? 'good' : '',
        text: f.cause,
        where: names.get(scope) ?? 'a project',
        said: `${plural(f.rows.length, 'attempt')} · ${ago(f.at)}`,
      }),
    ),
  ].sort((a, b) => b.at - a.at);
}
export function KnowledgePage() {
  const { map, error } = useMap();
  const learned = useLearned(map);
  const tasks = useStore((s) => s.tasks);
  const today = useStore((s) => s.today);
  const { cloud } = useCloud();
  const [query, setQuery] = useState('');
  if (!map)
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  // Where the page around MyPi keeps teams (MyPi Cloud), their handbooks are there too.
  const team = !pageFrame().team && !!cloud && inATeam(cloud);
  const stateOf = projectStates({ tasks, today });
  const you = map.profile;
  return (
    <section className="knowledge">
      <header className="today-head">
        <h1>Knowledge</h1>
        <p className="muted">
          What MyPi learned from your sessions and runs, and what you told it. Agents get it when it
          fits.
        </p>
      </header>
      <form
        className="knowledge-search"
        role="search"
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
        <button>Search</button>
      </form>
      <nav className="knowledge-links small" aria-label="Every note">
        <a href={href({ page: 'all' })}>All notes</a>
        <a href={href({ page: 'all', review: true })}>Needs a look</a>
        <a href={href({ page: 'history' })}>History</a>
        <a href={href({ page: 'import' })}>Import past conversations</a>
        {team && <a href={href({ page: 'handbook' })}>Team handbook</a>}
      </nav>
      <div className="knowledge-grid">
        <section className="today-part knowledge-you" aria-labelledby="knowledge-you">
          <h2 id="knowledge-you">
            <a href={href({ page: 'project', scope: 'profile' })}>About you</a>
            <span className="count">{you.notes}</span>
          </h2>
          {you.summary.length > 0 ? (
            <ul className="paper summary">
              {you.summary.slice(0, FEW).map((line, i) => (
                <li key={i}>
                  <Inline text={line.text} />
                </li>
              ))}
            </ul>
          ) : you.notes > 0 ? (
            <p>
              {plural(you.notes, 'note')} about you, true in every project.{' '}
              <a href={href({ page: 'project', scope: 'profile' })}>Read them</a>
            </p>
          ) : (
            <p className="muted">
              Nothing about you yet. Tell an agent how you like to work, and MyPi keeps it here.
            </p>
          )}
        </section>
        <section className="today-part knowledge-learned" aria-labelledby="knowledge-learned">
          <h2 id="knowledge-learned">Learned this week</h2>
          {!learned ? (
            <p className="muted">Reading…</p>
          ) : learned.length ? (
            <>
              <ul className="learned">
                {learned.slice(0, MOST).map((item) => (
                  <li key={item.key}>
                    <a href={item.href}>
                      <span className={`badge ${item.tone}`}>{item.tag}</span>
                      <span className="learned-text">{item.text}</span>
                      <span className="small muted">
                        {item.where} · {item.said}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              {learned.length > MOST && (
                <p className="small muted">
                  {learned.length - MOST} more this week.{' '}
                  <a href={href({ page: 'history' })}>See every change in History</a>
                </p>
              )}
            </>
          ) : (
            <p className="muted">
              Nothing new this week. Notes from your sessions and what runs measure show up here.
            </p>
          )}
        </section>
        <section className="today-part knowledge-projects" aria-labelledby="knowledge-projects">
          <h2 id="knowledge-projects">Projects</h2>
          {map.projects.length ? (
            <ul className="knowledge-project-rows">
              {map.projects.map((p) => {
                const state = stateOf(p);
                return (
                  <li key={p.scope}>
                    <a href={href({ page: 'project-page', scope: p.scope, tab: 'knowledge' })}>
                      <span
                        className={`shell-dot${state ? ` ${toneOf(state)}` : ''}${state === 'needs you' ? ' needs' : ''}`}
                        title={state}
                        aria-hidden="true"
                      />
                      <span className="grow">{p.name}</span>
                      {state && <span className="sr-only">{state}</span>}
                      <span className="count" title={plural(p.notes, 'note')}>
                        {p.notes}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">
              No projects yet. MyPi adds one when you work with an agent in a folder.
            </p>
          )}
          {map.hidden.length > 0 && (
            <p className="small">
              <a href={href({ page: 'projects' })}>All projects</a>
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
