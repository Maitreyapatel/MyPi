// A teammate (0.35, `#/people/<id>`): your threads with them, what they shared where you both read, the
// areas they know, and the box to ask their MyPi or to request work from them.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PersonView, ThreadItem } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { withCode } from '../today/GetStarted.js';
import { toast } from '../ui/Toast.js';
import { lengthWords, LIMIT, takesWords, whose } from './model.js';
import { Mark, QuotedNote, ThreadRows } from './parts.js';
import { threadHref, useTeamNews } from './People.js';
import { sentTyped, useTyped } from './typed.js';

type Team = PersonView['teams'][number];
/** Open a page and put the keyboard at its heading: what had it is gone. */
let headingNext = false;
export function goToPerson(person: string) {
  headingNext = true;
  location.hash = href({ page: 'person', person });
}
export const askKey = (person: string) => `ask:${person}`;
/** A project chosen for a question that is not in the list: its address is typed. */
const OTHER = 'other';
/** The threads shown at first. */
const LATEST = 8;

/**
 * Ask their MyPi, or request work. What is typed stays until it was sent, also on another page. A
 * question they cannot be asked says so in the box's place.
 */
function AskBox({ person }: { person: PersonView }) {
  const { id, name } = person;
  const [typed, setTyped] = useTyped(askKey(id));
  const text = typed?.text ?? '';
  const open = person.teams.filter((t) => t.on);
  const [team, setTeam] = useState<string>();
  const [project, setProject] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState<'ask' | 'request' | null>(null);
  const [error, setError] = useState('');
  const chosen: Team | undefined = open.find((t) => t.team.id === team) ?? open[0];
  if (!host().can('threads/ask'))
    return <p className="notice small">This browser can read here. It cannot ask.</p>;
  if (!chosen)
    return (
      <div className="ask-off">
        <p className="notice">
          {name}'s MyPi is not answering yet. {name} turns it on under <strong>Your MyPi</strong>.
        </p>
        {/* Turned off while you were typing: your words stay in sight. */}
        {text && (
          <textarea
            rows={3}
            value={text}
            aria-label="What you wrote"
            onChange={(e) => setTyped(e.target.value ? { text: e.target.value } : null)}
          />
        )}
      </div>
    );
  const long = text.length > LIMIT.message;
  const send = async (what: 'ask' | 'request') => {
    setBusy(what);
    setError('');
    const about = project === OTHER ? address.trim() : project;
    try {
      const { id: thread, sent } = await api<{ id: string; sent: boolean }>(`threads/${what}`, {
        person: id,
        team: chosen.team.id,
        [what === 'ask' ? 'question' : 'text']: text,
        ...(about ? { project: about } : {}),
      });
      sentTyped(askKey(id), text);
      if (!sent) toast('It goes when your server answers.');
      location.hash = threadHref(thread);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };
  const projects = chosen.projects;
  return (
    <form
      className={text ? 'ask-box typed' : 'ask-box'}
      aria-label={`Ask ${name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !long) void send('ask');
      }}
    >
      <textarea
        rows={2}
        value={text}
        placeholder={`Ask ${whose(name)} MyPi…`}
        aria-label={`Ask ${whose(name)} MyPi, or say what you need done`}
        aria-describedby="ask-hint"
        onChange={(e) => setTyped(e.target.value ? { text: e.target.value } : null)}
      />
      {error && (
        <p className="notice error small" role="alert">
          {withCode(error)}
        </p>
      )}
      <div className="ask-row">
        {open.length > 1 && (
          <select
            aria-label="Team"
            value={chosen.team.id}
            onChange={(e) => {
              setTeam(e.target.value);
              setProject('');
            }}
          >
            {open.map((t) => (
              <option key={t.team.id} value={t.team.id}>
                {t.team.name}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">Project (optional)</option>
          {projects.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name}
            </option>
          ))}
          <option value={OTHER}>Another project…</option>
        </select>
        {project === OTHER && (
          <input
            autoFocus
            type="text"
            value={address}
            placeholder="github.com/acme/api"
            aria-label="The project's address"
            onChange={(e) => setAddress(e.target.value)}
          />
        )}
        <span className="ask-buttons">
          {chosen.work && host().can('threads/request') && (
            <button
              type="button"
              disabled={!!busy || !text.trim() || long}
              onClick={() => void send('request')}
            >
              {busy === 'request' ? 'Sending…' : 'Request work'}
            </button>
          )}
          <button className="primary" disabled={!!busy || !text.trim() || long}>
            {busy === 'ask' ? 'Sending…' : 'Ask'}
          </button>
        </span>
      </div>
      <p id="ask-hint" className={`small ask-hint ${long ? 'warn-text' : 'muted'}`}>
        {long
          ? `${lengthWords(text.length, LIMIT.message)}.`
          : `${name} sees every question.${chosen.work ? ` When you request work, ${name} decides before anything starts.` : ''}`}
      </p>
    </form>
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
