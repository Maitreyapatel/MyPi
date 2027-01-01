// Agents (0.38, experts in STEP2 of the plans): Your MyPi on top, then the experts MyPi proposes from the topics of a project,
// those in use, and those set aside; and one expert's page, with what agents see first and every note it knows. Nothing
// comes along in a session before its person says "Use it".
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ExpertNote, ExpertsView, ExpertState, ExpertView } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';
import {
  partsOf,
  projectsOf,
  restsOn,
  sinceWords,
  sourceOf,
  startLine,
  STATE_WORD,
  whereWords,
} from './model.js';

const TONE: Record<ExpertState, string> = { used: 'good', proposed: '', aside: 'muted' };
function StateBadge({ state }: { state: ExpertState }) {
  return <span className={`badge ${TONE[state]}`}>{STATE_WORD[state]}</span>;
}
/** Read again when memory changes: a pass of the topic maker can bring proposals and notes. */
function useReload(load: () => void) {
  useEffect(() => {
    load();
    return onEvent((e) => (e.type === 'memory.changed' || e.type === 'reset') && load());
  }, [load]);
}
/** Say yes, set aside, or go back, and say what happened. */
async function decide(e: Pick<ExpertView, 'id'>, state: ExpertState, done: () => void) {
  try {
    const { expert } = await api<{ expert: ExpertView }>('experts/change', { id: e.id, state });
    toast(
      state === 'used' && expert.unnamed
        ? 'It comes along once MyPi has named it again, or once you keep or change its name.'
        : state === 'used'
          ? `@${expert.slug} comes along in ${expert.projectName} now.`
          : state === 'aside'
            ? `@${expert.slug} is set aside. It no longer comes along.`
            : `@${expert.slug} no longer comes along by itself.`,
    );
    done();
  } catch (err) {
    toast((err as Error).message);
  }
}

/** One expert in the list: its name, what it rests on, and what agents see first. */
function ExpertCard({ e, all, reload }: { e: ExpertView; all: boolean; reload: () => void }) {
  const facts = [restsOn(e), ...sinceWords(e), all && e.projectName, whereWords(e)]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="card expert-card" id={`expert-${e.id}`}>
      <div className="expert-head">
        <a className="expert-name" href={href({ page: 'expert', id: e.id })}>
          {e.name}
        </a>
        {!e.unnamed && <code className="expert-slug">@{e.slug}</code>}
      </div>
      <p className="small muted">{facts}</p>
      {e.summary ? (
        <p className="expert-summary">{e.summary}</p>
      ) : e.topicSummary ? (
        <>
          <p className="expert-summary">{e.topicSummary}</p>
          <p className="small muted">{REWRITTEN}</p>
        </>
      ) : (
        <p className="small muted">No summary yet.</p>
      )}
      {e.reason && <p className="small muted">{e.reason}</p>}
      {e.unnamed && (
        <p className="small muted">{e.state === 'used' ? UNNAMED : UNNAMED_PROPOSAL}</p>
      )}
      {e.state !== 'used' && !e.lost && (
        <div className="row expert-acts">
          <button className="primary" onClick={() => void decide(e, 'used', reload)}>
            Use it
          </button>
          {e.state === 'proposed' && (
            <button onClick={() => void decide(e, 'aside', reload)}>Set aside</button>
          )}
        </div>
      )}
    </li>
  );
}

/** The person keeps the name an expert waits with: it is theirs now, and comes along. */
async function keepName(e: Pick<ExpertView, 'id' | 'name'>, done: () => void) {
  try {
    const { expert } = await api<{ expert: ExpertView }>('experts/change', {
      id: e.id,
      name: e.name,
    });
    toast(`@${expert.slug} comes along in ${expert.projectName} now.`);
    done();
  } catch (err) {
    toast((err as Error).message);
  }
}
/** An expert in use that waits for a name agents may read (0.38). */
const UNNAMED =
  'MyPi names it again from its notes first, usually within 3 hours. It comes along then, or now if you keep or change its name.';
