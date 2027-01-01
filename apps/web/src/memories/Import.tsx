// Import (0.40, `#/memories/import`): past conversations of other agents, or a folder of them, into a draft first. What
// it found and what learning would take; Start; the draft's notes by project, ticked to keep; Keep and Drop. It works on
// this computer's own page only: transcripts never leave it.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  sourceLabel,
  type ImportInfo,
  type ImportPreview,
  type PastImport,
  type PreviewGroup,
  type PreviewNote,
} from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { onEvent } from '../store.js';
import { toast, undoable } from '../ui/Toast.js';

const many = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
const day = (at: number) =>
  new Date(at).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
/** Notes shown of a group before "Show all". */
const FEW = 8;

interface Status {
  run: ImportInfo | null;
  folders: string[];
  past?: PastImport[];
}

export function ImportPage() {
  const local = host().can('import/status');
  const [status, setStatus] = useState<Status | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  /** Notes not ticked, by id: a note is ticked unless the person took it out. */
  const [unticked, setUnticked] = useState<Set<number>>(new Set());
  const lastPreview = useRef(0);

  const load = useCallback(async (withPreview = true) => {
    const next = await api<Status>('import/status', {});
    setStatus(next);
    if (!next.run) return setPreview(null);
    // While learning, the notes are read again at most every few seconds.
    if (withPreview || Date.now() - lastPreview.current > 4000) {
      lastPreview.current = Date.now();
      setPreview(await api<ImportPreview>('import/preview', {}));
    }
  }, []);
  useEffect(() => {
    if (!local) return;
    void load().catch((e: Error) => toast(e.message));
    return onEvent((e) => e.type === 'import.changed' && void load(false).catch(() => undefined));
  }, [load, local]);
  // While it looks, the status is read until it is done.
  useEffect(() => {
    if (status?.run?.state !== 'looking') return;
    const timer = setInterval(() => void load(false).catch(() => undefined), 1500);
    return () => clearInterval(timer);
  }, [status?.run?.state, load]);

  if (!local)
    return (
      <section className="import">
        <h1>Import</h1>
        <p>
          Importing reads transcripts of the computer they are on, and they never leave it. Open
          MyPi&apos;s page there: <code>mypi ui --local</code>.
        </p>
      </section>
    );
  if (!status) return <p className="muted">Loading…</p>;

  const act = async (what: () => Promise<unknown>, after?: string) => {
    setBusy(true);
    try {
      await what();
      if (after) toast(after);
      await load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const look = (path?: string) => act(() => api('import/look', path ? { path } : {}));
  const keep = async (notes: PreviewNote[], projects: { id: string; v: string }[] = []) => {
    setBusy(true);
    try {
      const kept = await api<{ notes: number; sessions: number; batch: string | null }>(
        'import/keep',
        { notes: notes.map(({ id, v }) => ({ id, v })), projects },
      );
      const words = `Kept ${many(kept.notes, 'note')} and ${many(kept.sessions, 'session')}.`;
      if (kept.batch) undoable(words, kept.batch);
      else toast(words);
      await load();
    } catch (e) {
      toast((e as Error).message);
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  const ticked = (notes: PreviewNote[]) => notes.filter((n) => !unticked.has(n.id));
  const toggle = (id: number) =>
    setUnticked((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const run = status.run;
  const folderForm = (
    <form
      className="row import-folder"
      onSubmit={(e) => {
        e.preventDefault();
        if (folder.trim()) void look(folder.trim());
      }}
    >
      <label className="grow">
        <span className="small muted">Or a folder, searched to the bottom</span>
        <input
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          placeholder="/path/to/old-laptop-copy"
          aria-label="A folder to look in"
        />
      </label>
      <button disabled={busy || !folder.trim() || run?.state === 'looking'}>Look</button>
    </form>
  );

  return (
    <section className="import">
      <h1>Import</h1>
      <p className="muted">
        Past conversations of Claude Code, Codex, Pi and OpenCode, or a copy of an old laptop, or a
        ChatGPT or Claude.ai export. MyPi learns them in a draft first. Nothing joins your memory
        before you keep it.
      </p>
      {!run ? (
        <div className="paper import-start">
          <p>
            MyPi looks where each of them keeps its sessions on this computer, and counts. That
            costs nothing.
          </p>
          <button className="primary" disabled={busy} onClick={() => void look()}>
            Look on this computer
          </button>
          {folderForm}
        </div>
      ) : (
        <>
          <Found run={run} />
          {folderForm}
          <Learning
            run={run}
            busy={busy}
            onStart={() => void act(() => api('import/start', {}))}
            onPause={() => void act(() => api('import/pause', {}))}
          />
          {preview && (
            <Draft
              preview={preview}
              busy={busy}
              ticked={ticked}
              unticked={unticked}
              toggle={toggle}
              keep={(notes, projects) => void keep(notes, projects)}
            />
          )}
          <p className="row">
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (confirm('Throw the draft away? Notes you kept stay.'))
                  void act(() => api('import/drop', {}), 'The draft is gone.');
              }}
            >
              Drop the draft
            </button>
          </p>
        </>
      )}
      {!!status.past?.length && (
        <section className="today-part" aria-labelledby="import-past">
          <h2 id="import-past">Brought in earlier</h2>
          <ul className="import-found">
            {status.past.map((p) => (
              <li key={p.id} className="row spread">
                <span>
                  {day(p.at)}: {many(p.notes, 'note')}, {many(p.sessions, 'session')}
                </span>
                <button
                  className="small"
                  disabled={busy || p.id === run?.id}
                  title={p.id === run?.id ? 'Drop the draft of this import first.' : undefined}
                  onClick={() => {
                    if (
                      confirm(
                        'Take this import back: its notes, its sessions and their lines for search?',
                      )
                    )
                      void act(async () => {
                        const forgot = await api<{
                          notes: number;
                          sessions: number;
                          stayed?: number;
                        }>('import/forget', { id: p.id });
                        toast(
                          `Took back ${many(forgot.notes, 'note')} and ${many(forgot.sessions, 'session')}.${forgot.stayed ? ` ${many(forgot.stayed, 'session')} you went on with since stay${forgot.stayed === 1 ? 's' : ''}.` : ''}`,
                        );
                      });
                  }}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

function Found({ run }: { run: ImportInfo }) {
  const { found } = run;
  const left = [
    found.known ? `Already in your memory: ${many(found.known, 'session')}` : '',
    found.empty ? `${many(found.empty, 'session')} where nobody said anything` : '',
    found.subagents ? many(found.subagents, 'sub-agent run') : '',
    found.unreadable ? `${many(found.unreadable, 'file')} MyPi cannot read` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section className="today-part" aria-labelledby="import-found">
      <h2 id="import-found">{run.state === 'looking' ? 'Looking…' : 'Found'}</h2>
      {Object.keys(found.byAgent).length === 0 && run.state !== 'looking' ? (
        <p className="muted">No sessions new to your memory.</p>
      ) : (
        <ul className="import-found">
          {Object.entries(found.byAgent).map(([agent, count]) => (
            <li key={agent}>
              <strong>{sourceLabel(agent)}</strong> {many(count.sessions, 'session')}
              {count.projects > 0 && `, ${many(count.projects, 'project')}`}
              {count.since && <span className="muted">, since {day(count.since)}</span>}
            </li>
          ))}
        </ul>
      )}
      {left && <p className="small muted">{left}</p>}
    </section>
  );
}

function Learning(props: {
  run: ImportInfo;
  busy: boolean;
  onStart: () => void;
  onPause: () => void;
}) {
  const { run, busy } = props;
  const { found, learned } = run;
  if (!found.sessions) return null;
  const left = Math.max(0, run.calls - learned.calls);
  const hours = learned.calls ? ((learned.ms / learned.calls) * left) / 3_600_000 : 0;
  return (
    <section className="today-part" aria-labelledby="import-learning">
      <h2 id="import-learning">Learning</h2>
      {run.state === 'ready' || (run.state === 'paused' && !learned.calls) ? (
        <p>
          About {many(run.calls, 'learning call')}, all in one go, newest first. Your daily learning
          goes first. Pause any time.
        </p>
      ) : (
        <p>
          {run.state === 'done'
            ? 'Learned all of it'
            : `${run.state === 'paused' ? 'Paused' : 'Learning'}: ${learned.sessions.toLocaleString('en-US')} of ${many(found.sessions, 'session')}`}
          , {many(learned.calls, 'call')}, {many(learned.notes, 'note')} in the draft.
          {run.state === 'learning' &&
            hours >= 0.05 &&
            ` About ${Math.max(1, Math.round(hours))} h left.`}
        </p>
      )}
      {run.state === 'learning' && run.waitUntil && run.waitUntil > Date.now() && (
        <p className="notice warn small">
          Waiting until{' '}
          {new Date(run.waitUntil).toLocaleTimeString('en-US', {
            hour: 'numeric',
            minute: '2-digit',
          })}
          : {run.why}
        </p>
      )}
      <p className="row">
        {(run.state === 'ready' || run.state === 'paused') && (
          <button className="primary" disabled={busy} onClick={props.onStart}>
            {run.state === 'ready' ? 'Start' : 'Go on'}
          </button>
        )}
        {run.state === 'learning' && (
          <button disabled={busy} onClick={props.onPause}>
            Pause
          </button>
        )}
      </p>
    </section>
  );
}

function Draft(props: {
  preview: ImportPreview;
  busy: boolean;
  ticked: (notes: PreviewNote[]) => PreviewNote[];
  unticked: Set<number>;
  toggle: (id: number) => void;
  keep: (notes: PreviewNote[], projects?: { id: string; v: string }[]) => void;
}) {
  const { preview, busy, ticked, keep } = props;
  const all = [...preview.groups.flatMap((g) => g.notes), ...preview.about];
  if (!all.length)
    return (
      <p className="muted">
        {preview.kept
          ? `${many(preview.kept, 'note')} kept. Nothing else in the draft.`
          : 'No notes in the draft yet.'}
      </p>
    );
  return (
    <section className="today-part" aria-labelledby="import-draft">
      <h2 id="import-draft">Draft</h2>
      {preview.groups.map((group) => (
        <Group key={group.project ?? ''} group={group} {...props} />
      ))}
      {preview.about.length > 0 && (
        <div className="import-group">
          <div className="row spread">
            <h3>
              About you <span className="muted small">{many(preview.about.length, 'note')}</span>
            </h3>
            <button disabled={busy} onClick={() => keep(ticked(preview.about))}>
              Keep
            </button>
          </div>
          <Notes notes={preview.about} {...props} />
        </div>
      )}
      <p className="row">
        <button
          className="primary"
          disabled={busy || !ticked(all).length}
          onClick={() => keep(ticked(all))}
        >
          Keep what is ticked ({ticked(all).length.toLocaleString('en-US')})
        </button>
        {preview.kept > 0 && (
          <span className="small muted">{many(preview.kept, 'note')} kept already.</span>
        )}
      </p>
    </section>
  );
}

function Group(props: {
  group: PreviewGroup;
  busy: boolean;
  ticked: (notes: PreviewNote[]) => PreviewNote[];
  unticked: Set<number>;
  toggle: (id: number) => void;
  keep: (notes: PreviewNote[], projects?: { id: string; v: string }[]) => void;
}) {
  const { group, busy, ticked, keep } = props;
  const what = [
    group.project ? (group.isNew ? 'new project' : '') : 'no project',
    many(group.sessions, 'session'),
    many(group.notes.length, 'note'),
    group.topics.length ? many(group.topics.length, 'topic') : '',
    group.experts.length ? many(group.experts.length, 'expert') : '',
  ].filter(Boolean);
  return (
    <div className="import-group">
      <div className="row spread">
        <h3>
          {group.name || 'Other notes'} <span className="muted small">{what.join(' · ')}</span>
        </h3>
        <button
          disabled={busy}
          onClick={() =>
            keep(ticked(group.notes), group.project ? [{ id: group.project, v: group.v }] : [])
          }
        >
          {group.project ? 'Keep project' : 'Keep'}
        </button>
      </div>
      {group.team && (
        <p className="small muted">
          Your team works here: what you keep stays on this computer until you share it.
        </p>
      )}
      {group.topics.length > 0 && (
        <p className="small muted">
          Topics in the draft: {group.topics.map((t) => `${t.name} (${t.notes})`).join(', ')}.
          {group.experts.length > 0 &&
            ` Big enough for an expert: ${group.experts.join(', ')}. Your memory proposes its own from what you keep.`}
        </p>
      )}
      <Notes notes={group.notes} {...props} />
    </div>
  );
}

function Notes(props: {
  notes: PreviewNote[];
  unticked: Set<number>;
  toggle: (id: number) => void;
}) {
  const { notes, unticked, toggle } = props;
  const [open, setOpen] = useState(false);
  const shown = open ? notes : notes.slice(0, FEW);
  return (
    <ul className="import-notes">
      {shown.map((note) => (
        <li key={note.id}>
          <label className="row">
            <input
              type="checkbox"
              checked={!unticked.has(note.id)}
              onChange={() => toggle(note.id)}
            />
            <span className="grow">{note.text}</span>
            <span className="small muted">
              {sourceLabel(note.agent)}
              {note.at ? `, ${day(note.at)}` : ''}
            </span>
          </label>
        </li>
      ))}
      {notes.length > FEW && (
        <li>
          <button className="small" onClick={() => setOpen(!open)}>
            {open ? 'Show fewer' : `Show all ${notes.length.toLocaleString('en-US')}`}
          </button>
        </li>
      )}
    </ul>
  );
}
