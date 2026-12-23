// People (0.35, `#/people`): who is in your teams, by name, and whether each one's MyPi answers. Then the
// threads that are open. It counts nothing about a person, and does not say when they were last here.
import { useCallback, useEffect, useState } from 'react';
import type { ThreadItem, ThreadPeople, ThreadPerson } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { inATeam } from '../sync.js';
import { useCloud } from '../today/cloud.js';
import { withCode } from '../today/GetStarted.js';
import { takesWords } from './model.js';
import { Mark, ThreadRows } from './parts.js';

/** Read again a moment after a thread or a team changed. */
export function useTeamNews(load: () => void, wait = 200) {
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!['team.thread', 'team.changed', 'reset'].includes(e.type)) return;
      clearTimeout(timer);
      timer = setTimeout(load, wait);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load, wait]);
}
export const threadHref = (thread: string) => href({ page: 'thread', thread });

function Person({ person: p }: { person: ThreadPerson }) {
  return (
    <li>
      <a
        className="person-row"
        href={p.you ? href({ page: 'your-mypi' }) : href({ page: 'person', person: p.id })}
      >
        <Mark name={p.name} mypi={p.you} />
        <span className="person-main">
          <strong>{p.you ? 'You: Your MyPi' : p.name}</strong>
          <span className={p.on ? 'small good' : 'small muted'}>{takesWords(p, p.you)}</span>
        </span>
      </a>
    </li>
  );
}
/** You first, then the others by name, as they come. */
const youFirst = (people: ThreadPerson[]) => [
  ...people.filter((p) => p.you),
  ...people.filter((p) => !p.you),
];
export function PeoplePage() {
  const [teams, setTeams] = useState<ThreadPeople[] | null>(null);
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [error, setError] = useState('');
  const { cloud } = useCloud();
  const inTeam = !!cloud?.server && inATeam(cloud);
  const load = useCallback(() => {
    if (!inTeam) return;
    void Promise.all([
      api<{ teams: ThreadPeople[] }>('threads/people'),
      api<{ threads: ThreadItem[] }>('threads/list'),
    ]).then(
      ([people, open]) => {
        setTeams(people.teams);
        setThreads(open.threads);
        setError('');
      },
      (e: unknown) => setError(errorText(e)),
    );
  }, [inTeam]);
  useTeamNews(load);
  if (!cloud) return <p className="muted">Loading…</p>;
  if (!inTeam)
    return (
      <section className="people">
        <h1>People</h1>
        <div className="empty">
          <p>You are not in a team yet. Your teammates and their MyPis show here.</p>
          <p>
            <a href={href({ page: 'team' })}>Team</a> says how to start or join one.
          </p>
        </div>
      </section>
    );
  const one = teams?.length === 1 ? teams[0]! : null;
  return (
    <section className="people">
      <header className="today-head">
        <h1>People</h1>
        <p className="muted">
          {one ? `${one.team.name} · ` : ''}Ask a teammate's MyPi, or ask for work.
        </p>
      </header>
      {error && (
        <p className="notice warn">
          {withCode(error)} You can still set up <a href={href({ page: 'your-mypi' })}>Your MyPi</a>
          .
        </p>
      )}
      {!teams ? (
        !error && <p className="muted">Loading…</p>
      ) : (
        <div className="people-grid">
          <div className="people-teams">
            {teams.map(({ team, people }) => (
              <section key={team.id} aria-label={team.name}>
                {!one && <h2>{team.name}</h2>}
                <ul className="person-rows">
                  {youFirst(people).map((p) => (
                    <Person key={p.id} person={p} />
                  ))}
                </ul>
                {people.length < 2 && (
                  <p className="small muted">
                    Nobody else is here yet. <code>mypi team invite</code> makes a link for a
                    teammate.
                  </p>
                )}
              </section>
            ))}
          </div>
          <section className="today-part" aria-labelledby="people-open">
            <h2 id="people-open">Open threads</h2>
            {threads.length ? (
              <ThreadRows threads={threads} hrefOf={threadHref} withName />
            ) : (
              <p className="muted">Nothing is open. Choose a person to ask.</p>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