/** A proposal under such a name. */
const UNNAMED_PROPOSAL =
  'After your yes, MyPi names it again from its notes first. Keep or change the name to bring it at once.';
/** MyPi's summary of the topic, while agents get none. */
const REWRITTEN = 'Agents get a summary once MyPi has written it again from these notes.';
/** `#/agents`: Your MyPi on top, then for the project chosen its proposals, its experts and those set aside. */
export function AgentsPage({ project }: { project?: string | undefined }) {
  const [view, setView] = useState<ExpertsView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      void api<ExpertsView>('experts', project ? { project } : {}).then(
        (v) => {
          setView(v);
          setError('');
        },
        (e: Error) => setError(e.message),
      ),
    [project],
  );
  useReload(load);
  const projects = view ? projectsOf(view.experts) : [];
  const parts = partsOf(view?.experts ?? [], project);
  const all = !project && projects.length > 1;
  return (
    <section className="agents-page">
      <header className="project-head">
        <h1>Agents</h1>
      </header>
      <a className="card agents-mypi" href={href({ page: 'your-mypi' })}>
        <strong>Your MyPi</strong>
        <span className="small muted">
          It answers your teammates for you, from what you let it use.
        </span>
      </a>
      {error && <p className="notice error">{error}</p>}
      {!view && !error && <p className="muted">Loading…</p>}
      {view && !view.experts.length && (
        <div className="empty">
          <p>No experts yet.</p>
          <p>
            MyPi groups each project’s notes into topics. A topic with 3 notes from 2 sessions is
            proposed here as an expert. See the topics in{' '}
            <a href={href({ page: 'knowledge' })}>Knowledge</a>.
          </p>
        </div>
      )}
      {view && view.experts.length > 0 && (
        <>
          {(projects.length > 1 || project) && (
            <label className="agents-project">
              <span>Project</span>
              <select
                value={project ?? ''}
                onChange={(e) =>
                  (location.hash = href({
                    page: 'agents',
                    ...(e.target.value && { project: e.target.value }),
                  }))
                }
              >
                <option value="">All projects</option>
                {projects.map((p) => (
                  <option key={p.scope} value={p.scope}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <section aria-labelledby="agents-proposed">
            <h2 id="agents-proposed">Proposed</h2>
            <p className="small muted">
              MyPi found these in your notes. None comes along in a session before you say Use it.
            </p>
            {parts.proposed.length ? (
              <ul className="cards">
                {parts.proposed.map((e) => (
                  <ExpertCard key={e.id} e={e} all={all} reload={load} />
                ))}
              </ul>
            ) : (
              <p className="empty">Nothing proposed now.</p>
            )}
            {view.waiting > 0 && (
              <p className="small muted">
                {view.waiting === 1 ? '1 more waits' : `${view.waiting} more wait`}. It shows when
                you decide on one of these.
              </p>
            )}
          </section>
          <section aria-labelledby="agents-used">
            <h2 id="agents-used">Your experts</h2>
            <p className="small muted">
              Each comes along at the start of a session in its project. @name in a prompt brings
              all it knows.
            </p>
            {parts.used.length ? (
              <ul className="cards">
                {parts.used.map((e) => (
                  <ExpertCard key={e.id} e={e} all={all} reload={load} />
                ))}
              </ul>
            ) : (
              <p className="empty">None in use yet.</p>
            )}
          </section>
          {parts.aside.length > 0 && (
            <details className="agents-aside">
              <summary>Set aside ({parts.aside.length})</summary>
              <ul className="cards">
                {parts.aside.map((e) => (
                  <ExpertCard key={e.id} e={e} all={all} reload={load} />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

/** The name, changed in place. */
function Rename({ e, done }: { e: ExpertView; done: (open: boolean) => void }) {
  const [name, setName] = useState(e.name);
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    try {
      const { expert } = await api<{ expert: ExpertView }>('experts/change', { id: e.id, name });
      toast(`It is @${expert.slug} now.`);
      done(false);
    } catch (err) {
      toast((err as Error).message);
    }
  };
  return (
    <form className="row expert-rename" onSubmit={(ev) => void save(ev)}>
      <label className="sr-only" htmlFor="expert-name">
        Name
      </label>
      <input
        id="expert-name"
        value={name}
        maxLength={60}
        onChange={(ev) => setName(ev.target.value)}
        autoFocus
      />
      <button className="primary" disabled={!name.trim() || name === e.name}>
        Save
      </button>
      <button type="button" onClick={() => done(false)}>
        Cancel
      </button>
    </form>
  );
}

/** What agents see first, changed by its person; MyPi no longer rewrites it then. */
function Summary({ e, reload }: { e: ExpertView; reload: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const save = async (summary: string | null) => {
    try {
      await api('experts/change', { id: e.id, summary });
      setText(null);
      reload();
    } catch (err) {
      toast((err as Error).message);
    }
  };
  return (
    <section aria-labelledby="expert-first">
      <div className="expert-part">
        <h2 id="expert-first">What agents see first</h2>
        {text === null && <button onClick={() => setText(e.summary)}>Change</button>}
      </div>
      {text === null ? (
        <>
          <p className="expert-summary">{e.summary || 'Nothing yet.'}</p>
          {!e.summary && e.topicSummary && (
            <p className="small muted">
              MyPi&apos;s summary of its topic, before it is written again: {e.topicSummary}
            </p>
          )}
          <p className="small muted">
            {e.state === 'used'
              ? 'At the start of each session in the project, agents read this line:'
              : 'Once in use, agents read this line at the start of each session in the project:'}{' '}
            <code>{startLine(e)}</code>
          </p>
          {e.changed.summary && (
            <button className="link small" onClick={() => void save(null)}>
              Give it MyPi’s words again
            </button>
          )}
        </>
      ) : (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            void save(text);
          }}
        >
          <label className="sr-only" htmlFor="expert-summary">
            What agents see first
          </label>
          <textarea
            id="expert-summary"
            rows={5}
            maxLength={600}
            value={text}
            onChange={(ev) => setText(ev.target.value)}
          />
          <p className="small muted">After you change it, MyPi no longer rewrites it.</p>
          <div className="row">
            <button className="primary" disabled={!text.trim()}>
              Save
            </button>
            <button type="button" onClick={() => setText(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** `#/agents/ID`: one expert. Opening it counts its notes as seen. */
export function ExpertPage({ id }: { id: number }) {
  const [one, setOne] = useState<{ expert: ExpertView; notes: ExpertNote[] } | null>(null);
  const [error, setError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [fresh, setFresh] = useState(0);
  const load = useCallback(
    () =>
      void api<{ expert: ExpertView; notes: ExpertNote[] }>('experts/one', { id }).then(
        (o) => {
          setOne(o);
          setError('');
        },
        (e: Error) => setError(e.message),
      ),
    [id],
  );
  useReload(load);
  // What came since the last look is said once, then counts as seen.
  useEffect(() => {
    void api<{ expert: ExpertView }>('experts/one', { id }).then(
      ({ expert }) => {
        setFresh(expert.fresh);
        if (expert.fresh) void api('experts/change', { id, seen: true });
      },
      () => {},
    );
  }, [id]);
  if (!one)
    return error ? (
      <section className="agents-page">
        <p className="notice warn">
          {error} <a href={href({ page: 'agents' })}>Agents</a>
        </p>
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );
  const { expert: e, notes } = one;
  const takeOut = async (note: number) => {
    try {
      await api('experts/take-out', { id: e.id, note });
      toast('Taken out. The note stays in your memory, under no topic.');
      load();
    } catch (err) {
      toast((err as Error).message);
    }
  };
  return (
    <section className="agents-page expert-page">
      <header className="project-head">
        <div>
          <p className="muted small">
            <a href={href({ page: 'agents' })}>Agents</a> ·{' '}
            <a href={href({ page: 'project-page', scope: e.scope })}>{e.projectName}</a>
          </p>
          {renaming ? (
            <Rename
              e={e}
              done={(open) => {
                setRenaming(open);
                load();
              }}
            />
          ) : (
            <h1>{e.name}</h1>
          )}
          <p className="expert-line">
            <StateBadge state={e.state} />
            {!e.unnamed && <code>@{e.slug}</code>}
            <span className="muted small">
              {[restsOn(e), ...sinceWords({ ...e, fresh: 0 })].join(' · ')}
            </span>
          </p>
        </div>
        {/* One whose notes went to another expert can only be looked at. One from another computer is decided here too. */}
        {(e.topic > 0 || e.received) && (
          <div className="row expert-acts">
            {e.state === 'used'
              ? // Without its topic it cannot wait as a proposal: it can only be set aside.
                !e.lost && (
                  <button onClick={() => void decide(e, 'proposed', load)}>Stop using it</button>
                )
              : !e.lost && (
                  <button className="primary" onClick={() => void decide(e, 'used', load)}>
                    Use it
                  </button>
                )}
            {(e.state === 'proposed' || (e.state === 'used' && e.lost)) && (
              <button onClick={() => void decide(e, 'aside', load)}>Set aside</button>
            )}
            {!renaming && <button onClick={() => setRenaming(true)}>Rename</button>}
          </div>
        )}
      </header>
      {e.lost && e.topic > 0 && (
        <p className="notice warn">
          {e.state === 'used'
            ? 'Its topic is gone from Knowledge, so it no longer comes along. Set it aside.'
            : 'Its topic is gone from Knowledge.'}
        </p>
      )}
      {e.reason && <p className="notice small">{e.reason}</p>}
      {e.received && (
        <p className="notice small">
          It was made on another of your computers, from its notes there. That computer writes its
          summary again when they change. What you decide here reaches it.
        </p>
      )}
      {e.here && (
        <p className="notice small">
          It stays on this computer, since it rests on a note you kept here. Your other computers do
          not get it.
        </p>
      )}
      {e.unnamed && e.state === 'used' && (
        <div className="notice small">
          <p>{UNNAMED}</p>
          <button onClick={() => void keepName(e, load)}>Keep this name</button>
        </div>
      )}
      {e.unnamed && e.state === 'proposed' && <p className="notice small">{UNNAMED_PROPOSAL}</p>}
      {fresh > 0 && (
        <p className="notice small" role="status">
          {fresh === 1 ? '1 note came' : `${fresh} notes came`} since you last looked.
        </p>
      )}
      <Summary e={e} reload={load} />
      <section aria-labelledby="expert-knows">
        <div className="expert-part">
          <h2 id="expert-knows">What it knows</h2>
          <span className="small muted">{restsOn({ ...e, first: null, last: null })}</span>
        </div>
        {notes.length ? (
          <ul className="expert-notes">
            {notes.map((n) => (
              <li key={n.id} id={`expert-note-${n.id}`}>
                <span className={`badge ${n.type}`}>{n.type}</span>
                <a className="expert-note-text" href={href({ page: 'note', id: n.id })}>
                  {n.text}
                </a>
                <span className="small muted">
                  {n.author ? `from ${n.author}, ` : ''}
                  {sourceOf(n.source)}, {ago(n.created)}
                  {n.pinned && ' · pinned'}
                </span>
                {!e.received && (
                  <button className="link small" onClick={() => void takeOut(n.id)}>
                    Take out
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">No notes now.</p>
        )}
        {!e.received && (
          <p className="small muted">
            Take out moves a note out of this expert. It stays in your memory, and @{e.slug} no
            longer brings it.
          </p>
        )}
      </section>
    </section>
  );
}
