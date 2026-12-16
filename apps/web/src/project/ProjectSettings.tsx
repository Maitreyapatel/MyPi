// A project's Settings (0.29): its name, its folder, how it syncs, and merging it with another.
// Rename and merge moved here from Memories; they work as they did.
import { useState } from 'react';
import type { MemoryMap, ProjectHub } from '@mypi/shared';
import { host } from '../host.js';
import { changeProject } from '../memories/ProjectView.js';
import { href } from '../routes.js';
import type { ProjectSync } from '../sync.js';
import { Suggestions } from './Suggestions.js';

function Name({ hub }: { hub: ProjectHub }) {
  const [name, setName] = useState(hub.name);
  const changed = name.trim() !== '' && name.trim() !== hub.name;
  return (
    <form
      className="setting"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) void changeProject({ action: 'rename', scope: hub.scope, name: name.trim() });
      }}
    >
      <span>
        <label htmlFor="project-name">
          <strong>Name</strong>
        </label>
        <span className="muted small">What MyPi calls it, on every page.</span>
      </span>
      <div className="row project-name">
        <input
          id="project-name"
          type="text"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="primary" disabled={!changed}>
          Rename
        </button>
      </div>
    </form>
  );
}
export function ProjectSettings({
  hub,
  map,
  sync,
}: {
  hub: ProjectHub;
  map: MemoryMap | null;
  sync: ProjectSync;
}) {
  const change = host().can('memory/project/change');
  const others = (map?.projects ?? []).filter((p) => p.scope !== hub.scope);
  return (
    <div className="settings project-settings">
      <h2>Project</h2>
      {change ? (
        <Name key={hub.name} hub={hub} />
      ) : (
        <div className="setting">
          <span>
            <strong>Name</strong>
            <span className="muted small">{hub.name}</span>
          </span>
        </div>
      )}
      <div className="setting">
        <span>
          <strong>Folder</strong>
          <span className="muted small path">
            {hub.root ?? 'No folder on this computer.'}
            {hub.missing ? ' The folder was not found: it was moved or deleted.' : ''}
          </span>
          {hub.remote && <span className="muted small path">Git address: {hub.remote}</span>}
        </span>
      </div>
      <h2>Sync</h2>
      <div className="setting">
        <span>
          <strong>{sync.line}</strong>
          <span className="muted small">
            {sync.text} <a href={href({ page: 'settings' })}>Choose what syncs</a>
          </span>
        </span>
        {sync.cloud && (
          <a className="button" href={sync.cloud} target="_blank" rel="noreferrer">
            Open its cloud page
          </a>
        )}
      </div>
      {change && (
        <>
          <h2>Merge</h2>
          {map && <Suggestions map={map} only={hub.scope} />}
          <div className="setting">
            <span>
              <strong>Merge into another project</strong>
              <span className="muted small">
                Its notes, sessions and runs move there. You can undo it right after.
              </span>
            </span>
            <select
              aria-label="Merge into another project"
              value=""
              disabled={!others.length}
              onChange={(e) => {
                const into = e.target.value;
                if (!into) return;
                void changeProject({ action: 'merge', from: hub.scope, into }).then(
                  () => (location.hash = href({ page: 'project-page', scope: into })),
                );
              }}
            >
              <option value="">{others.length ? 'Merge into…' : 'No other project'}</option>
              {others.map((p) => (
                <option key={p.scope} value={p.scope}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
    </div>
  );
}
