// A project's Knowledge tab (0.29; filters 0.30): its notes by topic, or only one kind of them,
// or what its runs tried; from anyone, from you, or from teammates. The filters are in the
// address (`#/p/<scope>/knowledge?show=tried&from=team`), as Work's are.
import { useCallback, useEffect, useState } from 'react';
import type {
  KnowledgeFilter,
  KnowledgeShow,
  MemoryItem,
  ProjectHub,
  TriedFinding,
} from '@mypi/shared';
import { api } from '../api.js';
import { ProjectNotes } from '../memories/ProjectView.js';
import { href } from '../routes.js';
import { onEvent, useStore } from '../store.js';
import { narrowTried, triedByYou, TriedList } from './Tried.js';

/** The kinds the tab can show, in the order of its list. */
const SHOWS: readonly [KnowledgeShow, string][] = [
  ['how', 'How we work'],
  ['tried', 'What was tried'],
  ['commands', 'Commands'],
  ['review', 'Needs a look'],
];
/** How the project works: the notes that say what to do, not what is so. */
const HOW = new Set<string>(['preference', 'convention', 'decision']);
/** Whether a note is of the kind, and from whom, the filters choose. */
function keeps({ show, from }: KnowledgeFilter) {
  return (item: MemoryItem) =>
    (show === 'how'
      ? HOW.has(item.type)
      : show === 'commands'
        ? item.type === 'command'
        : show === 'review'
          ? !!item.review
          : true) &&
    // A teammate's note has its author; yours, from any of your computers, has none.
    (from === 'you' ? !item.author : from === 'team' ? !!item.author : true);
}
/** A project's record of what was tried, read again a moment after a run or a sync changes it. */
export function useTried(scope: string) {
  const [findings, setFindings] = useState<TriedFinding[] | null>(null);
  const load = useCallback(
    () =>
      void api<{ findings: TriedFinding[] }>('research/tried', { project: scope }).then(
        (r) => setFindings(r.findings),
        // A computer without the record (before 0.30) has nothing to show here.
        () => setFindings([]),
      ),
    [scope],
  );
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!e.type.startsWith('research.') && e.type !== 'team.changed') return;
      clearTimeout(timer);
      timer = setTimeout(load, 1500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load]);
  return findings;
}
/** What the project's runs tried, with the From filter, and a link to each run on this computer. */
function ProjectTried({ scope, from }: { scope: string; from?: KnowledgeFilter['from'] }) {
  const all = useTried(scope);
  const tasks = useStore((s) => s.tasks);
  if (!all) return <p className="muted">Loading…</p>;
  const findings = from ? narrowTried(all, (row) => (from === 'you') === triedByYou(row)) : all;
  return (
    <>
      <p className="muted small">
        Every attempt a run measured here, grouped by its cause. A new run reads the dead ends
        first, then the kept changes.
      </p>
      {findings.length ? (
        <TriedList
          findings={findings}
          runHref={(row) =>
            !row.origin && tasks.some((t) => t.id === row.task)
              ? href({ page: 'run', run: row.task, tab: 'attempts', item: String(row.n) })
              : undefined
          }
        />
      ) : (
        <p className="empty">
          {all.length
            ? 'Nothing tried here matches this filter.'
            : 'Nothing was tried here yet. Runs in this project fill this list as they measure attempts.'}
        </p>
      )}
    </>
  );
}
export function KnowledgeTab({
  hub,
  topic,
  choice,
  onChoice,
  reload,
}: {
  hub: ProjectHub;
  topic?: number | undefined;
  choice: KnowledgeFilter;
  onChoice: (next: KnowledgeFilter) => void;
  reload: () => void;
}) {
  const { show, from } = choice;
  const filtered = !!(show || from);
  // From whom matters where others write here: a team's project, or one with teammates' notes.
  const others =
    !!from ||
    (!!hub.sync && !hub.sync.personal) ||
    hub.groups.some((g) => g.notes.some((n) => n.author));
  // A filter set to nothing leaves the choice (and so the address) without it.
  const set = (patch: Partial<Record<keyof KnowledgeFilter, string>>) => {
    const next: Record<string, string | undefined> = { ...choice, ...patch };
    for (const key of Object.keys(next)) if (!next[key]) delete next[key];
    onChoice(next as KnowledgeFilter);
  };
  const clear = (
    <button className="link small" onClick={() => onChoice({})}>
      Clear filters
    </button>
  );
  const keep = keeps(choice);
  const shown = hub.groups
    .filter((g) => !topic || g.topic?.id === topic)
    .reduce((n, g) => n + g.notes.filter(keep).length, 0);
  return (
    <div className="project-knowledge">
      <div className="knowledge-filters" role="group" aria-label="Filters">
        <select
          aria-label="Kind"
          value={show ?? ''}
          onChange={(e) => set({ show: e.target.value })}
        >
          <option value="">All notes</option>
          {SHOWS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {others && (
          <select
            aria-label="From"
            value={from ?? ''}
            onChange={(e) => set({ from: e.target.value })}
          >
            <option value="">From anyone</option>
            <option value="you">From you</option>
            <option value="team">From teammates</option>
          </select>
        )}
        {filtered && clear}
      </div>
      {show === 'tried' ? (
        <ProjectTried scope={hub.scope} from={from} />
      ) : (
        <ProjectNotes
          hub={hub}
          topic={topic}
          reload={reload}
          {...(filtered && {
            keep,
            lead: `${shown} shown`,
            none: <p className="empty">No notes here match these filters. {clear}</p>,
          })}
        />
      )}
    </div>
  );
}
