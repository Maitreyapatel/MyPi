// A project's page (0.29, `#/p/<scope>`): its name, how it syncs, and four tabs. Overview says
// what goes on, Work lists its runs and sessions, Knowledge has its notes (until 0.29 they were
// under Memories) and from 0.30 what its runs tried, and Settings has its name, folder, sync and
// merging.
import { useEffect } from 'react';
import type { PageTarget, ProjectTab } from '@mypi/shared';
import { useHub } from '../memories/ProjectView.js';
import { href, replacePage } from '../routes.js';
import { projectSync } from '../sync.js';
import { useCloud } from '../today/cloud.js';
import { BeingSetUp, WorkList } from '../work/Work.js';
import { KnowledgeTab } from './KnowledgeTab.js';
import { Overview } from './Overview.js';
import { useMap } from './Projects.js';
import { ProjectSettings } from './ProjectSettings.js';

type Route = Extract<PageTarget, { page: 'project-page' }>;
const TABS: readonly [ProjectTab | undefined, string][] = [
  [undefined, 'Overview'],
  ['work', 'Work'],
  ['knowledge', 'Knowledge'],
  ['settings', 'Settings'],
];
export function ProjectPage({ route }: { route: Route }) {
  const { hub, error, reload } = useHub(route.scope, true);
  const { map } = useMap();
  const { cloud } = useCloud();
  // An old id (merged since) shows the project its notes moved into, at that project's address.
  const moved = hub && hub.scope !== route.scope ? hub.scope : null;
  useEffect(() => {
    if (moved) replacePage({ ...route, scope: moved });
  }, [moved, route]);
  if (!hub)
    return error ? (
      <section className="project">
        <p className="notice warn">
          {error} <a href={href({ page: 'projects' })}>All projects</a>
        </p>
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );
  const { page: _page, scope: _scope, tab, topic, show, from, ...choice } = route;
  const sync = projectSync(hub, cloud);
  return (
    <section className="project">
      <header className="project-head">
        <h1>{hub.name}</h1>
        <p className="project-sub">
          <span>{sync.line}</span>
          {(hub.root ?? hub.remote) && <span className="path">{hub.root ?? hub.remote}</span>}
          {hub.missing && <span className="badge warn">folder not found</span>}
        </p>
        <nav className="tabs" aria-label="Project pages">
          {TABS.map(([name, label]) => (
            <a
              key={label}
              href={href({ page: 'project-page', scope: hub.scope, ...(name && { tab: name }) })}
              aria-current={tab === name ? 'page' : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
      </header>
      {!tab && <Overview hub={hub} map={map} />}
      {tab === 'work' && (
        <div className="work">
          <BeingSetUp repo={hub.root} />
          <WorkList
            choice={choice}
            onChoice={(next) =>
              replacePage({ page: 'project-page', scope: hub.scope, tab: 'work', ...next })
            }
            scope={hub.scope}
            root={hub.root}
            empty={<p className="empty">No runs or sessions in this project yet.</p>}
          />
        </div>
      )}
      {tab === 'knowledge' && (
        <KnowledgeTab
          hub={hub}
          topic={topic}
          choice={{ ...(show && { show }), ...(from && { from }) }}
          onChoice={(next) =>
            replacePage({
              page: 'project-page',
              scope: hub.scope,
              tab: 'knowledge',
              ...(topic && { topic }),
              ...next,
            })
          }
          reload={reload}
        />
      )}
      {tab === 'settings' && <ProjectSettings hub={hub} map={map} sync={sync} />}
    </section>
  );
}
