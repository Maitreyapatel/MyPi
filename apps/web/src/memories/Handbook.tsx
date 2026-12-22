// The team's part of Knowledge (0.29, `#/memories/handbook`): each team's handbook, with a way to
// add a note and to take one out, and "Who knows about…". Until 0.29 both were on the Team page.
import { useCallback, useEffect, useState } from 'react';
import type { MemoryItem } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { useCloud } from '../today/cloud.js';
import { toast, undoable } from '../ui/Toast.js';
import { AppliesTo, PathsField } from './paths.js';
import { ruleUseText } from './record.js';
import { noteLabel, parsePaths, pathsChanged, pathsText } from './where.js';

/** A team's handbook: notes for the whole team, recalled in every one of its projects (0.20). */
export interface Handbook {
  id: string;
  project: string;
  workspace: string | null;
  name: string;
  notes: MemoryItem[];
}
interface Expert {
  name: string;
  notes: number;
  runs: number;
  examples: string[];
}
/** Whether a person is in a team, from what `cloud/status` says. */
export const inATeam = (cloud: {
  workspaces?: { personal: boolean }[];
  projects: { personal: boolean }[];
}) => !!cloud.workspaces?.some((w) => !w.personal) || cloud.projects.some((p) => !p.personal);

/** Your own rule's edit form: its words and where it applies (0.34). */
function EditRule({ note, onDone }: { note: MemoryItem; onDone: (changed: boolean) => void }) {
  const [text, setText] = useState(note.text);
  const [paths, setPaths] = useState(pathsText(note.paths));
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="handbook-edit"
      onSubmit={(e) => {
        e.preventDefault();
        const words = text.trim();
        const moved = pathsChanged(note.paths, paths);
        if (!words) return;
        if (!moved && words === note.text) return onDone(false);
        setBusy(true);
        api<{ batch?: string }>('memory/edit', {
          id: note.id,
          text: words,
          ...(moved ? { paths: parsePaths(paths) } : {}),
        })
          .then(
            (r) => {
              undoable(words === note.text ? 'Saved where it applies.' : 'Saved.', r.batch);
              onDone(true);
            },
            (error: Error) => toast(error.message),
          )
          .finally(() => setBusy(false));
      }}
    >
      <input
        value={text}
        maxLength={600}
        onChange={(e) => setText(e.target.value)}
        aria-label="The rule's words"
      />
      <PathsField value={paths} onChange={setPaths} />
      <div className="actions">
        <button className="primary" disabled={busy || !text.trim()}>
          Save
        </button>
        <button type="button" onClick={() => onDone(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
/** One team's handbook: its notes with who wrote them, a way to add one, and to take one out. */
function HandbookCard({ book, onChange }: { book: Handbook; onChange: () => void }) {
  const [text, setText] = useState('');
  const [paths, setPaths] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const notes = book.notes.filter((n) => n.status === 'active' || n.status === 'pinned');
  const can = (route: string) => host().can(route);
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
        <h2>{book.name}</h2>
        <span className="small muted">
          {notes.length} {notes.length === 1 ? 'note' : 'notes'}
        </span>
      </div>
      {notes.length ? (
        <ul className="handbook-notes">
          {notes.map((n) =>
            editing === n.id ? (
              <li key={n.id}>
                <EditRule
                  note={n}
                  onDone={(changed) => {
                    setEditing(null);
                    if (changed) onChange();
                  }}
                />
              </li>
            ) : (
              <li key={n.id}>
                {n.type === 'convention' && (
                  <>
                    <span className="badge convention">{noteLabel(n, true)}</span>{' '}
                  </>
                )}
                <span>{n.text}</span>{' '}
                <span className="small muted">
                  · {n.author ? (n.authorName ?? 'a teammate') : 'you'}
                </span>{' '}
                {!n.author && can('memory/edit') && (
                  <>
                    <button className="link small" onClick={() => setEditing(n.id)}>
                      Edit
                    </button>{' '}
                  </>
                )}
                {n.author
                  ? can('memory/wrong') && (
                      <button
                        className="link small"
                        onClick={() =>
                          void change('memory/wrong', n.id, 'Marked wrong for the team.')
                        }
                      >
                        Wrong
                      </button>
                    )
                  : can('memory/forget') && (
                      <button
                        className="link small"
                        onClick={() =>
                          void change('memory/forget', n.id, 'Removed from the handbook.')
                        }
                      >
                        Remove
                      </button>
                    )}
                <AppliesTo paths={n.paths} />
                {/* A team rule's three numbers (0.34): the team's sums, never a person's. */}
                {n.use && <p className="note-use">{ruleUseText(n)}</p>}
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="small muted">No notes yet. Add what everyone on the team should know.</p>
      )}
      {can('team/handbook/add') && (
        <form
          className="handbook-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            const where = parsePaths(paths);
            setBusy(true);
            api('team/handbook/add', {
              text: text.trim(),
              team: book.workspace ?? undefined,
              ...(where.length ? { paths: where } : {}),
            })
              .then(
                () => {
                  setText('');
                  setPaths('');
                  toast(`Added to the ${book.name} handbook.`);
                  onChange();
                },
                (error: Error) => toast(error.message),
              )
              .finally(() => setBusy(false));
          }}
        >
          <div className="row">
            <input
              className="grow"
              value={text}
              maxLength={600}
              onChange={(e) => setText(e.target.value)}
              placeholder="A convention, command or decision for the whole team"
              aria-label={`New note for the ${book.name} handbook`}
            />
            <button disabled={busy || !text.trim()}>Add</button>
          </div>
          {/* Where it applies, once there is something to add (0.34). */}
          {text.trim() && <PathsField value={paths} onChange={setPaths} />}
        </form>
      )}
    </li>
  );
}
/** Find the teammates whose notes and runs mention a topic. */
/** "1 note", "3 runs"; nothing for none. */
const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
function WhoKnows() {
  const [who, setWho] = useState('');
  const [experts, setExperts] = useState<Expert[] | null>(null);
  return (
    <section className="who-knows" aria-labelledby="who-knows">
      <h2 id="who-knows">Who knows about…</h2>
      <p className="muted small">Teammates whose notes and runs mention a topic, most first.</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!who.trim()) return;
          void api<Expert[]>('team/experts', { query: who.trim() }).then(setExperts, (err: Error) =>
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
        <ul className="experts small">
          {experts.length ? (
            experts.map((x) => (
              <li key={x.name}>
                <strong>{x.name}</strong>:{' '}
                {[count(x.notes, 'note'), count(x.runs, 'run')].filter(Boolean).join(', ')} —{' '}
                {x.examples[0]}
              </li>
            ))
          ) : (
            <li className="muted">Nobody's notes mention that yet.</li>
          )}
        </ul>
      )}
    </section>
  );
}
/** The teams' handbooks and "Who knows about…"; for a person in no team, where to start one. */
export function HandbookPage() {
  const [books, setBooks] = useState<Handbook[] | null>(null);
  const { cloud } = useCloud();
  const team = !!cloud && inATeam(cloud);
  const load = useCallback(() => {
    // Only the handbooks: an older computer answers with all of the team's view, which has them.
    void api<{ handbooks?: Handbook[] }>('team/view', { handbooks: true }).then(
      (v) => setBooks(v.handbooks ?? []),
      () => setBooks([]),
    );
  }, []);
  useEffect(() => {
    load();
    return onEvent((e) => (e.type === 'team.changed' || e.type.startsWith('memory.')) && load());
  }, [load]);
  if (!books) return <p className="muted">Loading…</p>;
  return (
    <section className="team-knowledge">
      <h1>Team handbook</h1>
      {books.length ? (
        <>
          <p className="muted">
            Notes for the whole team. MyPi recalls them in every project of the team.
          </p>
          <ul className="cards">
            {books.map((book) => (
              <HandbookCard key={book.id} book={book} onChange={load} />
            ))}
          </ul>
          {host().can('team/experts') && <WhoKnows />}
        </>
      ) : (
        <div className="empty">
          <p>
            {team
              ? "Your team's handbook is not on this computer yet. It arrives with the next sync."
              : 'A handbook holds notes for a whole team. MyPi recalls them in each of its projects.'}
          </p>
          {!team && (
            <p>
              You are not in a team yet. <a href={href({ page: 'team' })}>Team</a> says how to start
              or join one.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
