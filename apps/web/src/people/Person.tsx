// A teammate (0.35, `#/people/<id>`): your threads with them, what they shared where you both read, the
// areas they know, and the box to ask their MyPi or to request work from them.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PersonView, ThreadItem } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { withCode } from '../today/GetStarted.js';
import { toast } from '../ui/Toast.js';
import { takesWords, whose } from './model.js';
import { AskForm, Mark, QuotedNote, ThreadRows, type AskWhat } from './parts.js';
import { threadHref, useTeamNews } from './People.js';
import { sentTyped, useTyped } from './typed.js';

/** Open a page and put the keyboard at its heading: what had it is gone. */
let headingNext = false;
export function goToPerson(person: string) {
  headingNext = true;
  location.hash = href({ page: 'person', person });
}
export const askKey = (person: string) => `ask:${person}`;
/** The threads shown at first. */
const LATEST = 8;

/** Ask their MyPi, or request work. What is typed stays until it was sent, also on another page. */
function AskBox({ person }: { person: PersonView }) {
  const { id, name } = person;
  const [typed, setTyped] = useTyped(askKey(id));
  const text = typed?.text ?? '';
  const [busy, setBusy] = useState<AskWhat['kind'] | null>(null);
  const [error, setError] = useState('');
  if (!host().can('threads/ask'))
    return <p className="notice small">This browser can read here. It cannot ask.</p>;
  const send = async ({ kind, team, project }: AskWhat) => {
    setBusy(kind);
    setError('');
    try {
      const { id: thread, sent } = await api<{ id: string; sent: boolean }>(
        kind === 'ask' ? 'threads/ask' : 'threads/request',
        {
          person: id,
          team,
          [kind === 'ask' ? 'question' : 'text']: text,
          ...(project ? { project } : {}),
        },
      );
      sentTyped(askKey(id), text);
      if (!sent) toast('It goes when your server answers.');
      location.hash = threadHref(thread);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };
  return (
    <AskForm
      name={name}
      teams={person.teams
        .filter((t) => t.on)
        .map((t) => ({
          ...t.team,
          projects: t.projects,
          work: t.work && host().can('threads/request'),
        }))}
      text={text}
      onText={(next) => setTyped(next ? { text: next } : null)}
      onSend={(what) => void send(what)}
      busy={busy}
      error={error && withCode(error)}
    />
  );
}
export function PersonPage({ id }: { id: string }) {
  const [person, setPerson] = useState<PersonView | null>(null);
  const [threads, setThreads] = useState<ThreadItem[] | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(() => {
    void Promise.all([
      api<PersonView>('team/person', { person: id }),
      api<{ threads: ThreadItem[] }>('threads/list', { all: true, person: id }),
    ]).then(
      ([view, list]) => {
        setPerson(view);
        setThreads(list.threads);
        setError('');
      },
      (e: unknown) => setError(errorText(e)),
    );
  }, [id]);
  useTeamNews(load);
  const ready = !!person;
  useEffect(() => {
    if (!ready || !headingNext) return;
    headingNext = false;
    heading.current?.focus();
  }, [ready]);
  const people = (
    <p className="crumb small">
      <a href={href({ page: 'people' })}>People</a>
    </p>
  );
  if (!person || !threads)
    return error ? (
      <section className="people">
        {people}
        <p className="notice warn">{withCode(error)}</p>
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );
  if (person.you)
    return (
      <section className="people">
        {people}
        <p className="notice">
          That is you. <a href={href({ page: 'your-mypi' })}>Your MyPi</a> has its own page.
        </p>
      </section>
    );
  const { name, teams, shared, areas } = person;
  const scopes = [...new Set(shared.map((n) => n.project.scope))];
  return (
    <section className="people person">
      <header className="person-head">
        {people}
        <div className="person-name">
          <Mark name={name} />
          <h1 ref={heading} tabIndex={-1}>
            {name}
          </h1>
        </div>
        {teams.map((t) => (
          <p key={t.team.id} className="muted">
            {t.team.name} · <span className={t.on ? 'good' : undefined}>{takesWords(t)}</span>
          </p>
        ))}
      </header>
      <div className="person-parts">
        <section className="today-part" aria-labelledby="person-threads">
          <h2 id="person-threads">Your threads</h2>
          {threads.length ? (
            <>
              <ThreadRows threads={all ? threads : threads.slice(0, LATEST)} hrefOf={threadHref} />
              {!all && threads.length > LATEST && (
                <p>
                  <button className="link small" onClick={() => setAll(true)}>
                    Show the older ones
                  </button>
                </p>
              )}
            </>
          ) : (
            <p className="muted">None yet.</p>
          )}
        </section>
        <section className="today-part" aria-labelledby="person-shared">
          <h2 id="person-shared">What {name} shared</h2>
          {shared.length ? (
            <>
              <ul className="shared-notes">
                {shared.map((n) => (
                  <li key={n.id}>
                    <a href={href({ page: 'note', id: n.id })}>
                      <QuotedNote text={n.text} project={n.project.name} at={n.at} />
                    </a>
                  </li>
                ))}
              </ul>
              {person.more && scopes.length === 1 && (
                <p className="small">
                  <a
                    href={href({
                      page: 'project-page',
                      scope: scopes[0]!,
                      tab: 'knowledge',
                      from: 'team',
                    })}
                  >
                    More in {shared[0]!.project.name}
                  </a>
                </p>
              )}
            </>
          ) : (
            <p className="muted">
              {teams.some((t) => t.projects.length)
                ? 'Nothing yet, in the projects you are both in.'
                : `You and ${name} are in no project together. ${whose(name)} MyPi can still answer you.`}
            </p>
          )}
        </section>
        {areas.length > 0 && (
          <section className="today-part" aria-labelledby="person-areas">
            <h2 id="person-areas">Areas {name} knows</h2>
            <ul className="areas">
              {areas.map((a) => (
                <li key={`${a.project.key} ${a.path}`}>
                  <a href={href({ page: 'note', id: a.note })}>
                    <code>{a.path}</code>
                    <span className="area-text">{a.text}</span>
                    <span className="small muted">
                      {a.rule ? 'Team rule' : 'Note'} · {a.project.name}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <div className="ask-place">
        <AskBox person={person} />
      </div>
    </section>
  );
}
