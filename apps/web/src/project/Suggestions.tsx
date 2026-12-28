// Two projects that look like one (0.29: moved here from Memories): merge them, or keep them
// apart. The list of projects shows every pair; a project's page shows the pairs it is in.
import { useState } from 'react';
import type { MemoryMap } from '@mypi/shared';
import { api } from '../api.js';
import { changeProject } from '../memories/ProjectView.js';

/** What a merge gives to a team (`team/merge/preview`). No team: both projects are yours alone. */
interface Gives {
  team: string | null;
  groups?: { shared: { id: number; text: string }[]; private: unknown[] };
  print?: string;
}
function Given({ to, groups }: { to: string; groups: Gives['groups'] }) {
  const notes = groups?.shared ?? [];
  if (!notes.length) return <> No note of yours goes to {to}.</>;
  return (
    <>
      {' '}
      {to} gets {notes.length === 1 ? 'this note' : `these ${notes.length} notes`}:
      {/* All of them, however many: this is what the person says yes to. */}
      <ul className="read-first" tabIndex={0}>
        {notes.map((n) => (
          <li key={n.id}>{n.text}</li>
        ))}
      </ul>
    </>
  );
}

export function Suggestions({ map, only }: { map: MemoryMap; only?: string }) {
  const known = [...map.projects, ...map.hidden];
  const name = (scope: string) => known.find((p) => p.scope === scope)?.name ?? scope;
  // Merging two projects that sync can't be undone (0.25): the first click asks. Into a team's project your notes go
  // to the team, so the question has the list of them (0.35.7), as `mypi team share` has.
  const [asking, setAsking] = useState<string | null>(null);
  const [gives, setGives] = useState<Gives | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = (from: string, into: string, why: string | null = null) => {
    setProblem(why);
    void api<Gives>('team/merge/preview', { from, into }).then(
      (found) => {
        setGives(found);
        setAsking(`${from}|${into}`);
      },
      (e: Error) => {
        setAsking(`${from}|${into}`);
        setProblem(e.message);
      },
    );
  };
  const mergeSynced = (from: string, into: string) =>
    api<{ text: string }>('team/merge', {
      from,
      into,
      ...(gives?.print ? { print: gives.print } : {}),
    }).then(
      () => setAsking(null),
      // Other notes would go by now than were read: nothing went, and here is the new list.
      (e: Error) => (gives?.team ? ask(from, into, e.message) : setProblem(e.message)),
    );
  const pairs = only
    ? map.suggestions.filter((s) => s.from === only || s.into === only)
    : map.suggestions;
  return (
    <>
      {pairs.map((s) => {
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
              {asking === key && gives?.team ? <Given to={gives.team} groups={gives.groups} /> : ''}
              {asking === key && problem ? ` ${problem}` : ''}
            </span>
            <span className="row">
              {asking === key ? (
                <>
                  <button
                    className="primary small"
                    onClick={() => void mergeSynced(s.from, s.into)}
                  >
                    {gives?.team ? `Merge and share with ${gives.team}` : 'Merge them'}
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
                        ? ask(s.from, s.into)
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
