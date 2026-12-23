// The Work list, drawn from rows (0.29): its filters in one row, then a row for each run, session
// or watch. Everything comes as props (no host, no store, no routes), so MyPi Cloud can draw the
// same list around its own rows.
import type { ReactNode } from 'react';
import type { SessionAgent, WorkFilter, WorkKind } from '@mypi/shared';
import { WordBadge, type StateWord } from '../words.js';
import { AGENT_NAME, ROW_KIND, STATE_WORDS, WORK_KINDS, type WorkRow } from './list.js';

/** What the filters are set to: the address's filters, and one project where the list has many. */
export type WorkChoice = WorkFilter & { project?: string };
/** Whether any filter is set. "Mine / Team" is no filter: it changes whose work the list shows. */
export const filtered = (choice: WorkChoice) =>
  !!(choice.kind || choice.agent || choice.state || choice.project);

/** The filters, in one row: kind, agent, state, project, and whose work it is. */
export function WorkFilters({
  choice,
  onChange,
  agents,
  projects,
  team = false,
  watches = false,
}: {
  choice: WorkChoice;
  onChange: (next: WorkChoice) => void;
  /** The agents the list has. With fewer than two there is nothing to choose. */
  agents: SessionAgent[];
  /** The projects the list has. Left out where the project is fixed (a project's own page). */
  projects?: { scope: string; name: string }[];
  /** Offer "Mine / Team": for a person in a team. */
  team?: boolean;
  /** The list has watches (0.31): offer them as a kind. A list without (MyPi Cloud's) leaves it out. */
  watches?: boolean;
}) {
  // A filter set to nothing leaves the choice (and so the address) without it.
  const set = (patch: Partial<Record<keyof WorkChoice, string>>) => {
    const next = { ...choice, ...patch } as Record<string, string | undefined>;
    for (const key of Object.keys(next)) if (!next[key]) delete next[key];
    onChange(next as WorkChoice);
  };
  const theirs = choice.who === 'team';
  return (
    <div className="work-filters" role="group" aria-label="Filters">
      <select
        aria-label="Kind"
        value={choice.kind ?? ''}
        onChange={(e) => set({ kind: e.target.value as WorkKind })}
      >
        <option value="">All kinds</option>
        {WORK_KINDS.filter(
          ([kind]) => kind !== 'watches' || watches || choice.kind === 'watches',
        ).map(([kind, label]) => (
          <option key={kind} value={kind}>
            {label}
          </option>
        ))}
      </select>
      {(agents.length > 1 || choice.agent) && (
        <select
          aria-label="Agent"
          value={choice.agent ?? ''}
          onChange={(e) => set({ agent: e.target.value as SessionAgent })}
        >
          <option value="">Any agent</option>
          {(Object.keys(AGENT_NAME) as SessionAgent[])
            .filter((agent) => agents.includes(agent) || agent === choice.agent)
            .map((agent) => (
              <option key={agent} value={agent}>
                {AGENT_NAME[agent]}
              </option>
            ))}
        </select>
      )}
      <select
        aria-label="State"
        value={choice.state ?? ''}
        onChange={(e) => set({ state: e.target.value as StateWord })}
      >
        <option value="">Any state</option>
        {STATE_WORDS.map((word) => (
          <option key={word} value={word}>
            {word}
          </option>
        ))}
      </select>
      {projects && !theirs && (projects.length > 1 || choice.project) && (
        <select
          aria-label="Project"
          value={choice.project ?? ''}
          onChange={(e) => set({ project: e.target.value })}
        >
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.scope} value={p.scope}>
              {p.name}
            </option>
          ))}
          {/* A project from the address that has no row here still reads as chosen. */}
          {choice.project && !projects.some((p) => p.scope === choice.project) && (
            <option value={choice.project}>This project</option>
          )}
        </select>
      )}
      {team && (
        <div className="segmented" role="radiogroup" aria-label="Whose work">
          <button role="radio" aria-checked={!theirs} onClick={() => set({ who: '' })}>
            Mine
          </button>
          <button
            role="radio"
            aria-checked={theirs}
            onClick={() => set({ who: 'team', project: '' })}
          >
            Team
          </button>
        </div>
      )}
      {filtered(choice) && (
        <button className="link small" onClick={() => onChange(theirs ? { who: 'team' } : {})}>
          Clear filters
        </button>
      )}
    </div>
  );
}
/**
 * The rows: what it is and how far it got, then its kind, project and agent, and its state.
 * `fixed` leaves the project out, where every row is in the one project. A row with no page is
 * not a link. `more` adds what can be done with a row, under it (a teammate's run: a comment).
 */
export function WorkRows({
  rows,
  fixed = false,
  more,
}: {
  rows: WorkRow[];
  fixed?: boolean;
  more?: (row: WorkRow) => ReactNode;
}) {
  return (
    <ul className={`work-rows${fixed ? ' in-project' : ''}`}>
      {rows.map((row) => {
        const parts = (
          <>
            <span className="work-main">
              <strong>{row.title}</strong>
              <span className="small muted">
                {[row.by, row.asked, row.progress].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="work-meta">
              <span className="tag">{ROW_KIND[row.kind]}</span>
              {!fixed && <span className="work-project">{row.project?.name}</span>}
              <span className="work-agent">{row.agent && AGENT_NAME[row.agent]}</span>
            </span>
            <WordBadge word={row.word} />
          </>
        );
        const extra = more?.(row);
        return (
          <li key={row.id}>
            {row.href ? (
              <a className="work-row" href={row.href}>
                {parts}
              </a>
            ) : (
              <div className="work-row">{parts}</div>
            )}
            {extra && <div className="work-more">{extra}</div>}
          </li>
        );
      })}
    </ul>
  );
}
