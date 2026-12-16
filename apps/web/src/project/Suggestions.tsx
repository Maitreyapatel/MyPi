// Two projects that look like one (0.29: moved here from Memories): merge them, or keep them
// apart. The list of projects shows every pair; a project's page shows the pairs it is in.
import { useState } from 'react';
import type { MemoryMap } from '@mypi/shared';
import { api } from '../api.js';
import { changeProject } from '../memories/ProjectView.js';

export function Suggestions({ map, only }: { map: MemoryMap; only?: string }) {
  const known = [...map.projects, ...map.hidden];
  const name = (scope: string) => known.find((p) => p.scope === scope)?.name ?? scope;
  // Merging two projects that sync can't be undone (0.25): the first click asks.
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mergeSynced = (from: string, into: string) =>
    api<{ text: string }>('team/merge', { from, into }).then(
      () => setAsking(null),
      (e: Error) => setProblem(e.message),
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
