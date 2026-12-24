// Team (0.29): who you work with and what you share. The server you are signed in to, your private
// workspace, and each shared project with its members, what the team agreed on, an invite link and
// what happened lately. Until 0.29 this page held more; each part has a home of its own now: what
// needs you is on Today, the team's runs are in Work, and the handbook is in Knowledge.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';

interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
}
interface Activity {
  seq: number;
  at: number;
  action: string;
  actor: string | null;
  detail: { name?: string } | null;
}
interface Note {
  id: number;
  text: string;
  authorName?: string | null;
}
interface Project {
  id: string;
  /** Its id on this computer: its page is `#/p/<project>`. */
  project: string;
  name: string;
  remote: string;
  role: string;
  notes: number;
  members: Member[];
  activity: Activity[];
  /** `handbook`: the team handbook's top notes (0.20). */
  start: { conventions: Note[]; commands: Note[]; decisions: Note[]; handbook?: Note[] };
}
interface View {
  status: {
    state: string;
    error: string | null;
    server: string | null;
    team: string | null;
    user: { name: string; email: string } | null;
    pending: { count: number; next: number | null };
  };
  projects: Project[];
  /** Repositories that sync to your private workspace: only you see them. `project` from 0.29. */
  private?: { id: string; project?: string; name: string; remote: string; notes: number }[];
}
const ACTIONS: Record<string, string> = {
  'note.create': 'shared a note',
  'note.update': 'changed a note',
  'note.delete': 'removed a note',
  'note.restore': 'brought back a note',
  'comment.create': 'commented',
  'run.create': "shared a run's result",
  'run.update': "updated a run's result",
  'member.join': 'joined',
  'member.leave': 'left',
  'member.remove': 'removed',
  'member.role': 'changed a role',
  'invite.join': 'made an invite link',
  'invite.cancel': 'cancelled an invite',
  'project.create': 'started the project',
  'project.move': 'moved the project to the team',
  'project.merge': 'merged a project into this one',
  'project.key': 'changed what the project is matched by',
};
const STATE: Record<string, string> = {
  ok: 'in sync',
  offline: "can't reach the server; changes wait",
  'signed-out': 'signed out — run mypi team login',
  'update-required': 'the server needs a newer MyPi — run mypi upgrade',
  error: 'sync problem',
};
/** A project's page on this computer, at its Settings (how it syncs, its cloud page). */
const settingsOf = (project: string) =>
  href({ page: 'project-page', scope: project, tab: 'settings' });

