import { toast, undoable } from '../ui/Toast.js';
import { useCallback, useEffect, useState } from 'react';
import type { MemoryItem } from '@mypi/shared';
import { api } from '../api.js';
import { onEvent } from '../store.js';
import { andList } from '../sync.js';
import { ago, fmt } from '../util.js';
import { runState } from '../words.js';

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
interface Project {
  id: string;
  name: string;
  remote: string;
  role: string;
  notes: number;
  members: Member[];
  activity: Activity[];
  /** `handbook`: the team handbook's top notes (0.20). */
  start: { conventions: Note[]; commands: Note[]; decisions: Note[]; handbook?: Note[] };
}
/** A team's handbook: notes for the whole team, recalled in every one of its projects (0.20). */
interface Handbook {
  id: string;
  project: string;
  workspace: string | null;
  name: string;
  notes: MemoryItem[];
}
/** The same note in two projects of one team: it may belong in the handbook. */
interface TeamWide {
  key: string;
  text: string;
  ids: number[];
  projects: string[];
  team: string;
}
interface Comment {
  uid: string;
  on: string;
  text: string;
  by: string;
  at: number;
  note?: MemoryItem;
}
interface Note {
  id: number;
  text: string;
  authorName?: string | null;
}
interface RunRow {
  uid: string;
  by: string;
  name: string;
  goal: string;
  state: string;
  metric: string | null;
  baseline: number | null;
  best: number | null;
  verdict: string | null;
}
interface View {
  live: {
    uid: string;
    by: string;
    project: string;
    card: {
      name: string;
      state: string;
      metric: string | null;
      best: number | null;
      baseline: number | null;
      experiments: number;
      /** Teammates may suggest directions (0.26), and the comments used so far. */
      steer?: boolean;
      used?: string[];
    };
  }[];
  runs: RunRow[];
  status: {
    state: string;
    error: string | null;
    server: string | null;
    team: string | null;
    user: { name: string; email: string } | null;
    pending: { count: number; next: number | null };
  };
  needs: {
    held: MemoryItem[];
    conflicts: { uid: string; field: string; current?: string; other?: string; by: string }[];
    suggestions: Comment[];
    comments: Comment[];
    teamWide?: TeamWide[];
  } | null;
  projects: Project[];
  /** Repositories that sync to your private workspace: only you see them. */
  private?: { id: string; name: string; remote: string; notes: number }[];
  handbooks?: Handbook[];
}
const ACTIONS: Record<string, string> = {
  'note.create': 'shared a note',
  'note.update': 'changed a note',
  'note.delete': 'removed a note',
  'note.restore': 'brought back a note',
  'comment.create': 'commented',
  'run.create': 'shared a research result',
  'run.update': 'updated a research result',
  'member.join': 'joined',
  'member.leave': 'left',
  'member.remove': 'removed',
  'member.role': 'changed a role',
  'invite.join': 'made an invite link',
  'invite.cancel': 'cancelled an invite',
  'project.create': 'started the project',
};
const STATE: Record<string, string> = {
  ok: 'in sync',
  offline: "can't reach the server; changes wait",
  'signed-out': 'signed out — run mypi team login',
  'update-required': 'the server needs a newer MyPi — run mypi upgrade',
  error: 'sync problem',
};

