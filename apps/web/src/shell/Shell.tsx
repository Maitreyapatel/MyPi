// The frame around every page: a rail on the left (the places, the projects, then the computers,
// People, Team, Settings, Help and the account), the page, and a slot on the right for Ask MyPi. From 760px
// down (a phone) the rail gives way to a bar at the bottom, and More opens the rest in a sheet.
//
// It draws only what its model says: no host, no routes, no store. The local page builds the model
// from its store (local.ts); MyPi Cloud builds its own and draws this same component.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Logo } from '../ui/Logo.js';
import { toneOf } from '../words.js';
import type { ShellLink, ShellModel, ShellProject } from './model.js';

export type * from './model.js';

const page = (on: boolean | undefined) => (on ? ('page' as const) : undefined);
function Link({ link }: { link: ShellLink }) {
  return (
    <a href={link.href} aria-current={page(link.current)}>
      {link.label}
    </a>
  );
}
/** A count beside a place: what waits for the person (filled), or runs at work. */
function Count({ n, needs }: { n: number | undefined; needs?: boolean }) {
  if (!n) return null;
  return needs ? (
    <span className="count warn" title="Waiting for you">
      {n}
    </span>
  ) : (
    <span className="shell-note" title="Runs and sessions at work">
      {n} running
    </span>
  );
}
/** Today, Work (its research runs and sessions), Knowledge, then the app's own places. */
function Places({ model }: { model: ShellModel }) {
  const { places, current, chips } = model;
  const knowledge = current.place === 'knowledge';
  const work = places.work.href ?? places.work.runs;
  return (
    <nav className="shell-places" aria-label="Places">
      <ul>
        <li>
          <a href={places.today.href} aria-current={page(current.place === 'today')}>
            Today
            <Count n={places.today.needs} needs />
          </a>
        </li>
        <li>
          <a
            href={work}
            className={current.place === 'work' ? 'within' : undefined}
            aria-current={page(current.place === 'work' && !current.work)}
          >
            Work
            <Count n={chips.running} />
          </a>
          <ul>
            <li>
              <a href={places.work.runs} aria-current={page(current.work === 'runs')}>
                Research runs
              </a>
            </li>
            {places.work.sessions && (
              <li>
                <a href={places.work.sessions} aria-current={page(current.work === 'sessions')}>
                  Sessions
                </a>
              </li>
            )}
          </ul>
        </li>
        <li>
          <a
            href={places.knowledge.href}
            className={knowledge && current.project ? 'within' : undefined}
            aria-current={page(knowledge && !current.project)}
          >
            Knowledge
          </a>
        </li>
        {places.more?.map((link) => (
          <li key={link.href}>
            <Link link={link} />
          </li>
        ))}
      </ul>
    </nav>
  );
}
/** A lost connection, and learning with no model: small, and only while they last. */
function Chips({ chips }: { chips: ShellModel['chips'] }) {
  if (!chips.reconnecting && !chips.noModel) return null;
  return (
    <p className="shell-status">
      {chips.reconnecting && <span className="chip warn">reconnecting…</span>}
      {chips.noModel && (
        <a className="chip warn" href={chips.noModel.href} title="MyPi learns notes with a model">
          no model for learning
        </a>
      )}
    </p>
  );
}
function Project({ project, open }: { project: ShellProject; open: boolean }) {
  const state = project.state;
  return (
    <a href={project.href} aria-current={page(open)}>
      <span
        className={`shell-dot${state ? ` ${toneOf(state)}` : ''}${state === 'needs you' ? ' needs' : ''}`}
        title={state}
        aria-hidden="true"
      />
      <span className="shell-name">{project.name}</span>
      {state && <span className="sr-only">, {state}</span>}
    </a>
  );
}
/** The projects, then the foot: computers, People, Team, Settings, Help, anything else, the account. */
function Directory({ model }: { model: ShellModel }) {
  const { projects, footer } = model;
  const singles = [
    footer.people,
    footer.team,
    footer.settings,
    footer.docs,
    ...(footer.other ?? []),
  ].filter((link): link is ShellLink => !!link);
  return (
    <>
      {(projects.length > 0 || model.allProjects) && (
        <section className="shell-projects" aria-label="Projects">
          <h2 className="shell-label">Projects</h2>
          <ul>
            {projects.map((p) => (
              <li key={p.href}>
                <Project project={p} open={model.current.project === p.href} />
              </li>
            ))}
          </ul>
          {model.allProjects && (
            <a className="shell-all" href={model.allProjects}>
              All projects
            </a>
          )}
        </section>
      )}
      <div className="shell-foot">
        {!!footer.computers?.length && (
          <section aria-label="Computers">
            <h2 className="shell-label">Computers</h2>
            <ul>
              {footer.computers.map((c) => (
                <li key={c.href}>
                  <a href={c.href} aria-current={page(c.current)}>
                    <span
                      className={c.online ? 'shell-dot on' : 'shell-dot off'}
                      title={c.online ? 'online' : 'offline'}
                      aria-hidden="true"
                    />
                    <span className="shell-name">{c.label}</span>
                    <span className="sr-only">, {c.online ? 'online' : 'offline'}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
        <ul>
          {[...singles, ...(footer.account ? [footer.account] : [])].map((link) => (
            <li key={link.href}>
              <Link link={link} />
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
function AskButton({ model }: { model: ShellModel }) {
  if (!model.onAsk) return null;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <button className="shell-ask" aria-pressed={!!model.asking} onClick={model.onAsk}>
      Ask MyPi <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
    </button>
  );
}
const ICONS = {
  today: 'M4.5 6.5h15v13h-15zM4.5 10.5h15M9 4v4M15 4v4',
  work: 'M3 12h4l2.5-6 5 12 2.5-6h4',
  knowledge: 'M6 4.5h12v15H7.5A1.5 1.5 0 0 1 6 18zM6 18a1.5 1.5 0 0 1 1.5-1.5H18',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
};
function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
/** On a phone: Today, Work and Knowledge at the bottom, and More for the rest. */
function Tabs({ model, more, onMore }: { model: ShellModel; more: boolean; onMore: () => void }) {
  const { places, current, chips } = model;
  return (
    <nav className="shell-tabs" aria-label="Places">
      <a href={places.today.href} aria-current={page(current.place === 'today')}>
        <Icon d={ICONS.today} />
        Today
        <Count n={places.today.needs} needs />
      </a>
      <a href={places.work.href ?? places.work.runs} aria-current={page(current.place === 'work')}>
        <Icon d={ICONS.work} />
        Work
        {!!chips.running && <span className="sr-only">, {chips.running} running</span>}
      </a>
      <a href={places.knowledge.href} aria-current={page(current.place === 'knowledge')}>
        <Icon d={ICONS.knowledge} />
        Knowledge
      </a>
      <button
        type="button"
        className={!current.place ? 'on' : undefined}
        aria-haspopup="dialog"
        aria-expanded={more}
        onClick={onMore}
      >
        <Icon d={ICONS.more} />
        More
      </button>
    </nav>
  );
}
/** More, on a phone: Work's two parts, the app's own places, the projects and the foot. */
function Sheet({ model, onClose }: { model: ShellModel; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    // The sheet itself takes the focus, not its first button: a tap draws no ring, Tab goes on.
    if (!dialog.open) {
      dialog.showModal();
      dialog.focus();
    }
    addEventListener('hashchange', onClose);
    return () => removeEventListener('hashchange', onClose);
  }, [onClose]);
  const { places, current } = model;
  return (
    <dialog
      ref={ref}
      className="shell-sheet"
      aria-label="More"
      tabIndex={-1}
      onClose={onClose}
      // A tap outside the sheet, or on a link in it, closes it.
      onClick={(e) => {
        if (e.target === e.currentTarget || (e.target as Element).closest('a'))
          e.currentTarget.close();
      }}
    >
      <div className="shell-sheet-body">
        <div className="shell-sheet-head">
          <h2>More</h2>
          <button className="icon-btn" aria-label="Close" onClick={() => ref.current?.close()}>
            ×
          </button>
        </div>
        <ul className="shell-sheet-places">
          <li>
            <a href={places.work.runs} aria-current={page(current.work === 'runs')}>
              Research runs
            </a>
          </li>
          {places.work.sessions && (
            <li>
              <a href={places.work.sessions} aria-current={page(current.work === 'sessions')}>
                Sessions
              </a>
            </li>
          )}
          {places.more?.map((link) => (
            <li key={link.href}>
              <Link link={link} />
            </li>
          ))}
        </ul>
        <Directory model={model} />
      </div>
    </dialog>
  );
}
/** The shell around a page; `right` is the slot beside it (Ask MyPi). */
export function Shell({
  model,
  right,
  children,
}: {
  model: ShellModel;
  right?: ReactNode;
  children: ReactNode;
}) {
  const [more, setMore] = useState(false);
  const close = useCallback(() => setMore(false), []);
  return (
    <div className="app-shell">
      <header className="shell-side">
        <a className="shell-brand" href={model.brand.href}>
          <Logo />
          {model.brand.label ?? 'MyPi'}
        </a>
        <AskButton model={model} />
        <Places model={model} />
        <Chips chips={model.chips} />
        <div className="shell-dir">
          <Directory model={model} />
        </div>
      </header>
      <main className="main">{children}</main>
      {right}
      <Tabs model={model} more={more} onMore={() => setMore(true)} />
      {more && <Sheet model={model} onClose={close} />}
    </div>
  );
}