/** What the team agreed on in one project: its conventions, commands, decisions and handbook. */
function StartHere({ start }: { start: Project['start'] }) {
  const all = [
    ...start.conventions,
    ...start.commands,
    ...start.decisions,
    ...(start.handbook ?? []),
  ];
  if (!all.length) return null;
  const list = (notes: Note[]) => (
    <ul className="small">
      {notes.map((n) => (
        <li key={n.id}>
          {n.text}
          {n.authorName ? <span className="muted"> · {n.authorName}</span> : null}
        </li>
      ))}
    </ul>
  );
  return (
    <details>
      <summary className="small">Start here: what the team agreed on</summary>
      {(['conventions', 'commands', 'decisions'] as const).map((k) =>
        start[k].length ? (
          <div key={k}>
            <h3>{k[0]!.toUpperCase() + k.slice(1)}</h3>
            {list(start[k])}
          </div>
        ) : null,
      )}
      {!!start.handbook?.length && (
        <div>
          <h3>From the team handbook</h3>
          {list(start.handbook)}
        </div>
      )}
    </details>
  );
}
/** One shared project: its members, what the team agreed on, an invite, and lately. */
function SharedProject({ p }: { p: Project }) {
  const [link, setLink] = useState<string | null>(null);
  return (
    <li className="card team-project">
      <div className="row spread">
        <a className="team-project-name" href={settingsOf(p.project)}>
          {p.name}
        </a>
        <span className="small muted">
          {p.remote} · you are {p.role === 'owner' ? 'an owner' : 'a member'} · {p.notes}{' '}
          {p.notes === 1 ? 'note' : 'notes'}
        </span>
      </div>
      <p className="small">
        {p.members.map((m) => `${m.name}${m.role === 'owner' ? ' (owner)' : ''}`).join(', ')}
      </p>
      <StartHere start={p.start} />
      {link ? (
        <p className="small">
          Send this link (single use, 3 days): <code>{link}</code>{' '}
          <button className="small" onClick={() => void navigator.clipboard?.writeText(link)}>
            Copy
          </button>
        </p>
      ) : (
        host().can('team/invite') && (
          <div className="row actions">
            <button
              className="small"
              onClick={() =>
                void api<{ link: string }>('team/invite', { project: p.id }).then(
                  (r) => setLink(r.link),
                  (e: Error) => toast(e.message),
                )
              }
            >
              Invite someone
            </button>
          </div>
        )
      )}
      {p.activity.length > 0 && (
        <ul className="team-activity small muted">
          {p.activity.slice(0, 8).map((a) => (
            <li key={a.seq}>
              {a.actor ?? 'The server'} {ACTIONS[a.action] ?? 'changed something'}
              {a.action === 'member.remove' && a.detail?.name ? ` ${a.detail.name}` : ''} ·{' '}
              {ago(a.at)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
export function TeamPage() {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    void api<View>('team/view').then(
      (v) => {
        setView(v);
        setError('');
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    load();
    return onEvent((e) => e.type === 'team.changed' && load());
  }, [load]);
  if (!view)
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  const { status } = view;
  if (!status.server)
    return (
      <section className="team">
        <h1>Team</h1>
        <p>
          Share what your coding agents learn about a project with your team. Notes about you never
          go to a team. Your MyPi can use one to answer a teammate only when you send that answer,
          or where you allowed it. Once you sign in, they sync to your own other computers.
        </p>
        <ol className="steps">
          <li>A teammate sends you an invite link.</li>
          <li>
            You run <code>mypi team join LINK</code>, then <code>mypi team share</code> in a
            repository.
          </li>
        </ol>
        <p className="muted">
          No invite? <code>mypi login</code> signs you in to a server. Every project you work in
          then syncs to your private workspace, and you can create a team there.
        </p>
      </section>
    );
  const server = status.server.replace(/\/+$/, '');
  return (
    <section className="team">
      <header className="team-head">
        <h1>Team</h1>
        <p className="muted small">
          {status.team ?? server} · signed in as {status.user?.name} ·{' '}
          {STATE[status.state] ?? status.state}
          {status.pending.count ? ` · ${status.pending.count} waiting to go out` : ''}
        </p>
        <p className="small">
          <a href={`${server}/app#/teams`} target="_blank" rel="noreferrer">
            Open your teams in {status.team ?? 'the dashboard'}
          </a>
        </p>
      </header>
      <p className="team-moved small muted">
        What needs you from the team is on <a href={href({ page: 'home' })}>Today</a>. Its runs are
        in <a href={href({ page: 'work', who: 'team' })}>Work</a>, and its handbook in{' '}
        <a href={href({ page: 'handbook' })}>Knowledge</a>.
      </p>
      <h2>Shared projects</h2>
      {view.projects.length ? (
        <ul className="cards">
          {view.projects.map((p) => (
            <SharedProject key={p.id} p={p} />
          ))}
        </ul>
      ) : (
        <p className="muted">
          You are not in a team yet. Start one with <code>mypi team create NAME</code>, then run{' '}
          <code>mypi team share</code> in a repository. To join a team, run{' '}
          <code>mypi team join LINK</code> with the invite link a teammate sends.
        </p>
      )}
      {!!view.private?.length && (
        <>
          <h2>Your private workspace</h2>
          <p className="muted small">
            Only you can see these. They sync between your computers. Stop one with{' '}
            <code>mypi cloud off</code>; share one with <code>mypi team share --team NAME</code>.
          </p>
          <ul className="team-private">
            {view.private.map((p) => (
              <li key={p.id}>
                {p.project ? (
                  <a href={settingsOf(p.project)}>{p.name}</a>
                ) : (
                  <strong>{p.name}</strong>
                )}
                <span className="small muted">
                  {p.remote} · {p.notes} {p.notes === 1 ? 'note' : 'notes'}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