/** One team's handbook: its notes with who wrote them, a way to add one, and to take one out. */
function HandbookCard({ book, onChange }: { book: Handbook; onChange: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const notes = book.notes.filter((n) => n.status === 'active' || n.status === 'pinned');
  const change = async (route: string, id: number, message: string) => {
    try {
      const r = await api<{ batch?: string } | null>(route, { id });
      undoable(message, r?.batch);
      onChange();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  return (
    <li className="card handbook">
      <div className="row spread">
        <h3>{book.name}</h3>
        <span className="small muted">
          {notes.length} {notes.length === 1 ? 'note' : 'notes'}
        </span>
      </div>
      {notes.length ? (
        <ul className="handbook-notes">
          {notes.map((n) => (
            <li key={n.id}>
              <span>{n.text}</span>{' '}
              <span className="small muted">
                · {n.author ? (n.authorName ?? 'a teammate') : 'you'}
              </span>{' '}
              {n.author ? (
                <button
                  className="link small"
                  onClick={() => void change('memory/wrong', n.id, 'Marked wrong for the team.')}
                >
                  Wrong
                </button>
              ) : (
                <button
                  className="link small"
                  onClick={() => void change('memory/forget', n.id, 'Removed from the handbook.')}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">No notes yet. Add what everyone on the team should know.</p>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          setBusy(true);
          api('team/handbook/add', { text: text.trim(), team: book.workspace ?? undefined })
            .then(
              () => {
                setText('');
                toast(`Added to the ${book.name} handbook.`);
                onChange();
              },
              (error: Error) => toast(error.message),
            )
            .finally(() => setBusy(false));
        }}
      >
        <input
          className="grow"
          value={text}
          maxLength={600}
          onChange={(e) => setText(e.target.value)}
          placeholder="A convention, command or decision for the whole team"
          aria-label={`New note for the ${book.name} handbook`}
        />
        <button disabled={busy || !text.trim()}>Add</button>
      </form>
    </li>
  );
}
interface Handed {
  uid: string;
  projectName: string;
  fromName: string;
  goal: string | null;
  done: string;
  nextStep: string | null;
  openThreads: string[];
  toYou: boolean;
  created: number;
  dismissed: boolean;
}
export function TeamPage() {
  const [view, setView] = useState<View | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [who, setWho] = useState('');
  const [experts, setExperts] = useState<
    { name: string; notes: number; runs: number; examples: string[] }[] | null
  >(null);
  // Work teammates handed to you (0.26).
  const [handed, setHanded] = useState<Handed[]>([]);
  const load = useCallback(() => {
    void api<View>('team/view').then(setView, () => {});
    void api<Handed[]>('team/handoffs').then(setHanded, () => {});
  }, []);
  useEffect(() => {
    load();
    return onEvent((e) => {
      if (e.type === 'team.changed' || e.type === 'memory.changed' || e.type === 'team.live')
        load();
    });
  }, [load]);
  const run = async (route: string, body: object, message: string) => {
    try {
      await api(route, body);
      toast(message);
      load();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  if (!view) return <p className="muted">Loading…</p>;
  const { status, needs } = view;
  if (!status.server)
    return (
      <section className="team">
        <h1>Team</h1>
        <p>
          Share what your coding agents learn about a project with your team. Notes about you never
          reach a team. Once you sign in, they sync to your own other computers.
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
  const teamWide = needs?.teamWide ?? [];
  const waiting = needs
    ? needs.held.length +
      needs.conflicts.length +
      needs.suggestions.length +
      needs.comments.length +
      teamWide.length
    : 0;
  const handbooks = view.handbooks ?? [];
  const teamName = (id: string) =>
    handbooks.length > 1 ? handbooks.find((h) => h.workspace === id)?.name : undefined;
  return (
    <section className="team">
      <h1>{status.team}</h1>
      <p className="muted small">
        {status.server} · signed in as {status.user?.name} · {STATE[status.state] ?? status.state}
        {status.pending.count ? ` · ${status.pending.count} waiting to go out` : ''}
      </p>
      {needs && waiting > 0 && (
        <>
          <h2>Needs you</h2>
          <ul className="cards">
            {needs.held.map((n) => (
              <li key={n.id} className="card">
                <span className="small muted">
                  From {n.authorName ?? 'a teammate'}, learned from research or the web · waiting
                  for a teammate's OK
                </span>
                <p>{n.text}</p>
                <div className="row actions">
                  <button
                    className="primary"
                    onClick={() =>
                      void run('memory/ok', { id: n.id }, 'Recalled for everyone now.')
                    }
                  >
                    OK — recall it
                  </button>
                  <button
                    onClick={() =>
                      void run('memory/wrong', { id: n.id }, 'Marked wrong for the team.')
                    }
                  >
                    Wrong
                  </button>
                </div>
              </li>
            ))}
            {needs.conflicts.map((c) => (
              <li key={c.uid} className="card">
                <span className="small muted">
                  {c.by} changed this note at the same time as you
                  {c.field === 'supersededBy' ? ' (two replacements)' : ''}
                </span>
                <p>
                  <strong>Now:</strong> {c.current ?? '—'}
                </p>
                <p>
                  <strong>Theirs:</strong> {c.other ?? '—'}
                </p>
                <div className="row actions">
                  <button
                    onClick={() =>
                      void run('team/conflict', { uid: c.uid, choice: 'keep' }, 'Kept.')
                    }
                  >
                    Keep now
                  </button>
                  <button
                    onClick={() =>
                      void run('team/conflict', { uid: c.uid, choice: 'other' }, 'Switched.')
                    }
                  >
                    Use theirs
                  </button>
                  {c.field === 'text' && (
                    <button
                      onClick={() =>
                        void run('team/conflict', { uid: c.uid, choice: 'both' }, 'Kept both.')
                      }
                    >
                      Keep both
                    </button>
                  )}
                </div>
              </li>
            ))}
            {[...needs.suggestions, ...needs.comments].map((c) => (
              <li key={c.uid} className="card">
                <span className="small muted">
                  {c.by} · {ago(c.at)} · on{' '}
                  {c.note ? `your note #${c.note.id}` : 'your research run'}
                </span>
                {c.note && <p className="muted">{c.note.text}</p>}
                <p>{c.text}</p>
                <div className="row actions">
                  {c.on.startsWith('run:') && (
                    <button
                      className="primary"
                      onClick={() =>
                        void run(
                          'team/direction',
                          { uid: c.uid },
                          'Sent to the run as a direction.',
                        )
                      }
                    >
                      Use as direction
                    </button>
                  )}
                  {needs.suggestions.includes(c) && (
                    <button
                      className="primary"
                      onClick={() =>
                        void run('team/suggestion', { uid: c.uid, apply: true }, 'Applied.')
                      }
                    >
                      Apply
                    </button>
                  )}
                  <button onClick={() => void run('team/dismiss', { uid: c.uid }, 'Dismissed.')}>
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
            {teamWide.map((t) => (
              <li key={t.key} className="card">
                <span className="small muted">
                  The same note is in {andList(t.projects)}
                  {teamName(t.team) ? ` · ${teamName(t.team)}` : ''}
                </span>
                <p>{t.text}</p>
                <span className="small muted">
                  In the handbook, MyPi recalls it in every project of the team.
                </span>
                <div className="row actions">
                  <button
                    className="primary"
                    onClick={() =>
                      void run('memory/team-wide', { id: t.ids[0] }, 'Moved to the handbook.')
                    }
                  >
                    Move to handbook
                  </button>
                  <button onClick={() => void run('team/dismiss', { uid: t.key }, 'Dismissed.')}>
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {handed.some((h) => !h.dismissed) && (
        <>
          <h2>Handed to you</h2>
          <ul className="cards">
            {handed
              .filter((h) => !h.dismissed)
              .map((h) => (
                <li key={h.uid} className="card">
                  <span className="small muted">
                    {h.fromName} → {h.toYou ? 'you' : 'the team'} · {h.projectName} ·{' '}
                    {ago(h.created)}
                  </span>
                  {h.goal && <p>Goal: {h.goal}</p>}
                  <p>{h.done}</p>
                  {h.nextStep && <p>Next: {h.nextStep}</p>}
                  {h.openThreads.length > 0 && (
                    <p className="small muted">Open: {h.openThreads.join(' · ')}</p>
                  )}
                  <div className="row actions">
                    <button
                      className="small"
                      onClick={() => void run('team/handoff/dismiss', { uid: h.uid }, 'Dismissed.')}
                    >
                      Dismiss
                    </button>
                  </div>
                </li>
              ))}
          </ul>
          <p className="muted small">
            It also comes with your first message in that project, until you dismiss it.
          </p>
        </>
      )}
      {view.live.length > 0 && (
        <>
          <h2>Running now</h2>
          <ul className="cards">
            {view.live.map((c) => (
              <li key={c.uid} className="card">
                <strong>{c.card.name}</strong>
                <span className="small muted">
                  {c.by} · {runState(c.card).label} · {c.card.experiments} experiments
                  {c.card.metric
                    ? ` · ${c.card.metric} ${fmt(c.card.baseline)} → ${fmt(c.card.best)}`
                    : ''}
                </span>
                {c.by === 'You' && (
                  <label className="small">
                    <input
                      type="checkbox"
                      checked={!!c.card.steer}
                      onChange={(e) =>
                        void run(
                          'team/steer',
                          { task: c.uid.slice(c.uid.indexOf(':') + 1), on: e.target.checked },
                          e.target.checked
                            ? 'Teammates can now suggest directions for this run.'
                            : 'Only you direct this run again.',
                        )
                      }
                    />{' '}
                    Let teammates suggest directions (they reach the run's agents)
                  </label>
                )}
                {c.by !== 'You' && (
                  <form
                    className="row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const input = form.elements.namedItem('text') as HTMLInputElement;
                      const direction = (
                        form.elements.namedItem('direction') as HTMLInputElement | null
                      )?.checked;
                      const text = input.value;
                      input.value = '';
                      void run(
                        'team/comment',
                        { on: `run:${c.uid}`, team: c.project, text, direction: !!direction },
                        direction ? `Sent to ${c.by}'s run as a direction.` : `Sent to ${c.by}.`,
                      );
                    }}
                  >
                    <input
                      name="text"
                      className="grow"
                      placeholder="Suggest something to try"
                      aria-label="Comment"
                    />
                    {c.card.steer && (
                      <label className="small">
                        <input type="checkbox" name="direction" /> as a direction
                      </label>
                    )}
                    <button>Comment</button>
                  </form>
                )}
                {(c.card.used?.length ?? 0) > 0 && (
                  <span className="small muted">
                    {c.card.used!.length} teammate suggestion{c.card.used!.length === 1 ? '' : 's'}{' '}
                    used as directions
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {view.runs.length > 0 && (
        <>
          <h2>Research results</h2>
          <ul className="cards">
            {view.runs.map((r) => (
              <li key={r.uid}>
                <a className="card" href={`#/team/run/${encodeURIComponent(r.uid)}`}>
                  <strong>{r.name}</strong>
                  <span className="small muted">
                    {r.by} · {runState(r).label}
                    {r.metric ? ` · ${r.metric} ${fmt(r.baseline)} → ${fmt(r.best)}` : ''}
                    {r.verdict ? ` · ${r.verdict}` : ''}
                  </span>
                  <span className="small">{r.goal}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {handbooks.length > 0 && (
        <>
          <h2>Handbook</h2>
          <p className="muted small">
            Notes for the whole team. MyPi recalls them in every project of the team.
          </p>
          <ul className="cards">
            {handbooks.map((book) => (
              <HandbookCard key={book.id} book={book} onChange={load} />
            ))}
          </ul>
        </>
      )}
      <h2>Who knows about…</h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void api<typeof experts>('team/experts', { query: who }).then(setExperts, (err: Error) =>
            toast(err.message),
          );
        }}
      >
        <input
          className="grow"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          placeholder="deploys, the billing service, flaky tests…"
          aria-label="Topic"
        />
        <button disabled={!who.trim()}>Find</button>
      </form>
      {experts && (
        <ul className="team-activity small">
          {experts.length ? (
            experts.map((x) => (
              <li key={x.name}>
                <strong>{x.name}</strong>: {x.notes} notes{x.runs ? `, ${x.runs} runs` : ''} —{' '}
                {x.examples[0]}
              </li>
            ))
          ) : (
            <li>Nobody's notes mention that yet.</li>
          )}
        </ul>
      )}
      {!!view.private?.length && (
        <>
          <h2>Your private workspace</h2>
          <p className="muted small">
            Only you can see these. They sync between your computers. Stop one with{' '}
            <code>mypi cloud off</code>; share one with <code>mypi team share --team NAME</code>.
          </p>
          <ul className="cards">
            {view.private.map((p) => (
              <li key={p.id} className="card">
                <div className="row spread">
                  <strong>{p.name}</strong>
                  <span className="small muted">
                    {p.remote} · {p.notes} {p.notes === 1 ? 'note' : 'notes'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>Shared projects</h2>
      {!view.projects.length && (
        <p className="muted">
          No shared projects yet. In a repository, run <code>mypi team share</code>.
        </p>
      )}
      <ul className="cards">
        {view.projects.map((p) => (
          <li key={p.id} className="card team-project">
            <div className="row spread">
              <strong>{p.name}</strong>
              <span className="small muted">
                {p.remote} · you are {p.role === 'owner' ? 'an owner' : 'a member'} · {p.notes}{' '}
                notes
              </span>
            </div>
            <p className="small">
              {p.members.map((m) => `${m.name}${m.role === 'owner' ? ' (owner)' : ''}`).join(', ')}
            </p>
            {[
              ...p.start.conventions,
              ...p.start.commands,
              ...p.start.decisions,
              ...(p.start.handbook ?? []),
            ].length > 0 && (
              <details>
                <summary className="small">Start here: what the team agreed on</summary>
                {(['conventions', 'commands', 'decisions'] as const).map((k) =>
                  p.start[k].length ? (
                    <div key={k}>
                      <h3>{k[0]!.toUpperCase() + k.slice(1)}</h3>
                      <ul className="small">
                        {p.start[k].map((n) => (
                          <li key={n.id}>
                            {n.text}
                            {n.authorName ? <span className="muted"> · {n.authorName}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null,
                )}
                {!!p.start.handbook?.length && (
                  <div>
                    <h3>From the team handbook</h3>
                    <ul className="small">
                      {p.start.handbook.map((n) => (
                        <li key={n.id}>
                          {n.text}
                          {n.authorName ? <span className="muted"> · {n.authorName}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </details>
            )}
            {links[p.id] ? (
              <p className="small">
                Send this link (single use, 3 days): <code>{links[p.id]}</code>{' '}
                <button onClick={() => void navigator.clipboard?.writeText(links[p.id]!)}>
                  Copy
                </button>
              </p>
            ) : (
              <div className="row actions">
                <button
                  onClick={() =>
                    void api<{ link: string }>('team/invite', { project: p.id }).then(
                      (r) => setLinks((l) => ({ ...l, [p.id]: r.link })),
                      (e: Error) => toast(e.message),
                    )
                  }
                >
                  Invite someone
                </button>
              </div>
            )}
            {p.activity.length > 0 && (
              <ul className="team-activity small muted">
                {p.activity.slice(0, 8).map((a) => (
                  <li key={a.seq}>
                    {a.actor ?? 'The server'} {ACTIONS[a.action] ?? a.action}
                    {a.action === 'member.remove' && a.detail?.name
                      ? ` ${a.detail.name}`
                      : ''} · {ago(a.at)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
