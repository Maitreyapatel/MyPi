// The repository of a new run: the ones MyPi knows as buttons, and a folder field for any other.
// The new-run form and the first-run page (0.32) share it.
import { useState } from 'react';

export interface Repo {
  root: string;
  name: string;
  /** The specs in it, by name. */
  specs: string[];
}
export function RepoPicker({
  repos,
  chosen,
  onPick,
  refused,
}: {
  repos: Repo[];
  /** The repository in use, as the computer named it. */
  chosen: string | null;
  onPick: (root: string) => void;
  /** Why the folder cannot be used, said beside it. */
  refused: string;
}) {
  const [folder, setFolder] = useState('');
  return (
    <>
      {repos.length > 0 && (
        <div className="row">
          {repos.map((r) => (
            <button
              key={r.root}
              aria-pressed={chosen === r.root}
              onClick={() => onPick(r.root)}
              title={r.root}
            >
              {r.name}
              {r.specs.length ? <span className="count">{r.specs.length}</span> : null}
            </button>
          ))}
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (folder.trim()) onPick(folder.trim());
        }}
      >
        <input
          type="text"
          className="grow"
          aria-label="A folder with a git repository"
          placeholder="/path/to/a/git/repo"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
        <button>Use this folder</button>
      </form>
      {chosen && <p className="muted small">Using {chosen}</p>}
      {refused && <p className="notice error small">{refused}</p>}
    </>
  );
}
